"""Post-trade markout: where is price 15m / 1h / 4h after the fill, in R and in bps?

Pure functions on 1-minute candles. It judges entry quality independent of TP/SL.
A horizon with no candle close enough (never extrapolated, never the last price) is None.
"""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass

from perptail.models import Candle

HORIZONS_MS = {"15m": 900_000, "1h": 3_600_000, "4h": 14_400_000}
MAX_GAP_MS = 5 * 60_000  # the candle used may open at most this long after the horizon


@dataclass(frozen=True)
class Markout:
    """Price move since the fill at one horizon (positive = in favour of the trade)."""

    r: float | None
    bps: float | None


def compute_markouts(side: str, entry_price: float, stop_price: float, entry_time_ms: int,
                     candles: Sequence[Candle]) -> dict[str, Markout]:
    """Markout per horizon from the first 1m candle opening at/after fill + horizon.

    `candles` are 1m candles sorted by open time. `r` is None when the risk is 0.
    """
    sign = 1 if side.lower() == "long" else -1
    risk = abs(entry_price - stop_price)
    out: dict[str, Markout] = {}
    for name, horizon in HORIZONS_MS.items():
        target = entry_time_ms + horizon
        i = bisect_left(candles, target, key=lambda c: c.open_time_ms)
        if i >= len(candles) or candles[i].open_time_ms - target > MAX_GAP_MS or not entry_price:
            out[name] = Markout(None, None)
            continue
        move = sign * (candles[i].open - entry_price)
        out[name] = Markout(move / risk if risk > 0 else None, move / entry_price * 1e4)
    return out
