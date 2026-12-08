"""Candles, candle intervals and UTC time helpers."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

MINUTE_MS = 60_000
HOUR_MS = 3_600_000
DAY_MS = 86_400_000
INTERVAL_MS = {
    **{f"{n}m": n * MINUTE_MS for n in (1, 3, 5, 15, 30)},
    **{f"{n}h": n * HOUR_MS for n in (1, 2, 4, 6, 8, 12)},
    "1d": DAY_MS, "3d": 3 * DAY_MS, "1w": 7 * DAY_MS,
}


@dataclass(frozen=True)
class Candle:
    """OHLCV for one bar; `close_time_ms` is inclusive (open + size - 1)."""

    open_time_ms: int
    open: float
    high: float
    low: float
    close: float
    volume: float
    quote_volume: float | None
    trades: int | None
    close_time_ms: int


def now_ms() -> int:
    """Current UTC time in milliseconds."""
    return int(datetime.now(UTC).timestamp() * 1000)


def boundary(timestamp: int, interval: str, steps: int = 0) -> int:
    """Floor to a UTC candle boundary and optionally step forward."""
    if interval not in INTERVAL_MS:
        raise ValueError(f"Unsupported candle interval: {interval}")
    size = INTERVAL_MS[interval]
    offset = 4 * DAY_MS if interval == "1w" else 0  # weeks start on Monday
    return ((timestamp - offset) // size + steps) * size + offset


def to_ms(value: str) -> int:
    """Parse an ISO-8601 time (naive means UTC) into milliseconds."""
    text = value.strip().replace("Z", "+00:00")
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return int(parsed.timestamp() * 1000)


def to_iso(ms: int | None) -> str | None:
    """Milliseconds to ISO-8601 UTC with a trailing Z."""
    if ms is None:
        return None
    return datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_candle(open_ms: int, interval: str, o: float, h: float, low: float, c: float,
                v: float) -> Candle:
    """Build a candle with the inclusive close time for its interval."""
    return Candle(open_ms, o, h, low, c, v, None, None, open_ms + INTERVAL_MS[interval] - 1)


def resample(candles: Sequence[Candle], interval: str) -> list[Candle]:
    """Merge candles into a larger interval (exact for OHLCV). Partial buckets are kept."""
    out: list[Candle] = []
    for candle in candles:
        start = boundary(candle.open_time_ms, interval)
        if out and out[-1].open_time_ms == start:
            last = out[-1]
            out[-1] = make_candle(start, interval, last.open, max(last.high, candle.high),
                                  min(last.low, candle.low), candle.close,
                                  last.volume + candle.volume)
        else:
            out.append(make_candle(start, interval, candle.open, candle.high, candle.low,
                                   candle.close, candle.volume))
    return out


def fill_gaps(candles: Sequence[Candle], interval: str) -> list[Candle]:
    """Insert flat zero-volume candles where a bar is missing (no trades in that bar)."""
    size = INTERVAL_MS[interval]
    out: list[Candle] = []
    for candle in candles:
        while out and candle.open_time_ms - out[-1].open_time_ms > size:
            prev = out[-1]
            t = prev.open_time_ms + size
            out.append(make_candle(t, interval, prev.close, prev.close, prev.close,
                                   prev.close, 0.0))
        out.append(candle)
    return out
