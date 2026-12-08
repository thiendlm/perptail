"""Synthetic minute replays of the trade engine (ported from the original test suite)."""

from dataclasses import replace

import pytest

from perptail.engine import Setup, Simulation, simulate
from perptail.models import DAY_MS, Candle

MINUTE = 60_000
LONG = Setup(1, "TEST", "LONG", 0, [100], 90, [110, 120])


def bar(minute: int, opened: float, high: float, low: float) -> Candle:
    time = minute * MINUTE
    return Candle(time, opened, high, low, opened, 0, None, None, time + MINUTE - 1)


def test_limits_multiple_targets_and_fees() -> None:
    setup = replace(LONG, entry=[100, 104], sl=92)
    result = simulate(setup, [
        bar(0, 102, 140, 70), bar(1, 103, 104, 99), bar(2, 105, 110, 104),
        bar(3, 111, 120, 109),
    ])
    assert [(fill.kind, fill.price, fill.size) for fill in result.fills] == [
        ("entry", 103, 0.5), ("entry", 100, 0.5), ("tp", 110, 0.5), ("tp", 120, 0.5),
    ]
    assert result.risk == 10
    assert result.gross == pytest.approx(13.5)
    assert result.fees == pytest.approx(103 * .5 * .0005 + (100 + 110 + 120) * .5 * .0002)
    assert result.tp1 == "win"


def test_short_stop_gap_and_funding() -> None:
    setup = replace(LONG, side="SHORT", sl=110, tp=[95, 90], entry_now=True, entry=[])
    result = simulate(setup, [bar(1, 102, 105, 99), bar(2, 112, 113, 109)],
                      funding=[(MINUTE, .01), (2 * MINUTE, .01)])
    assert [(fill.kind, fill.price) for fill in result.fills] == [("entry", 102), ("sl", 112)]
    assert result.gross == -10
    assert result.funding == pytest.approx(1.12)
    assert result.fees == pytest.approx((102 + 112) * .0005)
    assert result.tp1 == "loss"
    assert "stop_gap" in result.flags


def test_short_limit_and_tp() -> None:
    setup = replace(LONG, side="SHORT", sl=110, tp=[90])
    result = simulate(setup, [bar(1, 97, 101, 96), bar(2, 96, 98, 89)])
    assert [fill.price for fill in result.fills] == [100, 90]
    assert result.gross == 10


def test_same_minute_stop_before_tp() -> None:
    result = simulate(LONG, [bar(1, 105, 125, 89)])
    assert [fill.kind for fill in result.fills] == ["entry", "sl"]
    assert result.gross == -10
    assert result.ambiguities == 1
    assert result.tp1 == "loss"


def test_partial_fill_uses_original_planned_risk() -> None:
    setup = replace(LONG, entry=[98, 102], tp=[110])
    result = simulate(setup, [bar(1, 104, 105, 101), bar(2, 103, 111, 103)])
    assert result.risk == 10
    assert result.gross == 4


def test_expiry_and_forced_close() -> None:
    # Limits expire 3 days after the call: a touch exactly at the deadline is too late.
    expired = simulate(LONG, (bar(i, 105, 107, 99 if i == 3 * 1440 else 104)
                              for i in range(1, 3 * 1440 + 1)))
    assert not expired.filled and expired.reason == "expired"
    setup = replace(LONG, entry_now=True, entry=[])
    forced = simulate(setup, (bar(i, 104, 108, 103) for i in range(1, 7 * 1440 + 1)),
                      funding=[(DAY_MS, .001)])
    assert (forced.fills[0].price, forced.fills[0].size) == (104, 1)
    assert forced.risk == 14
    assert forced.reason == "forced"
    assert forced.exit_time == 7 * DAY_MS
    assert forced.fees == pytest.approx(2 * 104 * .0005)
    assert forced.funding == pytest.approx(-.104)


def test_gap_excludes_unobserved_outcome() -> None:
    result = simulate(LONG, [bar(1, 105, 106, 99), bar(3, 105, 125, 89)], end=4 * MINUTE)
    assert result.filled
    assert result.reason == "missing_candles"
    assert result.exit_time is None
    assert result.net_r is None


