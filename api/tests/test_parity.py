"""The port must behave exactly like the owner's original engine.

`fixtures/parity.json` holds the original engine's results on the seeded synthetic candles
of `parity_data.py` (recorded once by running the original code read-only; the original
code itself is not part of this repo).
"""

import json
import math
from pathlib import Path

import parity_data as data
import pytest

from perptail.confluence import indicator as ind
from perptail.confluence import simulate as sim
from perptail.engine import Setup, simulate
from perptail.models import Candle, resample

PARITY = json.loads((Path(__file__).parent / "fixtures" / "parity.json").read_text())


def candle(row: tuple, size: int) -> Candle:
    t, o, h, low, c, v = row
    return Candle(t, o, h, low, c, v, None, None, t + size - 1)


@pytest.mark.parametrize("case", PARITY["engine"], ids=lambda c: f"s{c['seed']}-{c['k']}")
def test_engine_matches_original(case: dict) -> None:
    bars = [candle(r, 60_000) for r in data.minute_bars(case["seed"], 3000)]
    plan = data.setups(1000 + case["seed"], 3)[case["k"]]
    setup = Setup(1, "TEST", plan["side"], 0, plan["entries"], plan["sl"], plan["tp"],
                  entry_now=plan["entry_now"])
    allocation = tuple(plan["allocation"]) if plan["allocation"] else None
    result = simulate(setup, bars, data.funding(case["seed"], 6), allocation=allocation)
    want = case["expected"]
    assert result.reason == want["reason"]
    assert result.exit_time == want["exit_time"]
    assert [[f.time, f.kind, f.price, f.size] for f in result.fills] == want["fills"]
    for name in ("risk", "gross", "fees", "funding"):
        assert getattr(result, name) == pytest.approx(want[name], abs=1e-12)
    assert (result.tp1, result.ambiguities) == (want["tp1"], want["ambiguities"])
    assert sorted(result.flags) == want["flags"]


@pytest.mark.parametrize("case", PARITY["confluence"], ids=lambda c: f"seed{c['seed']}")
def test_confluence_matches_original(case: dict) -> None:
    bars15 = [candle(r, 900_000) for r in data.trend_bars(case["seed"], 700)]
    chart = ind.Bars.from_candles(bars15, "15m")
    usable = bars15[: len(bars15) // 2 * 2]
    htf = {"30m": ind.Bars.from_candles(resample(usable, "30m"), "30m")}
    result = ind.run(chart, htf)
    got = [[s.index, s.side, s.entry, s.stop, s.tp1, s.tp2, s.tp3, s.confidence]
           for s in result.signals]
    assert len(got) == len(case["signals"])
    for mine, theirs in zip(got, case["signals"], strict=True):
        assert mine[:2] == theirs[:2]
        assert mine[2:] == pytest.approx(theirs[2:], rel=1e-12)
    for mine, theirs in zip(result.conf_buy[-20:], case["conf_buy_tail"], strict=True):
        assert (theirs is None and math.isnan(mine)) or mine == pytest.approx(theirs)
    for mine, theirs in zip(result.adx[-20:], case["adx_tail"], strict=True):
        assert (theirs is None and math.isnan(mine)) or mine == pytest.approx(theirs)

    minutes = [candle(r, 60_000) for r in data.minute_bars(case["seed"], 3000, start_ms=0)]
    for signal, want in zip(result.signals[:5], case["outcomes"], strict=True):
        scale = 100 / signal.entry
        plan = sim.Plan(signal.side, 100.0, signal.stop * scale, signal.tp1 * scale,
                        signal.tp2 * scale, signal.tp3 * scale)
        out = sim.simulate(plan, minutes, 60_000)
        assert [out.max_tp, out.outcome, out.exit_time_ms] == want[3:6]
        assert [out.net_r, out.gross_r, out.fees_r, out.claimed_r] == pytest.approx(
            [want[0], want[1], want[2], want[6]], abs=1e-12)
