"""Post-trade markout: exact values, missing horizons, gaps, sign, zero risk, no lookahead."""

from perptail.markout import HORIZONS_MS, MAX_GAP_MS, compute_markouts
from perptail.models import MINUTE_MS, Candle

T0 = 1_700_000_040_000  # a minute boundary


def candle(t: int, price: float) -> Candle:
    return Candle(t, price, price + 1, price - 1, price, 1.0, None, None, t + MINUTE_MS - 1)


def series(prices: dict[int, float], minutes: int = 300) -> list[Candle]:
    """1m candles from T0; the open at minute k is prices.get(k, 100)."""
    return [candle(T0 + k * MINUTE_MS, prices.get(k, 100.0)) for k in range(minutes)]


def test_exact_values_long() -> None:
    candles = series({15: 101.0, 60: 99.0, 240: 104.0})
    m = compute_markouts("long", 100.0, 98.0, T0, candles)
    assert m["15m"].r == 0.5 and m["15m"].bps == 100.0
    assert m["1h"].r == -0.5 and m["1h"].bps == -100.0
    assert m["4h"].r == 2.0 and m["4h"].bps == 400.0


def test_short_sign_flips() -> None:
    candles = series({15: 99.0, 60: 101.0})
    m = compute_markouts("short", 100.0, 102.0, T0, candles)
    assert m["15m"].r == 0.5 and m["15m"].bps == 100.0
    assert m["1h"].r == -0.5


def test_horizon_not_reached_is_none() -> None:
    m = compute_markouts("long", 100.0, 98.0, T0, series({}, minutes=100))
    assert m["15m"].r is not None and m["1h"].r is not None
    assert m["4h"].r is None and m["4h"].bps is None


def test_gap_over_five_minutes_is_none() -> None:
    gap = HORIZONS_MS["15m"] // MINUTE_MS
    candles = [c for c in series({}) if not gap <= (c.open_time_ms - T0) // MINUTE_MS <= gap + 5]
    assert compute_markouts("long", 100.0, 98.0, T0, candles)["15m"].r is None
    # exactly MAX_GAP_MS after the horizon is still accepted
    assert MAX_GAP_MS == 5 * MINUTE_MS
    candles = [c for c in series({gap + 5: 102.0}) if not gap <= (c.open_time_ms - T0)
               // MINUTE_MS < gap + 5]
    assert compute_markouts("long", 100.0, 98.0, T0, candles)["15m"].r == 1.0


def test_zero_risk_gives_no_r_but_bps() -> None:
    m = compute_markouts("long", 100.0, 100.0, T0, series({15: 101.0}))
    assert m["15m"].r is None and m["15m"].bps == 100.0


def test_no_lookahead() -> None:
    base = series({15: 101.0}, minutes=20)
    more = series({15: 101.0, 16: 150.0, 17: 50.0}, minutes=300)
    a = compute_markouts("long", 100.0, 98.0, T0, base)["15m"]
    b = compute_markouts("long", 100.0, 98.0, T0, more)["15m"]
    assert a == b


def test_summarise_markout_fields() -> None:
    from perptail.stats import TradeStat, summarise

    def stat(m1h: float | None, m15: float | None = None) -> TradeStat:
        return TradeStat(True, False, False, None, None, 0.0, 0.0, None, m15, m1h, None)

    assert summarise([TradeStat(True, True, True, 1.0, 1.0, 0, 0, 1)])[
        "adverse_selection_rate_1h"] is None  # old call still works
    s = summarise([stat(1.0, 0.5), stat(-1.0), stat(-0.5), stat(None)])
    assert s["avg_markout_1h_r"] == (1.0 - 1.0 - 0.5) / 3
    assert s["adverse_selection_rate_1h"] == 2 / 3
    assert s["avg_markout_15m_r"] == 0.5 and s["avg_markout_4h_r"] is None
