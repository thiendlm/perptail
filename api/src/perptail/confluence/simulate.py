"""Simulate one PerpTail Confluence trade with its built-in management.

Management:
- Entry at the signal close (market order: taker fee).
- TP1 at 0.75R closes 50% and moves the stop to entry.
- TP2 at 1.5R closes 25% and moves the stop to TP1.
- TP3 at 2.25R closes the last 25%. Take-profits are limit orders (maker fee).
- After 24h whatever is left closes at the last candle close (taker).
- Optional: an early close at a given time and price (taker), e.g. an opposite signal.
- Optional: funding settlements (time ms, decimal rate) charged on the open part at the
  settling candle's open. With no funding given the result is unchanged.

Worst-case ordering inside one candle: the current stop is checked before any
take-profit; after a take-profit raises the stop, the same candle is checked again
against the new stop. A candle that opens beyond the stop fills at its open.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from perptail.models import Candle

TAKER = 0.0005
MAKER = 0.0002
DAY_MS = 86_400_000
PORTIONS = (0.5, 0.25, 0.25)
TP_R = (0.75, 1.5, 2.25)


@dataclass(frozen=True)
class Plan:
    side: str  # "LONG" / "SHORT"
    entry: float
    stop: float
    tp1: float
    tp2: float
    tp3: float


@dataclass(frozen=True)
class Outcome:
    net_r: float
    gross_r: float
    fees_r: float
    max_tp: int  # 0..3
    outcome: str  # tp3 | tp_then_stop | stop | time | reversal | open | no_data
    exit_time_ms: int | None
    claimed_r: float  # signal-channel counting: highest TP touched, else realised
    funding_r: float = 0.0

    @property
    def tp1_hit(self) -> bool:
        return self.max_tp >= 1


def plan_from_risk(side: str, entry: float, stop: float) -> Plan:
    """Rebuild TP levels at 0.75/1.5/2.25R from entry and stop."""
    sign = 1 if side == "LONG" else -1
    risk = abs(entry - stop)
    return Plan(side, entry, stop, *(entry + sign * risk * r for r in TP_R))


def simulate(
    plan: Plan, candles: Sequence[Candle], start_ms: int, *,
    time_limit_ms: int = DAY_MS, reversal: tuple[int, float] | None = None,
    taker: float = TAKER, maker: float = MAKER,
    funding: Sequence[tuple[int, float]] = (),
) -> Outcome:
    """Walk candles opening at/after ``start_ms`` until the trade is flat or 24h pass."""
    sign = 1 if plan.side == "LONG" else -1
    risk = abs(plan.entry - plan.stop)
    if risk <= 0:
        raise ValueError("Entry and stop must differ")
    tps = (plan.tp1, plan.tp2, plan.tp3)
    remaining = 1.0
    stop = plan.stop
    gross = 0.0
    fees = taker * plan.entry / risk
    paid = 0.0  # funding in R, positive = received
    settlements = sorted(t for t in funding if t[0] > start_ms)
    next_settlement = 0
    max_tp = 0
    end_ms = start_ms + time_limit_ms
    last_close = None
    last_time = None

    def exit_part(price: float, portion: float, rate: float) -> None:
        nonlocal gross, fees, remaining
        gross += portion * sign * (price - plan.entry) / risk
        fees += rate * price * portion / risk
        remaining -= portion

    def done(kind: str, when: int | None) -> Outcome:
        net = gross - fees + paid
        claimed = TP_R[max_tp - 1] if max_tp else gross
        return Outcome(net, gross, fees, max_tp, kind, when, claimed, paid)

    def stop_hit(candle: Candle) -> float | None:
        if sign == 1 and candle.low <= stop:
            return min(stop, candle.open)
        if sign == -1 and candle.high >= stop:
            return max(stop, candle.open)
        return None

    for candle in candles:
        if candle.open_time_ms < start_ms:
            continue
        if candle.open_time_ms >= end_ms:
            break
        while (next_settlement < len(settlements)
               and settlements[next_settlement][0] <= candle.open_time_ms):
            paid -= sign * settlements[next_settlement][1] * remaining * candle.open / risk
            next_settlement += 1
        if reversal and candle.open_time_ms >= reversal[0]:
            exit_part(reversal[1], remaining, taker)
            return done("reversal", reversal[0])
        fill = stop_hit(candle)
        if fill is not None:
            exit_part(fill, remaining, taker)
            return done("tp_then_stop" if max_tp else "stop", candle.open_time_ms)
        for level in range(max_tp, 3):
            reached = candle.high >= tps[level] if sign == 1 else candle.low <= tps[level]
            if not reached:
                break
            exit_part(tps[level], PORTIONS[level], maker)
            max_tp = level + 1
            if max_tp == 3:
                remaining = 0.0
                return done("tp3", candle.open_time_ms)
            stop = plan.entry if max_tp == 1 else plan.tp1
            if stop_hit(candle) is not None:
                # The candle came back to the raised stop after the take-profit.
                exit_part(stop, remaining, taker)
                return done("tp_then_stop", candle.open_time_ms)
        last_close, last_time = candle.close, candle.close_time_ms
    if last_close is None:
        return Outcome(0.0, 0.0, 0.0, 0, "no_data", None, 0.0)
    exit_part(last_close, remaining, taker)
    covered = last_time is not None and last_time + 1 >= end_ms
    return done("time" if covered else "open", last_time)
