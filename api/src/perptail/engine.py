"""Replay one trade setup against closed 1-minute candles.

Rules (worst case wherever a candle does not tell the order of events):
- Limit entries fill when price trades through them (maker fee). A limit that is already
  marketable on the first minute fills at that minute's open (taker fee).
- `entry_now` adds a market order at the first minute's open (taker fee).
- Entries: the two edges of the entry list (entry 1 = the level price reaches first),
  equal size by default, or `allocation` = (entry 1 weight, entry 2 weight).
- Each entry is split across the targets (equal, or `tp_split`). Targets are limit
  orders (maker fee). The stop is a market order (taker fee) and fills at the minute's
  open when the open is already beyond it (gap).
- Inside one minute the stop is checked before any target (worst case).
- Unfilled limits expire after `expiry_ms` (3 days). Whatever is open after 7 days is
  closed at the open (taker fee, reason "forced").
- Funding settlements charge `side * rate * size * price` on the open position.
- R uses the planned average entry (all planned entries, market order at the open).
"""

from collections import deque
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace

from perptail.models import DAY_MS, MINUTE_MS, Candle, boundary

LIMIT_EXPIRY_MS = 3 * DAY_MS
MAX_HOLD_MS = 7 * DAY_MS
MAKER = 0.0002
TAKER = 0.0005


@dataclass(frozen=True)
class Event:
    """A trade-management update posted after the signal (prices in quote currency).

    action: take_profit_partial (pct of what is open, default 50), move_sl_be (stop to the
    average entry), move_sl (needs price), cancel (drop unfilled limits), exit (close all
    at the next open).
    """

    time: int  # posted at, ms UTC
    action: str
    price: float | None = None
    pct: float | None = None


EVENT_ACTIONS = ("take_profit_partial", "move_sl_be", "move_sl", "cancel", "exit")
EVENT_REASONS = {"cancel": "cancelled", "exit": "exit",
                 "take_profit_partial": "take_profit_partial"}


@dataclass(frozen=True)
class Setup:
    """A trade plan with prices in quote currency (USD)."""

    id: int
    symbol: str
    side: str  # "LONG" or "SHORT"
    time: int  # posted at, ms UTC
    entry: list[float]
    sl: float | None
    tp: list[float]
    entry_now: bool = False
    tp_split: tuple[float, ...] | None = None
    leverage: float | None = None
    flags: tuple[str, ...] = ()
    events: tuple[Event, ...] = ()


@dataclass(frozen=True)
class Fill:
    """One execution; size is relative to the planned full position (1.0)."""

    time: int
    kind: str  # entry | tp | sl | forced
    price: float
    size: float


@dataclass
class Result:
    """Executions and accounting for one setup (money per 1 unit of planned size)."""

    setup: Setup
    fills: list[Fill] = field(default_factory=list)
    reason: str = "pending"
    exit_time: int | None = None
    risk: float = 0.0
    gross: float = 0.0
    fees: float = 0.0
    funding: float = 0.0
    flags: set[str] = field(default_factory=set)
    ambiguities: int = 0
    tp1: str = ""  # "win" if TP1 filled before the stop, "loss" if the stop came first

    @property
    def filled(self) -> bool:
        return any(fill.kind == "entry" for fill in self.fills)

    @property
    def net_r(self) -> float | None:
        """Realised net R for a closed, filled trade."""
        if self.reason != "pending" and self.filled and self.exit_time is not None and self.risk:
            return (self.gross - self.fees + self.funding) / self.risk
        return None


def skip_reason(setup: Setup) -> str:
    """List the missing inputs that prevent a replay."""
    reasons = []
    if setup.sl is None:
        reasons.append("missing_sl")
    if not setup.tp:
        reasons.append("missing_tp")
    if not setup.entry and not setup.entry_now:
        reasons.append("missing_entry")
    return ";".join(reasons)


class Position:
    """Average entry cost and the size assigned to each remaining target."""

    def __init__(self, result: Result, side: int, targets: list[float],
                 split: tuple[float, ...] | None, maker: float, taker: float) -> None:
        self.result = result
        self.side = side
        self.average = 0.0
        self.targets = dict.fromkeys(targets, 0.0)
        self.split = split
        self.maker = maker
        self.taker = taker

    @property
    def size(self) -> float:
        return sum(self.targets.values())

    def enter(self, time: int, price: float, size: float, fee: float) -> None:
        self.average = (self.average * self.size + price * size) / (self.size + size)
        for index, target in enumerate(self.targets):
            if self.split is None:
                self.targets[target] += size / len(self.targets)
            else:
                self.targets[target] += size * self.split[index]
        self.result.fills.append(Fill(time, "entry", price, size))
        self.result.fees += price * size * fee

    def exit(self, time: int, kind: str, price: float, size: float, fee: float) -> None:
        if size <= 0:
            return
        self.result.fills.append(Fill(time, kind, price, size))
        self.result.gross += self.side * (price - self.average) * size
        self.result.fees += price * size * fee
        self.result.exit_time = time

    def reduce(self, time: int, kind: str, price: float, fraction: float) -> None:
        self.exit(time, kind, price, self.size * fraction, self.taker)
        for target in self.targets:
            self.targets[target] *= 1 - fraction


