"""OHLCV for a symbol and timeframe: CoinGecko first, Binance USDT-M as labelled fallback.

Which path gives which candles (only closed candles are returned):

1. CoinGecko on-chain pool OHLCV (`/onchain/networks/solana/pools/{pool}/ohlcv/...`) for SOL
   and tokens that live on Solana. Real OHLCV with volume at 1m, 5m, 15m, 1h, 4h, 12h, 1d
   (30m = two 15m bars merged). Pool = the most traded pool of the token against USDC/USDT
   whose newest bar is under an hour old (stale pools are skipped).
   Minutes without a trade are missing in the feed, so they are filled with flat zero-volume
   candles at the last price (at the first known open if the gap starts a page).
   Prices are DEX spot prices, which can differ slightly from perp prices (basis).
2. CoinGecko `/coins/{id}/ohlc/range` for other coins at 1h (hourly, <=31 days per call),
   4h (merged from 1h) and 1d (daily, <=180 days per call). No volume in this feed (v=null).
   CoinGecko time stamps mark the candle close; we convert them to the open time.
3. Binance USDT-M public klines (source "binance-fallback") for everything else, e.g. 1m/15m
   on BTC or ETH: CoinGecko has no candles that fine for those coins.
"""

from dataclasses import dataclass
from typing import Literal

from perptail.binance import Binance
from perptail.coingecko import CoinGecko
from perptail.http import UpstreamError
from perptail.models import (
    DAY_MS,
    INTERVAL_MS,
    Candle,
    boundary,
    fill_gaps,
    make_candle,
    now_ms,
    resample,
)

WSOL = "So11111111111111111111111111111111111111112"
STABLES = {"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",  # USDC
           "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY4fsSFmyiQPySaB"}  # USDT
POOL_TIMEFRAMES = {"1m": ("minute", 1), "5m": ("minute", 5), "15m": ("minute", 15),
                   "1h": ("hour", 1), "4h": ("hour", 4), "12h": ("hour", 12),
                   "1d": ("day", 1)}
POOL_PAGE = 1000
POOL_STALE_MS = 3_600_000  # newest pool bar older than this: pool not used
POOL_RECHECK_MS = 3_600_000
NAN = float("nan")
Source = Literal["coingecko", "binance-fallback"]


@dataclass(frozen=True)
class CandleSet:
    """Candles plus where they came from."""

    candles: list[Candle]
    source: Source
    detail: str  # e.g. "coingecko-onchain:solana:<pool>" or "binance-usdm:SOLUSDT"


