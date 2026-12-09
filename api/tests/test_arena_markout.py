"""Arena markouts: migration, backtest, daemon, backfill CLI on a DB copy, service output."""

import shutil
import sqlite3

import pytest
from arena_fakes import DAY, T0, Market, make_data, minute_candles
from test_arena import fresh_candidate, make_runner

from perptail.arena.backtest import run_backtest
from perptail.arena.markouts import run_backfill
from perptail.arena.service import ArenaService
from perptail.arena.store import MARKOUT_COLUMNS, SCHEMA, Store
from perptail.markout import compute_markouts
from perptail.models import to_iso, to_ms

DAYS = 46


@pytest.fixture(scope="module")
def series():
    return {"BTC": minute_candles(1, DAYS * 1440), "JUP": minute_candles(2, DAYS * 1440, 0.5)}


@pytest.fixture
def market(series):
    return Market(series, T0 + DAYS * DAY)


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "arena.db")


def other_columns(store: Store) -> list[tuple]:
    """Every column except the markouts, for every signal row."""
    with store.connect() as conn:
        names = [r[1] for r in conn.execute("PRAGMA table_info(arena_signals)")
                 if r[1] not in MARKOUT_COLUMNS]
        return [tuple(r) for r in conn.execute(
            f"SELECT {', '.join(names)} FROM arena_signals ORDER BY id")]  # noqa: S608


def test_migration_adds_columns_and_keeps_rows(tmp_path):
    path = tmp_path / "old.db"
    old = SCHEMA.replace(",\n  markout_15m_r REAL, markout_1h_r REAL, markout_4h_r REAL", "")
    assert "markout" not in old
    with sqlite3.connect(path) as conn:
        conn.executescript(old)
        conn.execute("INSERT INTO arena_agents (slug,name,style,description,"
                     "strategy_config_json,guardrail_enabled,created_at) "
                     "VALUES ('a','A','s','d','{}',1,'2026-12-01T00:00:00Z')")
        conn.execute("INSERT INTO arena_signals (agent_id,mode,symbol,side,status,signal_time,"
                     "opened_at) VALUES (1,'forward','BTC','long','OPEN',"
                     "'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')")
    for _ in range(2):  # idempotent
        rows = Store(path).signals("forward")
        assert len(rows) == 1 and rows[0]["symbol"] == "BTC"
        assert all(rows[0][c] is None for c in MARKOUT_COLUMNS)


def test_backtest_stores_markouts_that_match_the_pure_function(store, market, series):
    run_backtest(store, make_data(market), days=5, symbols=["BTC"], now=market.now_ms)
    rows = [r for r in store.signals("backtest") if r["status"] in {"CLOSED_TP", "CLOSED_SL"}]
    assert rows and all(r["markout_15m_r"] is not None for r in rows)
    row = next(r for r in rows if r["meta"]["kind"] == "confluence")
    want = compute_markouts(row["side"], row["entry_price"], row["stop_loss"],
                            to_ms(row["signal_time"]), series["BTC"])
    assert row["markout_1h_r"] == pytest.approx(want["1h"].r)
    assert row["markout_4h_r"] == pytest.approx(want["4h"].r)
    limit = next(r for r in rows if r["meta"]["kind"] != "confluence")
    assert limit["meta"]["fill_at"] and limit["meta"]["entry_avg"]


def test_daemon_fills_markouts_once_the_horizon_passed(store, market, series):
    cand = fresh_candidate(series)
    runner, _ = make_runner(store, market, series, cand)
    runner.run_cycle()
    row = next(r for r in store.signals("forward", agent_slug="confluence-raw")
               if r["signal_time"] == to_iso(cand.signal_time_ms))
    assert row["markout_15m_r"] is None  # two minutes after the post: nothing to measure
    market.now_ms = cand.signal_time_ms + 6 * 3_600_000  # still open, 4h horizon passed
    runner.run_cycle()
    done = store.get_signal(row["id"])
    want = compute_markouts(cand.side, cand.entry, cand.stop, cand.signal_time_ms, series["BTC"])
    assert done["markout_15m_r"] == pytest.approx(want["15m"].r)
    assert done["markout_4h_r"] == pytest.approx(want["4h"].r)


def test_backfill_fills_only_markout_columns_on_a_copy(store, market, tmp_path, capsys):
    run_backtest(store, make_data(market), days=5, symbols=["BTC", "JUP"], now=market.now_ms)
    truth = {r["id"]: tuple(r[c] for c in MARKOUT_COLUMNS) for r in store.signals("backtest")}
    with store.connect() as conn:  # an "old" database: no markouts yet, no fill info in meta
        conn.execute("UPDATE arena_signals SET markout_15m_r=NULL, markout_1h_r=NULL, "
                     "markout_4h_r=NULL, meta_json=json_remove(meta_json,'$.fill_at',"
                     "'$.entry_avg')")
    copy = Store(shutil.copy(store.path, tmp_path / "copy.db"))
    before = other_columns(copy)

    run_backfill(copy, make_data(market).minutes, dry_run=True, now=market.now_ms)
    assert other_columns(copy) == before
    assert all(r[c] is None for r in copy.signals("backtest") for c in MARKOUT_COLUMNS)

    print("--- dry run:")
    run_backfill(copy, make_data(market).minutes, dry_run=True, now=market.now_ms)
    print("--- real run:")
    run_backfill(copy, make_data(market).minutes, now=market.now_ms)
    assert other_columns(copy) == before  # nothing but the markout columns changed
    got = {r["id"]: tuple(r[c] for c in MARKOUT_COLUMNS) for r in copy.signals("backtest")}
    filled = {i: v for i, v in truth.items() if any(x is not None for x in v)}
    assert filled and all(got[i] == pytest.approx(v) for i, v in filled.items())

    capsys.readouterr()
    run_backfill(copy, make_data(market).minutes, now=market.now_ms)  # idempotent
    assert "updated 0" in capsys.readouterr().out
    assert other_columns(copy) == before


def test_service_exposes_markouts(store, market):
    run_backtest(store, make_data(market), days=5, symbols=["BTC"], now=market.now_ms)
    service = ArenaService(store)
    board = service.overview("backtest")["leaderboard"]
    assert any(a["avg_markout_1h_r"] is not None for a in board)
    for agent in board:
        assert {"avg_markout_15m_r", "avg_markout_1h_r", "avg_markout_4h_r",
                "adverse_selection_rate_1h"} <= set(agent)
    detail = service.agent_detail("confluence-raw", "backtest")
    assert "adverse_selection_rate_1h" in detail["kpis"]["forward"]
    assert detail["kpis"]["backtest"]["adverse_selection_rate_1h"] is not None
    assert {"markout_15m_r", "markout_1h_r", "markout_4h_r"} <= set(detail["trades"][0])
    assert "markout_1h_r" in service.feed("backtest", None, None, 5)["signals"][0]
