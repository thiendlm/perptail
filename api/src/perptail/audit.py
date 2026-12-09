"""Signal audit: replay each signal on 1-minute candles and compare claimed R with real R.

Plain-text format, one signal per line (blank lines and lines starting with # are ignored):

    SYMBOL SIDE [now] [entry A[-B]] sl STOP tp T1/T2/T3 [split 50/25/25] [lev 10] @TIME

- SIDE is `long` or `short`. `now` means a market order at the next minute's open.
- `entry 180-182` gives the entry zone (limit orders at both edges). `entry 181` is one limit.
  A line needs `entry` or `now` (or both: half at market, half at the limit).
- `tp` targets are separated by `/`. `split` (optional) gives the share per target.
- TIME is ISO-8601 UTC, e.g. `@2026-12-01T08:00Z`.

Example: `SOL long entry 180-182 sl 175 tp 186/190/195 @2026-12-01T08:00Z`

R accounting:
- real R = engine result (partial take-profits, maker/taker fees, funding from Binance
  settlement history, limit expiry after 3 days, forced close after 7 days, stop checked
  before targets inside a minute). R unit = |planned average entry - stop|.
- claimed R = how signal channels usually count: the highest target touched before the stop,
  on the whole position, no fees; -1 if the stop comes first; 0 if neither happens in the data.
  It starts at the first fill and uses the same candles and worst-case ordering.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from perptail.binance import Binance
from perptail.candles import CandleService
from perptail.engine import (
    EVENT_ACTIONS,
    EVENT_REASONS,
    MAX_HOLD_MS,
    Event,
    Setup,
    Simulation,
    normalise_split,
)
from perptail.http import UpstreamError
from perptail.markout import HORIZONS_MS, MAX_GAP_MS, compute_markouts
from perptail.models import DAY_MS, MINUTE_MS, Candle, now_ms, to_iso, to_ms
from perptail.stats import TradeStat, summarise


class SignalUpdate(BaseModel):
    """A later message that manages the trade: partial close, stop to entry, cancel, exit."""

    action: Literal["take_profit_partial", "move_sl_be", "move_sl", "cancel", "exit"]
    at: str
    price: float | None = None
    pct: float | None = None
    msg_id: int | None = None


class Signal(BaseModel):
    """One trade signal (API contract)."""

    symbol: str
    side: Literal["long", "short"]
    posted_at: str
    entries: list[float] = Field(default_factory=list)
    entry_now: bool = False
    stop: float
    targets: list[float]
    tp_split: list[float] | None = None
    leverage: float | None = None
    updates: list[SignalUpdate] = Field(default_factory=list)

    @field_validator("symbol")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()

    @field_validator("side", mode="before")
    @classmethod
    def _lower(cls, value: str) -> str:
        return str(value).strip().lower()


class Fees(BaseModel):
    maker: float = 0.0002
    taker: float = 0.0005


class AuditRequest(BaseModel):
    signals: list[Signal] = Field(default_factory=list)
    text: str | None = None
    fees: Fees = Field(default_factory=Fees)
    candle_source: Literal["auto", "binance"] = "auto"


_NUMBER = r"-?\d+(?:\.\d+)?"


def parse_text(text: str) -> list[Signal]:
    """Parse the plain-text format above. Raises ValueError naming the bad line."""
    signals = []
    for number, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        try:
            signals.append(_parse_line(line))
        except ValueError as error:
            raise ValueError(f"line {number}: {error}") from None
    return signals


def _numbers(value: str, separators: str) -> list[float]:
    parts = [p for p in re.split(f"[{separators}]", value) if p]
    if not parts or not all(re.fullmatch(_NUMBER, p) for p in parts):
        raise ValueError(f"bad number list '{value}'")
    return [float(p) for p in parts]


def _parse_line(line: str) -> Signal:
    time_match = re.search(r"@\s*(\S+)", line)
    if not time_match:
        raise ValueError("missing @TIME")
    posted = time_match.group(1)
    to_ms(posted)  # validate
    tokens = line[:time_match.start()].split()
    if len(tokens) < 2:
        raise ValueError("expected SYMBOL SIDE ...")
    symbol, side = tokens[0], tokens[1].lower()
    if side not in {"long", "short"}:
        raise ValueError(f"side must be long or short, got '{tokens[1]}'")
    fields: dict[str, Any] = {"symbol": symbol, "side": side, "posted_at": posted}
    i = 2
    while i < len(tokens):
        word = tokens[i].lower()
        if word == "now":
            fields["entry_now"] = True
            i += 1
            continue
        if i + 1 >= len(tokens):
            raise ValueError(f"'{word}' needs a value")
        value = tokens[i + 1]
        if word == "entry":
            fields["entries"] = _numbers(value, "-/,")
        elif word in {"sl", "stop"}:
            fields["stop"] = _numbers(value, ",")[0]
        elif word in {"tp", "targets"}:
            fields["targets"] = _numbers(value, "/,")
        elif word == "split":
            fields["tp_split"] = _numbers(value, "/,")
        elif word in {"lev", "leverage"}:
            fields["leverage"] = _numbers(value.rstrip("xX"), ",")[0]
        else:
            raise ValueError(f"unknown word '{tokens[i]}'")
        i += 2
    if "stop" not in fields or "targets" not in fields:
        raise ValueError("needs sl and tp")
    if not fields.get("entries") and not fields.get("entry_now"):
        raise ValueError("needs entry or now")
    return Signal(**fields)


def check_levels(signal: Signal) -> str | None:
    """Return a problem with the price levels, or None when they make sense."""
    sign = 1 if signal.side == "long" else -1
    if not signal.targets:
        return "no targets"
    if any(p <= 0 for p in [*signal.entries, signal.stop, *signal.targets]):
        return "prices must be positive"
    for entry in signal.entries:
        if sign * (entry - signal.stop) <= 0:
            return "stop is on the wrong side of the entry"
        if any(sign * (t - entry) <= 0 for t in signal.targets):
            return "a target is on the wrong side of the entry"
    for update in signal.updates:
        if update.action == "move_sl" and not (update.price and update.price > 0):
            return "move_sl update needs a positive price"
        if update.pct is not None and not 0 <= update.pct <= 100:
            return "update pct must be between 0 and 100"
    if signal.tp_split is not None:
        if len(set(signal.targets)) != len(signal.targets):
            return "targets must be distinct when tp_split is given"
        try:
            normalise_split(signal.tp_split, len(signal.targets))
        except ValueError as error:
            return str(error)
    return None


def to_setup(signal: Signal, index: int) -> Setup:
    split = normalise_split(signal.tp_split, len(signal.targets)) if signal.tp_split else None
    return Setup(index, signal.symbol, signal.side.upper(), to_ms(signal.posted_at),
                 list(signal.entries), signal.stop, list(signal.targets), signal.entry_now,
                 split, signal.leverage,
                 events=tuple(Event(to_ms(u.at), u.action, u.price, u.pct)
                              for u in signal.updates if u.action in EVENT_ACTIONS))


class ClaimTracker:
    """Claimed R: highest target touched before the stop on the whole position, no fees.

    Feed it the candles from the first entry fill on (same worst-case ordering as the
    engine: a minute that touches the stop counts as stopped). -1 if the stop comes first,
    0 if neither a target nor the stop is reached before the 7-day limit or the data end.
    """

    def __init__(self, setup: Setup) -> None:
        assert setup.sl is not None
        self.side = 1 if setup.side == "LONG" else -1
        self.stop = setup.sl
        self.targets = sorted(set(setup.tp), key=lambda t: self.side * t)
        self.deadline = setup.time + MAX_HOLD_MS
        self.best = 0
        self.stopped = False
        self.done = False

    def step(self, candle: Candle) -> None:
        if self.done:
            return
        if candle.open_time_ms >= self.deadline:
            self.done = True
            return
        side = self.side
        adverse, favorable = (candle.low, candle.high) if side == 1 else (candle.high, candle.low)
        if side * (adverse - self.stop) <= 0:
            self.stopped = self.done = True
            return
        touched = [k + 1 for k, t in enumerate(self.targets) if side * (favorable - t) >= 0]
        self.best = max([self.best, *touched])
        self.done = self.best == len(self.targets)

    def value(self, planned_entry: float, risk: float) -> float:
        if self.best:
            return self.side * (self.targets[self.best - 1] - planned_entry) / risk
        return -1.0 if self.stopped else 0.0


def level_problem_at_open(signal: Signal, opened: float) -> str | None:
    """Levels that make no sense against the first traded price after the post."""
    sign = 1 if signal.side == "long" else -1
    if sign * (opened - signal.stop) <= 0:
        return f"price {opened:g} was already beyond the stop when posted"
    if signal.entry_now and any(sign * (t - opened) <= 0 for t in signal.targets):
        return f"a target is on the wrong side of the market price {opened:g}"
    return None


@dataclass
class Auditor:
    """Fetch candles and funding, run the engine, build the payload."""

    candles: CandleService
    binance: Binance

    def audit(self, request: AuditRequest) -> dict[str, Any]:
        if request.text and len(request.text) > MAX_AUDIT_TEXT_CHARS:
            raise ValueError(
                f"text exceeds maximum length of {MAX_AUDIT_TEXT_CHARS} characters"
            )
        if len(request.signals) > MAX_SIGNALS:
            raise ValueError(f"at most {MAX_SIGNALS} signals per request")
        signals = list(request.signals)
        if request.text:
            signals += parse_text(request.text)
        if len(signals) > MAX_SIGNALS:
            raise ValueError(f"at most {MAX_SIGNALS} signals per request")
        trades, stats = [], []
        for index, signal in enumerate(signals):
            trade, stat = self.audit_one(signal, index, request)
            trades.append(trade)
            stats.append(stat)
        return {"trades": trades, "summary": summarise(stats), "assumptions": ASSUMPTIONS}

    def audit_one(self, signal: Signal, index: int,
                  request: AuditRequest) -> tuple[dict[str, Any], TradeStat]:
        base: dict[str, Any] = {"id": index, **signal.model_dump()}
        empty = TradeStat(False, False, False, None, None, 0.0, 0.0, None)

        def failed(status: str, error: str, source: str = "",
                   detail: str = "") -> tuple[dict[str, Any], TradeStat]:
            trade = {**base, "status": status, "error": error, "filled": False}
            if detail:  # candles were read before the failure: keep their credit
                trade.update(candle_source=source, candle_detail=detail)
            return trade, empty

        problem = check_levels(signal)
        if problem:
            return failed("invalid", problem)
        setup = to_setup(signal, index)
        start = setup.time
        end = min(start + MAX_HOLD_MS + MINUTE_MS, now_ms())
        if end <= start + MINUTE_MS:
            return failed("not_started", "posted_at is in the future or too recent")
        funding, funding_source = [], "none"
        try:
            funding = self.binance.funding_history(signal.symbol, start, end)
            funding_source = "binance" if funding else "none"
        except UpstreamError:
            pass
        simulation = Simulation(setup, funding, maker=request.fees.maker,
                                taker=request.fees.taker)
        claim = ClaimTracker(setup)
        source = detail = ""
        checked = gap = False
        last_seen = start
        seen: list[Candle] = []
        chunk_start = start
        while chunk_start < end and not gap:
            chunk_end = min(chunk_start + DAY_MS, end)
            try:
                data = self.candles.get(signal.symbol, "1m", chunk_start, chunk_end,
                                        request.candle_source)
            except UpstreamError as error:
                return failed("no_data", str(error))
            source, detail = data.source, data.detail
            for candle in data.candles:
                if candle.open_time_ms <= start:
                    continue
                last_seen = candle.open_time_ms
                seen.append(candle)
                if not checked:
                    checked = True
                    problem = level_problem_at_open(signal, candle.open)
                    if problem:
                        return failed("invalid", problem, source, detail)
                if simulation.result.reason == "pending" and not simulation.step(candle):
                    gap = True
                    break
                if simulation.result.filled:
                    claim.step(candle)
            finished = simulation.result.reason != "pending"
            if finished and (claim.done or not simulation.result.filled
                             or simulation.result.reason in EVENT_REASONS.values()):
                break
            chunk_start = chunk_end
        if not checked:
            return failed("no_data", "no candles after posted_at")
        # A missing minute inside the data means we cannot know the outcome
        # ("missing_candles"); data that simply ends (live edge) leaves the trade open
        # ("incomplete").
        result = simulation.finish() if gap else simulation.finish(last_seen + MINUTE_MS)
        risk = result.risk or 0.0
        real = result.net_r
        planned = setup.sl + (1 if setup.side == "LONG" else -1) * risk if (
            risk and setup.sl is not None) else None
        decided = claim.done or real is not None
        claimed = claim.value(planned, risk) if (
            result.filled and planned is not None and decided) else None
        entries = [f for f in result.fills if f.kind == "entry"]
        size_in = sum(f.size for f in entries)
        entry_avg = sum(f.price * f.size for f in entries) / size_in if size_in else None
        marks = self.markouts(signal, setup.sl, entries[0].time if entries else None,
                              entry_avg, seen, request)
        trade = {
            **base,
            "status": result.reason,
            "filled": result.filled,
            "fill_ratio": size_in,
            "entry_avg": entry_avg,
            "markout_15m_r": marks["15m"], "markout_1h_r": marks["1h"],
            "markout_4h_r": marks["4h"],
            "planned_entry": planned,
            "exit_at": to_iso(result.exit_time),
            "real_r": real,
            "claimed_r": claimed,
            "gross_r": result.gross / risk if risk else None,
            "fees_r": result.fees / risk if risk else None,
            "funding_r": result.funding / risk if risk else None,
            "tp_hits": sum(f.kind == "tp" for f in result.fills),
            "tp1_hit": result.tp1 == "win",
            "flags": sorted(result.flags),
            "fills": [{"t": to_iso(f.time), "kind": f.kind, "price": f.price, "size": f.size}
                      for f in result.fills],
            "candle_source": source,
            "candle_detail": detail,
            "funding_source": funding_source,
        }
        stat = TradeStat(
            filled=result.filled, closed=real is not None, tp1_hit=result.tp1 == "win",
            real_r=real, claimed_r=claimed,
            fees_r=result.fees / risk if risk else 0.0,
            funding_r=result.funding / risk if risk else 0.0,
            exit_time=result.exit_time,
            markout_15m_r=marks["15m"], markout_1h_r=marks["1h"], markout_4h_r=marks["4h"],
        )
        return trade, stat

    def markouts(self, signal: Signal, stop: float | None, fill_time: int | None,
                 entry: float | None, seen: list[Candle],
                 request: AuditRequest) -> dict[str, float | None]:
        """15m/1h/4h markouts in R from the candles read so far (+ the missing part).

        Any upstream error gives None: markouts never fail the audit.
        """
        none: dict[str, float | None] = {name: None for name in HORIZONS_MS}
        if fill_time is None or entry is None or stop is None:
            return none
        candles = seen
        want = min(fill_time + max(HORIZONS_MS.values()), now_ms())
        have = seen[-1].open_time_ms if seen else fill_time
        if have < want:
            try:
                more = self.candles.get(signal.symbol, "1m", have + MINUTE_MS,
                                        want + MAX_GAP_MS + MINUTE_MS, request.candle_source)
            except UpstreamError:
                more = None
            if more is not None:
                candles = seen + [c for c in more.candles if c.open_time_ms > have]
        marks = compute_markouts(signal.side, entry, stop, fill_time, candles)
        return {name: m.r for name, m in marks.items()}


MAX_SIGNALS = 200
MAX_AUDIT_TEXT_CHARS = 50_000
ASSUMPTIONS = [
    "1-minute candles: CoinGecko on-chain pool OHLCV for Solana tokens, else Binance USDT-M.",
    "Stop is checked before targets inside the same minute (worst case).",
    "Unfilled limit entries expire after 3 days; open positions are closed after 7 days.",
    "Funding uses Binance USDT-M settlement history for the symbol when available.",
    "inflation_x = claimed_r_total / real_r_total, null when real_r_total <= 0.",
    "r_gap_total = claimed_r_total - real_r_total; r_gap_per_trade = r_gap_total / closed.",
]
