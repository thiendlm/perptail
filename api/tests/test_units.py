"""Small pure pieces: parser, claimed R, liquidation, monitor math, candles, HTTP retry."""

import httpx
import pytest

from perptail.audit import ClaimTracker, Signal, check_levels, level_problem_at_open, parse_text
from perptail.cache import Cache
from perptail.engine import Setup
from perptail.http import JsonHttp, UpstreamError
from perptail.models import Candle, fill_gaps, make_candle, resample, to_iso, to_ms
from perptail.monitor import basis, funding_apr, spread
from perptail.risk import liquidation_price
from perptail.stats import TradeStat, max_drawdown, summarise

MINUTE = 60_000


def test_parse_text_full_line():
    [signal] = parse_text("SOL long entry 180-182 sl 175 tp 186/190/195 split 50/25/25 "
                          "lev 5x @2026-12-01T08:00Z")
    assert signal == Signal(symbol="SOL", side="long", posted_at="2026-12-01T08:00Z",
                            entries=[180, 182], stop=175, targets=[186, 190, 195],
                            tp_split=[50, 25, 25], leverage=5)


def test_parse_text_market_and_comments():
    signals = parse_text("# header\n\nbtc SHORT now sl 99500 tp 96000 @2026-12-01T08:00:00Z\n")
    assert len(signals) == 1
    assert (signals[0].symbol, signals[0].side, signals[0].entry_now) == ("BTC", "short", True)


@pytest.mark.parametrize("line,message", [
    ("SOL long entry 180 sl 175 tp 186", "missing @TIME"),
    ("SOL up entry 180 sl 175 tp 186 @2026-12-01T08:00Z", "side must be"),
    ("SOL long sl 175 tp 186 @2026-12-01T08:00Z", "needs entry or now"),
    ("SOL long entry 18x sl 175 tp 186 @2026-12-01T08:00Z", "bad number"),
    ("SOL long entry 180 sl 175 tp 186 moon 1 @2026-12-01T08:00Z", "unknown word"),
])
def test_parse_text_errors(line, message):
    with pytest.raises(ValueError, match=message):
        parse_text("# ok\n" + line)


def test_parse_error_names_line():
    with pytest.raises(ValueError, match="line 2"):
        parse_text("# ok\nSOL long @2026-12-01T08:00Z")


def test_check_levels():
    base = dict(symbol="SOL", posted_at="2026-12-01T00:00Z", entries=[100], stop=90,
                targets=[110])
    assert check_levels(Signal(side="long", **base)) is None
    assert "stop" in check_levels(Signal(side="short", **base))
    assert "target" in check_levels(Signal(side="long", **{**base, "targets": [95]}))
    assert "tp_split" in check_levels(Signal(side="long", tp_split=[1, 1], **base))
    market = Signal(side="long", entry_now=True, **{**base, "entries": []})
    assert level_problem_at_open(market, 105) is None
    assert "beyond the stop" in level_problem_at_open(market, 89)
    assert "wrong side" in level_problem_at_open(market, 111)


def bar(minute, o, h, low):
    return Candle(minute * MINUTE, o, h, low, o, 0, None, None, minute * MINUTE + MINUTE - 1)


def test_claim_counts_highest_target_before_stop():
    setup = Setup(0, "T", "LONG", 0, [100], 90, [110, 120, 130])
    claim = ClaimTracker(setup)
    for candle in (bar(1, 100, 112, 99), bar(2, 112, 121, 111), bar(3, 120, 121, 89),
                   bar(4, 90, 140, 89)):
        claim.step(candle)
    assert claim.done and claim.stopped
    assert claim.value(100, 10) == pytest.approx(2.0)  # TP2 at 120 = 2R, then stopped


def test_claim_stop_first_and_open():
    setup = Setup(0, "T", "SHORT", 0, [100], 110, [90])
    stopped = ClaimTracker(setup)
    stopped.step(bar(1, 100, 111, 85))  # same minute: stop counts first
    assert stopped.value(100, 10) == -1.0
    still_open = ClaimTracker(setup)
    still_open.step(bar(1, 100, 105, 95))
    assert not still_open.done and still_open.value(100, 10) == 0.0


def test_liquidation_formulas():
    # Long 10x, MMR 3 %: 100 * 0.9 / 0.97
    assert liquidation_price("long", 100, 10, 0.03) == pytest.approx(92.7835, rel=1e-5)
    assert liquidation_price("short", 100, 10, 0.03) == pytest.approx(106.7961, rel=1e-5)
    assert liquidation_price("long", 100, 1, 0.03) == 0.0


def test_monitor_math():
    assert funding_apr(0.0001, 8) == pytest.approx(0.1095)
    assert funding_apr(0.0000125, 1) == pytest.approx(0.1095)
    assert basis(101, 100) == pytest.approx(0.01)
    assert basis(None, 100) is None
    venues = [{"venue": "A", "funding_apr": 0.3}, {"venue": "B", "funding_apr": -0.1},
              {"venue": "C", "funding_apr": None}]
    assert spread(venues) == {"max_funding_spread_apr": pytest.approx(0.4),
                              "note": "short A / long B spread"}


