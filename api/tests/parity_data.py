"""Seeded synthetic candles and setups for the parity tests.

The same generator feeds the original private engine (to record expected values once)
and this repo's port (in the tests). Plain tuples only, so both sides build their own
Candle type. Nothing here is market data.
"""

import random

MINUTE = 60_000


def minute_bars(seed: int, count: int, start_price: float = 100.0,
                start_ms: int = MINUTE) -> list[tuple]:
    """(open_ms, open, high, low, close, volume) random-walk minute bars."""
    rng = random.Random(seed)
    price = start_price
    bars = []
    for i in range(count):
        opened = price * (1 + rng.gauss(0, 0.0004)) if rng.random() < 0.05 else price
        close = opened * (1 + rng.gauss(0, 0.002))
        high = max(opened, close) * (1 + abs(rng.gauss(0, 0.001)))
        low = min(opened, close) * (1 - abs(rng.gauss(0, 0.001)))
        bars.append((start_ms + i * MINUTE, round(opened, 4), round(high, 4), round(low, 4),
                     round(close, 4), round(rng.uniform(10, 1000), 2)))
        price = close
    return bars


def setups(seed: int, count: int) -> list[dict]:
    """Random trade plans around price 100 posted at t=0."""
    rng = random.Random(seed)
    out = []
    for _ in range(count):
        side = rng.choice(["LONG", "SHORT"])
        sign = 1 if side == "LONG" else -1
        entry_now = rng.random() < 0.35
        n_entries = 0 if entry_now and rng.random() < 0.5 else rng.choice([1, 2])
        entries = sorted({round(100 - sign * rng.uniform(0, 1.5), 2) for _ in range(n_entries)})
        ref = min(entries) if side == "LONG" and entries else max(entries) if entries else 100
        sl = round(ref - sign * rng.uniform(0.5, 3), 2)
        tps = sorted({round(ref + sign * rng.uniform(0.5, 6), 2)
                      for _ in range(rng.choice([1, 2, 3]))})
        allocation = rng.choice([None, None, (0.7, 0.3), (1.0, 0.0)])
        out.append({"side": side, "entries": entries, "entry_now": entry_now, "sl": sl,
                    "tp": tps, "allocation": allocation})
    return out


def funding(seed: int, count: int) -> list[tuple[int, float]]:
    """Settlements every 8 hours from t=8h with random signed rates."""
    rng = random.Random(seed)
    return [((i + 1) * 480 * MINUTE, round(rng.gauss(0, 0.0003), 6)) for i in range(count)]


def trend_bars(seed: int, count: int, size_ms: int = 15 * MINUTE) -> list[tuple]:
    """Bars with trending regimes so the Confluence engine fires signals."""
    rng = random.Random(seed)
    price, drift = 100.0, 0.0
    bars = []
    for i in range(count):
        if i % 60 == 0:
            drift = rng.choice([-1, 1]) * rng.uniform(0.0005, 0.004)
        opened = price
        close = opened * (1 + drift + rng.gauss(0, 0.004))
        high = max(opened, close) * (1 + abs(rng.gauss(0, 0.002)))
        low = min(opened, close) * (1 - abs(rng.gauss(0, 0.002)))
        volume = rng.uniform(100, 1000) * (3 if abs(close - opened) / opened > 0.006 else 1)
        bars.append((i * size_ms, opened, high, low, close, volume))
        price = close
    return bars