def test_data_end_is_incomplete() -> None:
    result = simulate(LONG, [bar(1, 105, 106, 104), bar(2, 105, 106, 104)], end=3 * MINUTE)
    assert not result.filled
    assert result.reason == "incomplete"


def test_resting_limit_keeps_maker_fee_after_open_gap() -> None:
    result = simulate(LONG, [bar(1, 105, 106, 104), bar(2, 98, 99, 97)])
    assert result.fills[0].price == 100
    assert result.fees == pytest.approx(100 * .0002)


def test_incremental_matches_batch_with_funding() -> None:
    setup = replace(LONG, entry=[98, 102])
    candles = [bar(0, 105, 125, 80), bar(1, 105, 106, 97), bar(2, 105, 109, 104),
               bar(3, 110, 112, 105), bar(4, 104, 105, 95)]
    funding = [(2 * MINUTE, .001)]
    engine = Simulation(setup, funding)
    for candle in candles:
        assert engine.step(candle)
    assert engine.finish() == simulate(setup, candles, funding)


@pytest.mark.parametrize("limits", [[98], [98, 100]])
def test_market_and_limits_split_size_and_use_planned_average(limits: list[float]) -> None:
    setup = replace(LONG, entry_now=True, entry=limits, tp=[110])
    result = simulate(setup, [bar(1, 104, 105, 103), bar(2, 103, 104, 97),
                              bar(3, 105, 111, 104)])
    planned = (104 + sum(limits)) / (1 + len(limits))
    size = 1 / (1 + len(limits))
    assert [(fill.price, fill.size) for fill in result.fills[:-1]] == [
        (104, size), *((limit, size) for limit in reversed(limits)),
    ]
    assert result.risk == pytest.approx(planned - 90)
    fees = 104 * size * .0005 + (sum(limits) * size + 110) * .0002
    assert result.net_r == pytest.approx((110 - planned - fees) / (planned - 90))


def _entries(result) -> list[tuple[float, float]]:
    return [(fill.price, fill.size) for fill in result.fills if fill.kind == "entry"]


def test_allocation_entry_one_only_long_uses_higher_edge() -> None:
    setup = Setup(1, "TEST", "LONG", 0, [95, 100], 90, [110])
    candles = [bar(1, 101, 101, 99), bar(2, 99, 99, 94), bar(3, 95, 111, 95)]
    result = simulate(setup, candles, allocation=(1.0, 0.0))
    assert _entries(result) == [(100, 1.0)]
    assert result.risk == pytest.approx(10)


def test_allocation_70_30_weights_risk() -> None:
    setup = Setup(1, "TEST", "LONG", 0, [90, 100], 80, [120])
    result = simulate(setup, [bar(1, 101, 101, 89)], allocation=(0.7, 0.3))
    assert sorted(_entries(result)) == [(90, pytest.approx(0.3)), (100, pytest.approx(0.7))]
    assert result.risk == pytest.approx(0.7 * 100 + 0.3 * 90 - 80)


def test_custom_expiry_hours() -> None:
    result = simulate(LONG, (bar(i, 105, 107, 99 if i == 1440 else 104)
                             for i in range(1, 1441)), expiry_ms=DAY_MS)
    assert not result.filled and result.reason == "expired"


def test_tp_split_weights_targets() -> None:
    setup = replace(LONG, tp=[110, 120], tp_split=(0.75, 0.25))
    result = simulate(setup, [bar(1, 101, 101, 99), bar(2, 105, 111, 104),
                              bar(3, 110, 112, 95), bar(4, 95, 96, 89)])
    assert [(f.kind, f.price, f.size) for f in result.fills] == [
        ("entry", 100, 1.0), ("tp", 110, 0.75), ("sl", 90, pytest.approx(0.25))]
    assert result.gross == pytest.approx(0.75 * 10 - 0.25 * 10)


def test_custom_fees() -> None:
    result = simulate(replace(LONG, tp=[110]), [bar(1, 101, 101, 99), bar(2, 105, 111, 104)],
                      maker=0.001, taker=0.002)
    assert result.fees == pytest.approx(100 * 0.001 + 110 * 0.001)


def test_skipped_without_stop() -> None:
    result = simulate(replace(LONG, sl=None), [bar(1, 101, 101, 99)])
    assert result.reason == "skipped" and "missing_sl" in result.flags
