"""Offline stand-ins for the providers the Arena reads (synthetic candles, nothing real).

`Market` holds seeded 1-minute candles per symbol; 15m / 1h... candles are merged from them
exactly like `CandleService` does. The monitor, Binance and token-security fakes answer with
fixed, plausible numbers so every Arena path runs without the network.
"""

import random

from perptail.arena.data import ArenaData
from perptail.candles import CandleSet
from perptail.http import UpstreamError
from perptail.models import INTERVAL_MS, Candle, boundary, make_candle, resample

MINUTE = 60_000
DAY = 86_400_000
T0 = 1_793_000_000_000 // DAY * DAY  # a UTC midnight, late 2026


def minute_candles(seed: int, minutes: int, start_ms: int = T0, price: float = 100.0,
                   regime_len: int = 700) -> list[Candle]:
    """Random walk with a new drift every `regime_len` minutes, so trends and pullbacks occur."""
    rng = random.Random(seed)
    out, drift = [], 0.0
    for i in range(minutes):
        if i % regime_len == 0:
            drift = rng.choice([-1, 1]) * rng.uniform(0.00005, 0.0004)
        opened = price
        close = opened * (1 + drift + rng.gauss(0, 0.0007))
        high = max(opened, close) * (1 + abs(rng.gauss(0, 0.0004)))
        low = min(opened, close) * (1 - abs(rng.gauss(0, 0.0004)))
        volume = rng.uniform(5, 50) * (4 if abs(close - opened) / opened > 0.0015 else 1)
        out.append(make_candle(start_ms + i * MINUTE, "1m", opened, high, low, close, volume))
        price = close
    return out


class Market:
    """Candles per symbol and a clock; `now` can move to replay a live run."""

    def __init__(self, series: dict[str, list[Candle]], now_ms: int) -> None:
        self.series = series
        self.now_ms = now_ms
        self.calls: list[tuple[str, str]] = []

    def get(self, symbol: str, interval: str, start_ms: int, end_ms: int,
            prefer: str = "auto") -> CandleSet:
        self.calls.append((symbol, interval))
        if symbol not in self.series:
            raise UpstreamError(f"no candles for {symbol}", 400, "binance")
        end = min(end_ms, boundary(self.now_ms, interval))
        minutes = [c for c in self.series[symbol] if c.open_time_ms + MINUTE <= self.now_ms]
        merged = minutes if interval == "1m" else resample(minutes, interval)
        size = INTERVAL_MS[interval]
        rows = [c for c in merged if start_ms <= c.open_time_ms < end
                and c.open_time_ms + size <= self.now_ms]
        return CandleSet(rows, "binance-fallback", f"binance-usdm:{symbol}USDT")


class FakeBinance:
    def __init__(self, rate: float = 0.0001) -> None:
        self.rate = rate

    def funding_history(self, symbol: str, start_ms: int, end_ms: int):
        t = start_ms // (8 * 60 * MINUTE) * (8 * 60 * MINUTE)
        out = []
        while t < end_ms:
            if t >= start_ms:
                out.append((t, self.rate))
            t += 8 * 60 * MINUTE
        return out

    def funding_intervals(self):
        return {}


class FakeMonitor:
    """One liquid Pacifica venue per symbol, priced at the market's last close."""

    def __init__(self, market: Market, hourly_funding: float = 0.000005,
                 fail: bool = False) -> None:
        self.market = market
        self.hourly_funding = hourly_funding
        self.fail = fail

    def rows(self, symbols, **_):
        if self.fail:
            raise UpstreamError("coingecko /derivatives: HTTP 429", 429, "coingecko")
        rows = []
        for symbol in symbols:
            minutes = [c for c in self.market.series[symbol]
                       if c.open_time_ms + MINUTE <= self.market.now_ms]
            price = minutes[-1].close
            venue = {"venue": "Pacifica", "exchange_id": "pacifica", "price": price,
                     "funding_rate": self.hourly_funding, "funding_interval_h": 1,
                     "funding_apr": self.hourly_funding * 24 * 365,
                     "open_interest_usd": 5e6, "volume_24h_usd": 5e7, "liquid": True}
            rows.append({"symbol": symbol, "coin_id": symbol.lower(), "venues": [venue]})
        return {"rows": rows}


class FakeTokens:
    def report(self, symbol=None, address=None):
        if symbol == "JUP":
            return {"symbol": "JUP", "applicable": True, "address": "JUPtest", "gt_score": 90.0,
                    "gt_verified": True, "is_honeypot": None, "mint_authority": False,
                    "freeze_authority": False, "blocked": False, "verdict": ["No red flags"],
                    "checks": [{"id": "token_gt_score", "ok": True, "hard": False,
                                "message": "GT score 90"}]}
        return {"symbol": symbol, "applicable": False, "blocked": False, "verdict": ["n/a"],
                "checks": [{"id": "token_security", "ok": True, "hard": False,
                            "message": "Not applicable"}]}


def make_data(market: Market, **kw) -> ArenaData:
    return ArenaData(market, FakeBinance(kw.get("rate", 0.0001)),  # type: ignore[arg-type]
                     FakeMonitor(market, kw.get("hourly", 0.000005),
                                 kw.get("fail", False)),  # type: ignore[arg-type]
                     FakeTokens())  # type: ignore[arg-type]
