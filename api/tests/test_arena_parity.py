"""Simulation = shadow-live: the backtest and the daemon decide through the same function.

(A) `run_backtest` over a window; (B) `Runner` stepping a fake clock one 15m close at a time
(shadow-live: guardrail, DB writes, fake memo sender, temp DB). Same synthetic seeded candles
(1m + 15m + funding) in both. Fields that legitimately differ are not compared: the AI gate
(forward only: here it always falls back to the deterministic APPROVE, the backtest says
BYPASSED), sources / recorded_at, proof fields, and ids.
"""

import bisect

import pytest
from arena_fakes import (
    DAY,
    MINUTE,
    T0,
    FakeBinance,
    FakeMonitor,
    FakeTokens,
    Market,
    minute_candles,
)

from perptail.arena.backtest import run_backtest
from perptail.arena.data import ArenaData
from perptail.arena.runner import Runner, dry_run, format_dry_run, main
from perptail.arena.store import Store
from perptail.arena.strategies import AGENTS, SymbolData, evaluate_agent_at_bar, generate
from perptail.candles import CandleSet
from perptail.models import INTERVAL_MS, boundary, resample, to_iso

WARMUP_DAYS = 40
WINDOW_DAYS = 1
START = T0 + WARMUP_DAYS * DAY
END = START + WINDOW_DAYS * DAY
FUNDING_8H = 0.002  # extreme: the funding agent fires, the funding-drag guardrail bites
SYMBOLS = ["BTC"]


class FastMarket(Market):
    """`Market` with the 1m / 15m series built once (bisect instead of rescanning)."""

    def __init__(self, series, now_ms):
        super().__init__(series, now_ms)
        self.by_interval = {(s, i): (resample(c, i) if i != "1m" else c)
                            for s, c in series.items() for i in ("1m", "15m", "30m")}
        self.opens = {k: [c.open_time_ms for c in v] for k, v in self.by_interval.items()}

    def get(self, symbol, interval, start_ms, end_ms, prefer="auto"):
        rows = self.by_interval[(symbol, interval)]
        opens = self.opens[(symbol, interval)]
        end = min(end_ms, boundary(self.now_ms, interval))
        size = INTERVAL_MS[interval]
        lo, hi = bisect.bisect_left(opens, start_ms), bisect.bisect_left(opens, end)
        return CandleSet([c for c in rows[lo:hi] if c.open_time_ms + size <= self.now_ms],
                         "binance-fallback", f"binance-usdm:{symbol}USDT")


@pytest.fixture(scope="module")
def series():
    return {"BTC": minute_candles(1, (WARMUP_DAYS + WINDOW_DAYS) * 1440),
            "JUP": minute_candles(2, (WARMUP_DAYS + WINDOW_DAYS) * 1440, price=0.5)}


def make_data(market):
    return ArenaData(market, FakeBinance(FUNDING_8H),  # type: ignore[arg-type]
                     FakeMonitor(market, FUNDING_8H / 8),  # type: ignore[arg-type]
                     FakeTokens())  # type: ignore[arg-type]


def reasons(row):
    return sorted((r["check_id"], r["message"]) for r in row["guardrail_reasons"] or [])


def key(row):
    return (row["agent_slug"], row["symbol"], row["side"], row["signal_time"])


@pytest.fixture(scope="module")
def both(series, tmp_path_factory):
    folder = tmp_path_factory.mktemp("parity")
    market_a = FastMarket(series, END)
    backtest = Store(folder / "backtest.db")
    run_backtest(backtest, make_data(market_a), days=WINDOW_DAYS, symbols=SYMBOLS, now=END)
    market_b = FastMarket(series, START)
    shadow = Store(folder / "shadow.db")
    memos: list[dict] = []

    def unavailable_gate(*_a):
        raise RuntimeError("AI gate is forward-only: deterministic fallback in this test")

    runner = Runner(shadow, lambda: make_data(market_b), universe=SYMBOLS,
                    evaluate=unavailable_gate,
                    send_proof=lambda payload: memos.append(payload) or "memoSig",
                    clock=lambda: market_b.now_ms)
    for now in range(START, END + 1, 15 * MINUTE):  # every 15m close, bar by bar
        market_b.now_ms = now
        result = runner.run_cycle()
        assert result["status"] == "ok", result["errors"]
    return backtest, shadow, memos


def rows_of(store, window_start=START):
    return {key(r): r for r in store.signals("backtest" if store.path.name.startswith("back")
                                             else "forward") if r["signal_time"] >= to_iso(
                                                 window_start)}