def normalise_split(split: Sequence[float] | None, count: int) -> tuple[float, ...] | None:
    """Turn a TP split like [50, 25, 25] into weights that sum to 1 (None = equal)."""
    if not split:
        return None
    if len(split) != count or any(w < 0 for w in split) or sum(split) <= 0:
        raise ValueError("tp_split needs one non-negative weight per target")
    total = sum(split)
    return tuple(w / total for w in split)


class Simulation:
    """Advance one setup through a contiguous stream of minute candles."""

    def __init__(
        self, setup: Setup, funding: Sequence[tuple[int, float]] = (), *,
        allocation: tuple[float, float] | None = None, expiry_ms: int = LIMIT_EXPIRY_MS,
        maker: float = MAKER, taker: float = TAKER,
    ) -> None:
        result = Result(setup, flags=set(setup.flags))
        self.result = result
        self.maker, self.taker = maker, taker
        self.first_open = self.expected = boundary(setup.time, "1m", 1)
        skipped = skip_reason(setup)
        if skipped:
            result.reason = "skipped"
            result.flags.update(skipped.split(";"))
            return

        assert setup.sl is not None
        self.stop = setup.sl
        self.side = 1 if setup.side == "LONG" else -1
        levels = sorted(set(setup.entry))
        edges = [levels[0], levels[-1]] if len(levels) > 1 else levels
        # Entry 1 is the level price reaches first: the market order for "now" calls,
        # else the higher edge for a LONG and the lower edge for a SHORT.
        edges = sorted(edges, reverse=self.side > 0)
        self.order_size = 1 / (len(edges) + int(setup.entry_now))
        if allocation is None:
            market_weight = self.order_size if setup.entry_now else 0.0
            edge_weights = [self.order_size] * len(edges)
        elif setup.entry_now:
            first, second = allocation
            market_weight = first if edges else 1.0
            edge_weights = [second / len(edges)] * len(edges) if edges else []
        elif len(edges) == 2:
            market_weight, edge_weights = 0.0, list(allocation)
        else:
            market_weight, edge_weights = 0.0, [1.0] * len(edges)
        pairs = zip(edges, edge_weights, strict=True)
        self.weights = [(level, weight) for level, weight in pairs if weight]
        self.orders = [(level, weight, self.first_open) for level, weight in self.weights]
        self.targets = sorted(set(setup.tp), reverse=self.side < 0)
        split = setup.tp_split
        if split is not None:
            # Keep each weight with its target after sorting nearest-first.
            by_target = dict(zip(setup.tp, split, strict=True))
            split = tuple(by_target[target] for target in self.targets)
        self.position = Position(result, self.side, self.targets, split, maker, taker)
        self.settlements = deque(sorted(funding))
        self.last_funding: int | None = None
        self.expiry = setup.time + expiry_ms
        self.deadline = setup.time + MAX_HOLD_MS
        self.updates = deque(sorted(setup.events, key=lambda event: event.time))
        self.entry_edges = [level for level, _ in self.weights]
        self.market_order = setup.entry_now and market_weight > 0
        self.market_size = market_weight
        self.market_in_planned_entry = self.market_order
        if not funding:
            result.flags.add("funding_missing")

    def planned_entry(self, opened: float | None) -> float | None:
        """Average of the planned order prices, including the market open if needed."""
        weighted = list(self.weights)
        if self.market_in_planned_entry and opened is not None:
            weighted.append((opened, self.market_size))
        total = sum(weight for _, weight in weighted)
        return sum(price * weight for price, weight in weighted) / total if total else None

    def apply(self, event: Event, time: int, opened: float) -> None:
        """Apply one update at this minute's open (the update was posted before it)."""
        result, position = self.result, self.position
        if event.action == "move_sl":
            if event.price is None:
                result.flags.add("missing_update_price")
            else:
                self.stop = event.price
        elif event.action == "move_sl_be":
            if position.size:
                self.stop = position.average
            else:
                result.flags.add("be_before_fill")
        elif event.action == "cancel":
            self.orders.clear()
            self.market_order = False
            if not position.size:
                result.reason = "cancelled"
        elif event.action == "exit":
            self.orders.clear()
            self.market_order = False
            position.reduce(time, "exit", opened, 1)
            result.reason = "exit" if result.filled else "cancelled"
        elif event.action == "take_profit_partial":
            fraction = 0.5 if event.pct is None else min(100, max(0, event.pct)) / 100
            position.reduce(time, "tp_partial", opened, fraction)
            if result.filled and not position.size:
                result.reason = "take_profit_partial"

    def settle_funding(self, time: int, opened: float) -> None:
        """Charge funding to the position carried into this minute."""
        while self.settlements and self.settlements[0][0] <= time:
            funded_at, rate = self.settlements.popleft()
            if funded_at >= self.result.setup.time and (
                self.last_funding is None or funded_at > self.last_funding
            ):
                self.result.funding -= self.side * rate * self.position.size * opened
                self.last_funding = funded_at

    def step(self, candle: Candle) -> bool:
        """Consume a candle, returning False if an earlier candle is missing."""
        result = self.result
        setup = result.setup
        if result.reason != "pending":
            return True
        time = candle.open_time_ms
        if time <= setup.time:
            return True
        if time != self.expected:
            return False
        self.expected += MINUTE_MS
        opened, high, low = candle.open, candle.high, candle.low
        adverse, favorable = (low, high) if self.side == 1 else (high, low)
        if time == self.first_open:
            assert setup.sl is not None
            planned = self.planned_entry(opened)
            assert planned is not None
            result.risk = abs(planned - setup.sl)
        if time >= self.expiry:
            self.orders.clear()
            if not self.position.size:
                result.reason = "expired"
                return True

        self.settle_funding(time, opened)

        if time >= self.deadline:
            self.position.reduce(time, "forced", opened, 1)
            result.reason = "forced"
            return True

        while self.updates and self.updates[0].time < time:
            event = self.updates.popleft()
            if event.time >= setup.time:
                self.apply(event, time, opened)
            if result.reason != "pending":
                return True

        entered = False
        if self.market_order:
            self.position.enter(time, opened, self.market_size, self.taker)
            self.market_order = False
            entered = True
        pending = []
        for level, size, placed in sorted(self.orders, key=lambda order: -self.side * order[0]):
            if self.side * (adverse - level) <= 0:
                marketable = time == placed and self.side * (opened - level) <= 0
                self.position.enter(time, opened if marketable else level, size,
                                    self.taker if marketable else self.maker)
                entered = True
            else:
                pending.append((level, size, placed))
        self.orders = pending

        touched = [
            target for target in self.position.targets if self.side * (favorable - target) >= 0
        ]
        if self.position.size and self.side * (adverse - self.stop) <= 0:
            if entered or touched:
                result.ambiguities += 1
                result.flags.add("same_candle")
            result.tp1 = result.tp1 or "loss"
            stop_price = opened if self.side * (opened - self.stop) <= 0 else self.stop
            if stop_price != self.stop:
                result.flags.add("stop_gap")
            self.position.reduce(time, "sl", stop_price, 1)
            result.reason = "sl"
            return True

        if self.position.size:
            for target in touched:
                if target == self.targets[0]:
                    result.tp1 = "win"
                self.position.exit(time, "tp", target, self.position.targets.pop(target),
                                   self.maker)
            if not self.position.size:
                result.reason = "tp"
                return True
        return True

    def finish(self, end: int | None = None) -> Result:
        """Final result; open trades become 'incomplete' (data ended) or 'missing_candles'."""
        result = self.result
        if result.reason == "skipped":
            return result
        flags = result.flags.copy()
        if not result.risk:
            flags.add("undefined_risk")
        if not self.entry_edges:
            flags.add("market_open_risk")
        if result.reason != "pending":
            return replace(result, flags=flags)
        reason = "incomplete" if end is not None and (
            self.expected >= boundary(end, "1m")
        ) else "missing_candles"
        return replace(result, reason=reason, exit_time=None, flags=flags)


def simulate(
    setup: Setup, candles: Iterable[Candle], funding: Sequence[tuple[int, float]] = (), *,
    end: int | None = None, allocation: tuple[float, float] | None = None,
    expiry_ms: int = LIMIT_EXPIRY_MS, maker: float = MAKER, taker: float = TAKER,
) -> Result:
    """Run one setup over 1-minute candles with worst-case ordering inside each minute."""
    simulation = Simulation(setup, funding, allocation=allocation, expiry_ms=expiry_ms,
                            maker=maker, taker=taker)
    if simulation.result.reason == "skipped":
        return simulation.result
    for candle in candles:
        if not simulation.step(candle):
            return simulation.finish()
        if simulation.result.reason != "pending":
            break
    return simulation.finish(end)
