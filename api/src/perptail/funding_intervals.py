"""Funding interval per venue ticker, so funding rates are annualised with the right period.

CoinGecko gives the funding rate per period but not the period itself. We read it from each
venue's public API (no key) where one exists, else use the venue's documented default:

- Binance: `/fapi/v1/fundingInfo` lists symbols that are not 8h (see `perptail.binance`).
- Bybit: `/v5/market/instruments-info` gives `fundingInterval` in minutes per symbol
  (480 = 8h, 240 = 4h, 60 = 1h).
- OKX: `/api/v5/public/funding-rate?instId=...` gives the next two settlement times; the gap
  between them is the interval.
- Hyperliquid, Pacifica, GMX v2 (Solana): 1h from their docs (no per-market difference).

`source` says where each interval came from: "venue-api", "venue-docs" or "assumed"
(the venue API failed or did not list the ticker, so the 8h default is used).
"""

from dataclasses import dataclass
from typing import Any

import httpx

from perptail.cache import Cache
from perptail.http import JsonHttp, UpstreamError

BYBIT_URL = "https://api.bybit.com"
OKX_URL = "https://www.okx.com"
HOUR_MS = 3_600_000
DEFAULT_INTERVAL_H = 8.0
DOCUMENTED_H = {"hyperliquid": 1.0, "pacifica": 1.0, "gmx-perpetuals-v2-solana": 1.0}


@dataclass(frozen=True)
class Interval:
    hours: float
    source: str  # "venue-api" | "venue-docs" | "assumed"


ASSUMED = Interval(DEFAULT_INTERVAL_H, "assumed")


class VenueIntervals:
    """Bybit and OKX funding intervals from their public APIs (cached for an hour)."""

    def __init__(self, *, cache: Cache | None = None, client: httpx.Client | None = None,
                 **http_options: Any) -> None:
        self.bybit = JsonHttp("bybit", BYBIT_URL, cache=cache, client=client, **http_options)
        self.okx = JsonHttp("okx", OKX_URL, cache=cache, client=client, **http_options)

    def bybit_hours(self) -> dict[str, float]:
        """Bybit perp symbol -> funding interval in hours (linear and inverse)."""
        out: dict[str, float] = {}
        for category in ("linear", "inverse"):
            cursor = ""
            for _ in range(10):  # a few pages at most
                params: dict[str, Any] = {"category": category, "limit": 1000}
                if cursor:
                    params["cursor"] = cursor
                body = self.bybit.get("/v5/market/instruments-info", params, ttl=3600)
                result = (body.get("result") if isinstance(body, dict) else None) or {}
                for row in result.get("list") or []:
                    minutes = _number(row.get("fundingInterval"))
                    if minutes:  # 0 for dated futures
                        out[row["symbol"]] = minutes / 60
                cursor = result.get("nextPageCursor") or ""
                if not cursor:
                    break
        return out

    def okx_hours(self, inst_id: str) -> float | None:
        """OKX swap funding interval in hours, from its next two settlement times."""
        body = self.okx.get("/api/v5/public/funding-rate", {"instId": inst_id}, ttl=3600)
        rows = (body.get("data") if isinstance(body, dict) else None) or []
        if not rows:
            return None
        row = rows[0]
        current = _number(row.get("fundingTime"))
        later = _number(row.get("nextFundingTime"))
        earlier = _number(row.get("prevFundingTime"))
        if current and later and later > current:
            return (later - current) / HOUR_MS
        if current and earlier and current > earlier:
            return (current - earlier) / HOUR_MS
        return None


class IntervalResolver:
    """Look up the interval for (venue, ticker symbol), fetching venue data at most once."""

    def __init__(self, venues: VenueIntervals | None, binance: dict[str, int] | None) -> None:
        self.venues = venues
        self.binance = binance  # None: Binance fundingInfo unavailable
        self._bybit: dict[str, float] | None = None
        self._bybit_failed = False

    def get(self, exchange_id: str, ticker_symbol: str) -> Interval:
        if exchange_id in DOCUMENTED_H:
            return Interval(DOCUMENTED_H[exchange_id], "venue-docs")
        if exchange_id == "binance_futures":
            if self.binance is None:
                return ASSUMED
            # fundingInfo lists only the symbols that differ from Binance's 8h default.
            return Interval(float(self.binance.get(ticker_symbol, 8)), "venue-api")
        if exchange_id == "bybit":
            hours = self._bybit_table().get(ticker_symbol)
            return Interval(hours, "venue-api") if hours else ASSUMED
        if exchange_id == "okex_swap" and self.venues is not None:
            try:
                hours = self.venues.okx_hours(ticker_symbol)
            except UpstreamError:
                hours = None
            return Interval(hours, "venue-api") if hours else ASSUMED
        return ASSUMED

    def _bybit_table(self) -> dict[str, float]:
        if self._bybit is None and not self._bybit_failed and self.venues is not None:
            try:
                self._bybit = self.venues.bybit_hours()
            except UpstreamError:
                self._bybit_failed = True
        return self._bybit or {}


def _number(value: Any) -> float | None:
    try:
        return float(value) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None