def test_same_signals_and_guardrail_verdicts(both):
    backtest, shadow, memos = both
    a, b = rows_of(backtest), rows_of(shadow)
    assert len(a) >= 5, "the window must hold real setups"
    assert {r["agent_slug"] for r in a.values()} >= {"confluence-raw", "limit-pullback-raw"}
    # the backtest also stores setups skipped for overlap nowhere; the daemon's has_open rule is
    # the same one, so the two sets are identical
    assert set(a) == set(b)
    for k in a:
        x, y = a[k], b[k]
        for field in ("entry_price", "stop_loss"):
            assert x[field] == pytest.approx(y[field], abs=1e-9), (k, field)
        assert len(x["targets"]) == len(y["targets"])
        for p, q in zip(x["targets"], y["targets"], strict=True):
            assert p == pytest.approx(q, abs=1e-9), k
        assert x["guardrail_passed"] == y["guardrail_passed"], k
        assert reasons(x) == reasons(y), k
        assert x["status"] == y["status"] or x["status"] in {"OPEN"} or y["status"] in {"OPEN"}
    assert memos, "shadow-live sent (fake) memos for the stored decisions"


def test_the_window_covers_blocked_and_passed_setups(both):
    backtest, _, _ = both
    rows = rows_of(backtest).values()
    assert any(r["guardrail_passed"] for r in rows)
    assert any(r["guardrail_passed"] is False or r["guardrail_passed"] == 0 for r in rows)


def test_same_realized_r_for_trades_settled_in_the_window(both):
    backtest, shadow, _ = both
    a, b = rows_of(backtest), rows_of(shadow)
    closed = [k for k, r in a.items() if r["status"].startswith("CLOSED")
              and r["closed_at"] <= to_iso(END)]
    assert closed, "some trades must settle inside the window"
    for k in closed:
        assert b[k]["status"].startswith("CLOSED"), k
        assert a[k]["realized_r"] == pytest.approx(b[k]["realized_r"], abs=1e-9), k
        assert a[k]["closed_at"] == b[k]["closed_at"], k


# --- the pure function ----------------------------------------------------------------------
@pytest.mark.parametrize("spec", AGENTS, ids=[a.slug for a in AGENTS])
def test_whole_window_equals_bar_by_bar(series, spec):
    """The backtest's single whole-window call = evaluating at every bar (no lookahead)."""
    from perptail.models import resample as merge
    sd = SymbolData("BTC", merge(series["BTC"], "15m"), [(T0, FUNDING_8H)], True)
    whole = evaluate_agent_at_bar(spec, sd, END)
    assert whole == generate(spec, sd)  # slicing at the end changes nothing
    for as_of in range(START, END, 3 * 15 * MINUTE):
        seen = evaluate_agent_at_bar(spec, sd, as_of)
        assert seen == [c for c in whole if c.signal_time_ms <= as_of + 1]


def test_future_bars_cannot_change_a_decision(series):
    from perptail.models import resample as merge
    sd = SymbolData("BTC", merge(series["BTC"], "15m"), [], False)
    cut = START + 15 * MINUTE
    spoiled = [c if c.close_time_ms <= cut else type(c)(*(
        c.open_time_ms, c.open * 3, c.high * 3, c.low * 3, c.close * 3, c.volume * 9,
        c.quote_volume, c.trades, c.close_time_ms)) for c in sd.candles]
    for spec in AGENTS:
        assert (evaluate_agent_at_bar(spec, sd, cut)
                == evaluate_agent_at_bar(spec, SymbolData("BTC", spoiled, [], False), cut))


# --- daemon modes -----------------------------------------------------------------------------
def test_dry_run_writes_nothing_and_prints_a_table(series, tmp_path, capsys):
    market = FastMarket(series, END)
    result = dry_run(lambda: make_data(market), universe=SYMBOLS, now=market.now_ms,
                     lookback_h=24)
    text = format_dry_run(result)
    assert "DRY RUN" in text and "nothing written" in text
    assert result["rows"] and {"agent", "status", "reasons"} <= set(result["rows"][0])
    assert not list(tmp_path.iterdir())


def test_cli_dry_run_with_fixture_folder(series, tmp_path, capsys):
    folder = tmp_path / "fx"
    folder.mkdir()
    import json
    cut = END
    rows = [[c.open_time_ms, c.open, c.high, c.low, c.close, c.volume]
            for c in series["BTC"] if c.open_time_ms < cut]
    (folder / "BTC_1m.json").write_text(json.dumps(rows))
    db = tmp_path / "never.db"
    code = main(["--dry-run", "--fixtures", str(folder), "--lookback-h", "24", "--db", str(db)])
    assert code == 0 and "DRY RUN" in capsys.readouterr().out
    assert not db.exists()