class CandleService:
    """Pick the best source for (symbol, interval) and fetch closed candles."""

    def __init__(self, coingecko: CoinGecko, binance: Binance) -> None:
        self.cg = coingecko
        self.binance = binance
        self._pools: dict[str, tuple[str | None, int]] = {}

    # --- source selection -------------------------------------------------------------
    def solana_address(self, symbol: str) -> str | None:
        """Mint address of a token on Solana (wrapped SOL for SOL), else None."""
        if symbol.upper() == "SOL":
            return WSOL
        coin_id = self.cg.coin_id(symbol)
        if coin_id is None:
            return None
        platforms = self.cg.coin(coin_id).get("platforms") or {}
        return platforms.get("solana") or None

    def solana_pool(self, symbol: str) -> str | None:
        """Most traded live pool of the token against USDC/USDT on Solana (rechecked hourly).

        A pool counts as live when its latest 1-minute bar is less than an hour old; a
        pool that stopped updating is skipped so we never chart stale prices.
        """
        key = symbol.upper()
        cached = self._pools.get(key)
        if cached is not None and now_ms() - cached[1] < POOL_RECHECK_MS:
            return cached[0]
        address = self.solana_address(key)
        candidates: list[tuple[float, str]] = []
        if address:
            for pool in self.cg.solana_token_pools(address):
                rel = pool.get("relationships", {})
                base = rel.get("base_token", {}).get("data", {}).get("id", "")
                quote = rel.get("quote_token", {}).get("data", {}).get("id", "")
                if base != f"solana_{address}" or quote.removeprefix("solana_") not in STABLES:
                    continue
                volume = float(pool["attributes"].get("volume_usd", {}).get("h24") or 0)
                candidates.append((volume, pool["attributes"]["address"]))
        best = None
        for _, pool in sorted(candidates, reverse=True)[:3]:
            if self.pool_is_live(pool):
                best = pool
                break
        self._pools[key] = (best, now_ms())
        return best

    def pool_is_live(self, pool: str) -> bool:
        latest = now_ms()
        rows = self.cg.pool_ohlcv(pool, "minute", 1, latest // 1000, 1, ttl=300)
        return bool(rows) and latest - int(rows[0][0]) * 1000 < POOL_STALE_MS

    def get(self, symbol: str, interval: str, start_ms: int, end_ms: int,
            prefer: str = "auto") -> CandleSet:
        """Closed candles opening in [start_ms, end_ms)."""
        if interval not in INTERVAL_MS:
            raise ValueError(f"Unsupported interval {interval}")
        end_ms = min(end_ms, boundary(now_ms(), interval))
        if prefer != "binance":
            pool = self.solana_pool(symbol) if interval in POOL_TIMEFRAMES or (
                interval == "30m") else None
            if pool:
                return self._pool(pool, interval, start_ms, end_ms)
            if interval in {"1h", "4h", "1d"}:
                coin_id = self.cg.coin_id(symbol)
                if coin_id:
                    return self._coin_ohlc(coin_id, interval, start_ms, end_ms)
            if prefer == "coingecko":
                raise UpstreamError(f"CoinGecko has no {interval} candles for {symbol}")
        candles = self.binance.klines(symbol, interval, start_ms, end_ms)
        return CandleSet(candles, "binance-fallback", f"binance-usdm:{Binance.symbol(symbol)}")

    # --- CoinGecko on-chain pool ------------------------------------------------------
    def _pool(self, pool: str, interval: str, start_ms: int, end_ms: int) -> CandleSet:
        base = "15m" if interval == "30m" else interval
        timeframe, aggregate = POOL_TIMEFRAMES[base]
        size = INTERVAL_MS[base]
        span = size * POOL_PAGE
        start = boundary(start_ms, base)
        rows: dict[int, list[float]] = {}
        page_end = (start // span) * span + span
        latest = boundary(now_ms(), base)
        while True:
            closed = page_end <= latest
            before_s = (page_end - size) // 1000
            for row in self.cg.pool_ohlcv(pool, timeframe, aggregate, before_s, POOL_PAGE,
                                          ttl=None if closed else 60):
                rows[int(row[0]) * 1000] = row
            if page_end >= end_ms:
                break
            page_end += span
        candles = [make_candle(t, base, float(r[1]), float(r[2]), float(r[3]), float(r[4]),
                               float(r[5])) for t, r in sorted(rows.items())]
        candles = fill_gaps(candles, base)
        if candles and start < candles[0].open_time_ms <= start + 60 * size:
            # No trade in the first bars of the page: flat bars at the first known open.
            first = candles[0]
            lead = range(start, first.open_time_ms, size)
            candles = [make_candle(t, base, first.open, first.open, first.open, first.open, 0.0)
                       for t in lead] + candles
        closed_before = now_ms()
        candles = [c for c in candles if start <= c.open_time_ms < end_ms
                   and c.open_time_ms + size <= closed_before]
        if interval != base:
            candles = [c for c in resample(candles, interval)
                       if c.close_time_ms < end_ms and c.open_time_ms >= start_ms]
        return CandleSet(candles, "coingecko", f"coingecko-onchain:solana:{pool}")

    # --- CoinGecko coin OHLC ----------------------------------------------------------
    def _coin_ohlc(self, coin_id: str, interval: str, start_ms: int, end_ms: int) -> CandleSet:
        daily = interval == "1d"
        base = "1d" if daily else "1h"
        size = INTERVAL_MS[base]
        chunk = (180 if daily else 30) * DAY_MS
        latest = now_ms()
        rows: dict[int, list[float]] = {}
        page = (boundary(start_ms, base) // chunk) * chunk
        while page < end_ms:
            closed = page + chunk + size <= latest
            data = self.cg.ohlc_range(coin_id, page // 1000, min(page + chunk, latest) // 1000,
                                      "daily" if daily else "hourly",
                                      ttl=None if closed else 120)
            for row in data:
                opened = int(row[0]) - size  # CoinGecko stamps the close time
                if start_ms <= opened < end_ms and opened + size <= latest:
                    rows[opened] = row
            page += chunk
        candles = [make_candle(t, base, float(r[1]), float(r[2]), float(r[3]), float(r[4]), NAN)
                   for t, r in sorted(rows.items())]
        if interval == "4h":
            candles = [c for c in resample(candles, "4h") if c.close_time_ms < end_ms]
        return CandleSet(candles, "coingecko", f"coingecko-ohlc:{coin_id}")
