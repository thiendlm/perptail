"""PerpTail Confluence: Pine building blocks, score and trade management."""

import math

import pytest

from perptail.confluence import indicator
from perptail.confluence.indicator import Bars, align_closed, confidence
from perptail.confluence.simulate import Plan, plan_from_risk, simulate
from perptail.models import Candle

NAN = math.nan


def approx_list(values, expected):
    assert len(values) == len(expected)
    for got, want in zip(values, expected, strict=True):
        if math.isnan(want):
            assert math.isnan(got)
        else:
            assert got == pytest.approx(want, abs=1e-3)


def test_ema_seeds_with_sma():
    approx_list(indicator.ema([1, 2, 3, 4, 5], 3), [NAN, NAN, 2, 3, 4])


def test_rma_seeds_with_sma():
    approx_list(indicator.rma([2, 4, 6], 2), [NAN, 3, 4.5])


def test_atr_uses_high_low_on_first_bar():
    approx_list(indicator.atr([10, 12, 11], [8, 9, 10], [9, 11, 10], 2), [NAN, 2.5, 1.75])


def test_stdev_is_population():
    approx_list(indicator.stdev([1, 2, 3], 3), [NAN, NAN, math.sqrt(2 / 3)])


def test_dmi_by_hand():
    high, low, close = [10, 12, 11, 13], [8, 9, 7, 8], [9, 11, 8, 12]
    plus, minus, adx = indicator.dmi(high, low, close, 2, 2)
    approx_list(plus, [NAN, NAN, 100 / 3.5, 150 / 4.25])
    approx_list(minus, [NAN, NAN, 100 / 3.5, 50 / 4.25])
    approx_list(adx, [NAN, NAN, NAN, 25])


def test_crossover_and_crossunder():
    assert indicator.crossover([1, 3], [2, 2]) == [False, True]
    assert indicator.crossunder([3, 1], [2, 2]) == [False, True]
    assert indicator.crossover([2, 3], [2, 2]) == [False, True]


def _bars(closes, spread):
    n = len(closes)
    return Bars(list(range(n)), list(range(1, n + 1)), closes,
                [c + spread for c in closes], [c - spread for c in closes], closes, [1.0] * n)


def test_squeeze_flat_and_trend():
    assert indicator.run(_bars([100.0] * 25, 1.0)).squeeze[-1] is True
    assert indicator.run(_bars([100.0 + i for i in range(25)], 0.05)).squeeze[-1] is False


BASE = dict(fast_bull=True, fast_bear=False, tf1_bull=True, tf1_bear=False, tf2_bull=True,
            tf2_bear=False, di_plus=30.0, di_minus=10.0, adx=40.0, vol_delta=5.0,
            vol_ema=1.0, bar_vol=100.0, vol_ma20=100.0, squeeze=False)


def test_conf_full_long():
    assert confidence(True, **BASE) == pytest.approx(100.0)


def test_conf_short_side_penalties():
    assert confidence(False, **{**BASE, "squeeze": True}) == pytest.approx(10 + 12.5 + 5)


def test_conf_chop_cap():
    assert confidence(True, **{**BASE, "adx": 10.0, "bar_vol": 50.0}) == pytest.approx(49.0)


def test_conf_nan_adx_counts_as_zero():
    assert confidence(True, **{**BASE, "adx": NAN}) == pytest.approx(30 + 0 + 25 + 20)


def test_align_uses_last_closed_htf_bar_only():
    m = 60_000
    assert align_closed([15 * m, 30 * m, 45 * m, 60 * m], [30 * m, 60 * m],
                        [1.0, 2.0]) == pytest.approx([NAN, 1.0, 1.0, 2.0], nan_ok=True)


