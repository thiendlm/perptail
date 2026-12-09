"""Simulate one candidate with the repo's real engines (the single place both modes use).

- confluence agents (1, 2, 5): `perptail.confluence.simulate.simulate` (market entry at the
  signal close, TP1 50 % + stop to entry, TP2 25 % + stop to TP1, TP3 25 %, 24h time stop).
- limit agents (3, 4): `perptail.engine.simulate` (two limit entries, 3 day expiry, 7 day max
  hold, partial targets).
Both run on 1-minute candles with fees (maker 0.02 %, taker 0.05 %), funding settlements and
worst-case ordering inside a minute. Stats come from `perptail.stats.summarise`.
"""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from perptail.arena.strategies import SIM_CONFLUENCE, SIM_ENGINE, Candidate
from perptail.confluence.simulate import DAY_MS, Plan
from perptail.confluence.simulate import simulate as simulate_confluence
from perptail.engine import MAX_HOLD_MS, Setup
from perptail.engine import simulate as simulate_engine
from perptail.models import MINUTE_MS, Candle
from perptail.stats import TradeStat, summarise

CLOSED, OPEN, EXPIRED, NO_DATA = "closed", "open", "expired", "no_data"


@dataclass(frozen=True)
class Trade:
    """Simulator result in one shape for both engines."""

    state: str  # closed | open | expired | no_data
    reason: str  # tp3 | stop | tp_then_stop | time | reversal | tp | sl | forced | ...
    filled: bool
    net_r: float | None
    gross_r: float | None
    fees_r: float
    funding_r: float
    tp1_hit: bool
    exit_time_ms: int | None
    claimed_r: float | None = None
    flags: tuple[str, ...] = ()
    fill_time_ms: int | None = None  # first entry fill (markout anchor)
    entry_avg: float | None = None  # average entry price actually filled


def window(candles: Sequence[Candle], times: Sequence[int], start_ms: int,
           span_ms: int) -> Sequence[Candle]:
    """The 1m candles opening in [start_ms, start_ms + span_ms) (`times` = their open times)."""
    lo = bisect_left(times, start_ms)
    hi = bisect_left(times, start_ms + span_ms)
    return candles[lo:hi]


def run_candidate(cand: Candidate, simulator: str, minutes: Sequence[Candle],
                  funding: Sequence[tuple[int, float]], *, end_ms: int,
                  times: Sequence[int] | None = None,
                  reversal: tuple[int, float] | None = None) -> Trade:
    """Replay `cand` on `minutes` (contiguous 1m candles, oldest first).

    `funding` is (settlement ms, decimal rate per period) from Binance. `end_ms` is where the
    data ends (an unfinished trade is "open"). `times` (open time of each minute) speeds up
    slicing when many trades share one candle list.
    """
    times = times if times is not None else [c.open_time_ms for c in minutes]
    start = cand.signal_time_ms
    if simulator == SIM_CONFLUENCE:
        plan = Plan(cand.side.upper(), cand.entry, cand.stop, *cand.targets)
        part = window(minutes, times, start, DAY_MS + 2 * MINUTE_MS)
        out = simulate_confluence(plan, part, start, reversal=reversal, funding=funding)
        if out.outcome == "no_data":
            return Trade(NO_DATA, "no_data", False, None, None, 0.0, 0.0, False, None)
        closed = out.outcome != "open"
        return Trade(CLOSED if closed else OPEN, out.outcome, True,
                     out.net_r if closed else None, out.gross_r if closed else None,
                     out.fees_r, out.funding_r, out.tp1_hit,
                     out.exit_time_ms if closed else None, out.claimed_r,
                     fill_time_ms=start, entry_avg=cand.entry)
    if simulator != SIM_ENGINE:
        raise ValueError(f"unknown simulator {simulator}")
    # The engine posts a setup at `time` and starts with the next whole minute.
    setup = Setup(0, cand.symbol, cand.side.upper(), start - 1, list(cand.entry_edges),
                  cand.stop, list(cand.targets), False, cand.tp_split)
    part = window(minutes, times, start, MAX_HOLD_MS + 2 * MINUTE_MS)
    result = simulate_engine(setup, part, funding, end=end_ms)
    flags = tuple(sorted(result.flags))
    net = result.net_r
    entries = [f for f in result.fills if f.kind == "entry"]
    size_in = sum(f.size for f in entries)
    anchor = {"fill_time_ms": entries[0].time,
              "entry_avg": sum(f.price * f.size for f in entries) / size_in} if size_in else {}
    if net is not None:
        risk = result.risk
        return Trade(CLOSED, result.reason, True, net, result.gross / risk, result.fees / risk,
                     result.funding / risk, result.tp1 == "win", result.exit_time, None, flags,
                     **anchor)
    if result.reason == "expired":
        return Trade(EXPIRED, "expired", False, None, None, 0.0, 0.0, False, None, None, flags)
    if result.reason == "incomplete":
        return Trade(OPEN, "open", result.filled, None, None, 0.0, 0.0, False, None, None, flags,
                     **anchor)
    return Trade(NO_DATA, result.reason, result.filled, None, None, 0.0, 0.0, False, None, None,
                 flags)


def to_stat(trade: Trade) -> TradeStat:
    """The `perptail.stats` view of a trade (same inputs the Audit and Analyzer use)."""
    return TradeStat(trade.filled, trade.state == CLOSED, trade.tp1_hit,
                     trade.net_r if trade.state == CLOSED else None, trade.claimed_r,
                     trade.fees_r, trade.funding_r, trade.exit_time_ms)


def summary(trades: Sequence[Trade]) -> dict[str, Any]:
    """`perptail.stats.summarise` over trades."""
    return summarise([to_stat(t) for t in trades])