def test_resample_and_fill_gaps():
    ones = [make_candle(i * MINUTE, "1m", 10 + i, 11 + i, 9 + i, 10.5 + i, 1) for i in (0, 1, 2)]
    [five] = resample(ones, "5m")
    assert (five.open, five.high, five.low, five.close, five.volume) == (10, 13, 9, 12.5, 3)
    filled = fill_gaps([ones[0], ones[2]], "1m")
    assert [c.open_time_ms for c in filled] == [0, MINUTE, 2 * MINUTE]
    assert (filled[1].open, filled[1].high, filled[1].volume) == (10.5, 10.5, 0.0)


def test_time_helpers():
    assert to_ms("2026-12-01T08:00Z") == to_ms("2026-12-01T08:00:00+00:00")
    assert to_iso(to_ms("2026-12-01T08:00")) == "2026-12-01T08:00:00Z"


def test_summary_and_drawdown():
    assert max_drawdown([1, -2, 0.5, -1, 3]) == pytest.approx(2.5)
    stats = [TradeStat(True, True, True, 1.0, 2.0, 0.1, 0.0, 1),
             TradeStat(True, True, False, -1.0, -1.0, 0.1, -0.02, 2),
             TradeStat(True, True, True, 0.5, 1.5, 0.1, 0.0, 3),
             TradeStat(False, False, False, None, None, 0.0, 0.0, None)]
    s = summarise(stats)
    assert (s["n"], s["filled"], s["closed"]) == (4, 3, 3)
    assert s["tp1_hit_rate"] == pytest.approx(2 / 3)
    assert s["real_r_total"] == pytest.approx(0.5)
    assert s["claimed_r_total"] == pytest.approx(2.5)
    assert s["inflation_x"] == pytest.approx(5.0)
    assert s["max_drawdown_r"] == pytest.approx(1.0)
    assert s["funding_r_per_trade"] == pytest.approx(-0.02 / 3)
    assert s["r_gap_total"] == pytest.approx(2.0)
    assert s["r_gap_per_trade"] == pytest.approx(2.0 / 3)
    assert summarise(stats[1:2])["inflation_x"] is None


def test_summary_gap_on_losing_book():
    stats = [TradeStat(True, True, True, -0.4, 1.0, 0.1, 0.0, 1),
             TradeStat(True, True, False, -1.1, -1.0, 0.1, 0.0, 2)]
    s = summarise(stats)
    assert s["inflation_x"] is None
    assert s["r_gap_total"] == pytest.approx(1.5)  # claimed 0.0 vs real -1.5
    assert s["r_gap_per_trade"] == pytest.approx(0.75)
    empty = summarise([])
    assert (empty["r_gap_total"], empty["r_gap_per_trade"]) == (0.0, 0.0)


def test_http_retries_then_fails_without_leaking_key():
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(503)

    http = JsonHttp("coingecko", "https://example.test/api", {"x-cg-pro-api-key": "SECRET"},
                    cache=Cache(use_disk=False), retries=3,
                    client=httpx.Client(transport=httpx.MockTransport(handler)),
                    sleep=lambda _: None)
    with pytest.raises(UpstreamError) as error:
        http.get("/ping", {"a": 1})
    assert len(calls) == 3
    assert "SECRET" not in str(error.value) and "a=1" not in str(error.value)


def test_http_caches_and_retries_429():
    answers = iter([httpx.Response(429, headers={"retry-after": "1"}),
                    httpx.Response(200, json={"ok": 1})])
    http = JsonHttp("x", "https://example.test", cache=Cache(use_disk=False),
                    client=httpx.Client(transport=httpx.MockTransport(lambda r: next(answers))),
                    sleep=lambda _: None)
    assert http.get("/a") == {"ok": 1}
    assert http.get("/a") == {"ok": 1}  # second call served from cache


def test_disk_cache_roundtrip(tmp_path):
    cache = Cache(folder=tmp_path)
    cache.set("k", [1, 2], ttl=None)
    assert Cache(folder=tmp_path).get("k") == [1, 2]
    cache.set("short", 1, ttl=5)
    assert Cache(folder=tmp_path).get("short") is None  # short TTLs stay in memory only


class FakePools:
    """Stub CoinGecko with two pools: the bigger one stopped trading two hours ago."""

    def __init__(self, now_s: int) -> None:
        self.now_s = now_s

    def coin_id(self, symbol):
        return "tok"

    def coin(self, coin_id):
        return {"platforms": {"solana": "MINT"}}

    def solana_token_pools(self, address):
        def pool(name, volume):
            return {"attributes": {"address": name, "volume_usd": {"h24": volume}},
                    "relationships": {
                        "base_token": {"data": {"id": "solana_MINT"}},
                        "quote_token": {"data": {
                            "id": "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"}}}}
        return [pool("STALE", 9e6), pool("LIVE", 1e6)]

    def pool_ohlcv(self, pool, timeframe, aggregate, before_s, limit, ttl):
        age = 7200 if pool == "STALE" else 60
        return [[self.now_s - age, 1, 1, 1, 1, 1]]


def test_stale_pool_is_skipped(monkeypatch):
    from perptail import candles as module

    now = 1_796_601_600_000
    monkeypatch.setattr(module, "now_ms", lambda: now)
    service = module.CandleService(FakePools(now // 1000), binance=None)
    assert service.solana_pool("TOK") == "LIVE"
