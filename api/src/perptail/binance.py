"""Binance USDT-M public data, used only as a labelled complement to CoinGecko.

- klines: real 1m..1d perp candles when CoinGecko has no candles that fine.
- funding history: what longs paid shorts at each settlement (decimal rate).
- funding info: symbols whose funding interval is not 8h.
"""

from typing import Any

import httpx

from perptail.cache import Cache
from perptail.http import JsonHttp
from perptail.models import INTERVAL_MS, Candle, boundary, now_ms

FAPI_URL = "https://fapi.binance.com"
KLINE_LIMIT = 1500
FUNDING_LIMIT = 1000


class Binance:
    """Thin wrapper over the public futures endpoints (no key needed)."""

    def __init__(self, *, cache: Cache | None = None, client: httpx.Client | None = None,
                 **http_options: Any) -> None:
        self.http = JsonHttp("binance", FAPI_URL, cache=cache, client=client, **http_options)

    @staticmethod
    def symbol(base: str) -> str:
        return f"{base.upper()}USDT"

    def klines(self, base: str, interval: str, start_ms: int, end_ms: int) -> list[Candle]:
        """Candles opening in [start_ms, end_ms). Closed pages are cached forever."""
        size = INTERVAL_MS[interval]
        start = boundary(start_ms, interval)
        page_span = size * KLINE_LIMIT
        out: list[Candle] = []
        page = (start // page_span) * page_span
        latest = now_ms()
        while page < end_ms:
            page_end = page + page_span
            closed = page_end <= boundary(latest, interval)
            rows = self.http.get("/fapi/v1/klines", {
                "symbol": self.symbol(base), "interval": interval, "startTime": page,
                "endTime": page_end - 1, "limit": KLINE_LIMIT,
            }, ttl=None if closed else 30)
            for row in rows:
                t = int(row[0])
                if start <= t < end_ms and t + size <= latest:
                    out.append(Candle(t, float(row[1]), float(row[2]), float(row[3]),
                                      float(row[4]), float(row[5]), float(row[7]),
                                      int(row[8]), int(row[6])))
            page = page_end
        return out

    def funding_history(self, base: str, start_ms: int, end_ms: int) -> list[tuple[int, float]]:
        """(settlement time ms, decimal rate) between start and end."""
        out: list[tuple[int, float]] = []
        span = 30 * 86_400_000
        page = (start_ms // span) * span
        latest = now_ms()
        while page < end_ms:
            closed = page + span <= latest
            rows = self.http.get("/fapi/v1/fundingRate", {
                "symbol": self.symbol(base), "startTime": page, "endTime": page + span - 1,
                "limit": FUNDING_LIMIT,
            }, ttl=None if closed else 300)
            out += [(int(r["fundingTime"]), float(r["fundingRate"])) for r in rows
                    if start_ms <= int(r["fundingTime"]) < end_ms]
            page += span
        return out

    def funding_intervals(self) -> dict[str, int]:
        """Symbols with a non-default funding interval, in hours."""
        rows = self.http.get("/fapi/v1/fundingInfo", ttl=3600)
        return {r["symbol"]: int(r["fundingIntervalHours"]) for r in rows}