def test_engine_levels_follow_pine_formulas():
    closes = [100 - 0.5 * i for i in range(60)] + [70 + 1.5 * i for i in range(30)]
    n = len(closes)
    bars = Bars(list(range(n)), list(range(1, n + 1)), closes,
                [c + 0.6 for c in closes], [c - 0.6 for c in closes], closes,
                [100.0 + 20 * (i >= 60) * i for i in range(n)])
    result = indicator.run(bars)
    assert result.signals
    atr14 = indicator.atr(bars.high, bars.low, bars.close, 14)
    for signal in result.signals:
        i = signal.index
        assert signal.confidence >= 70
        assert result.adx[i] >= 18 and not result.squeeze[i]
        risk = abs(signal.entry - signal.stop)
        if signal.side == "LONG":
            expected = max(signal.entry - (min(bars.low[i - 9:i + 1]) - 0.25 * atr14[i]),
                           0.25 * atr14[i])
        else:
            expected = max(max(bars.high[i - 9:i + 1]) + 0.25 * atr14[i] - signal.entry,
                           0.25 * atr14[i])
        assert risk == pytest.approx(expected)


def candle(t, o, h, low, c):
    return Candle(t * 60_000, o, h, low, c, 1.0, None, None, t * 60_000 + 59_999)


PLAN = plan_from_risk("LONG", 100.0, 90.0)  # TP 107.5 / 115 / 122.5


def test_tp1_then_breakeven_with_fees():
    out = simulate(PLAN, [candle(0, 100, 108, 99.9, 106), candle(1, 106, 106, 99, 100)], 0)
    assert out.outcome == "tp_then_stop" and out.max_tp == 1
    fees = 0.0005 * 100 / 10 + 0.0002 * 107.5 * 0.5 / 10 + 0.0005 * 100 * 0.5 / 10
    assert out.gross_r == pytest.approx(0.375)
    assert out.net_r == pytest.approx(0.375 - fees)
    assert out.claimed_r == pytest.approx(0.75)


def test_same_candle_stop_comes_first():
    out = simulate(PLAN, [candle(0, 100, 125, 89, 110)], 0)
    assert out.outcome == "stop" and out.gross_r == pytest.approx(-1.0)


def test_full_ladder_and_time_stop():
    full = simulate(PLAN, [candle(0, 108, 116, 108, 115), candle(1, 115, 123, 114, 122)], 0)
    assert full.outcome == "tp3"
    assert full.gross_r == pytest.approx(0.5 * 0.75 + 0.25 * 1.5 + 0.25 * 2.25)
    timed = simulate(PLAN, [candle(t, 101, 102, 99, 101) for t in range(1440)], 0)
    assert timed.outcome == "time" and timed.gross_r == pytest.approx(0.1)


def test_short_gap_fills_at_open_and_reversal_exit():
    plan = plan_from_risk("SHORT", 100.0, 110.0)
    assert simulate(plan, [candle(0, 112, 113, 111, 112)], 0).gross_r == pytest.approx(-1.2)
    cut = simulate(plan, [candle(0, 100, 101, 99, 99), candle(1, 99, 99, 98, 98)], 0,
                   reversal=(60_000, 98.0))
    assert cut.outcome == "reversal" and cut.gross_r == pytest.approx(0.2)


def test_open_when_data_ends_early():
    out = simulate(Plan("LONG", 100, 90, 107.5, 115, 122.5), [candle(0, 100, 101, 99, 100)], 0)
    assert out.outcome == "open"


def test_funding_charges_open_part_only():
    # Long pays 1 % at minute 1 on the full size, price 100, risk 10 -> -0.1R.
    out = simulate(PLAN, [candle(0, 100, 101, 99, 100), candle(1, 100, 101, 99, 100),
                          candle(2, 100, 100, 89, 90)], 0, funding=[(60_000, 0.01)])
    assert out.funding_r == pytest.approx(-0.1)
    assert out.net_r == pytest.approx(out.gross_r - out.fees_r - 0.1)
    no_funding = simulate(PLAN, [candle(0, 100, 101, 99, 100), candle(1, 100, 100, 89, 90)], 0)
    assert no_funding.funding_r == 0.0
