"""CoinGecko API client (Pro by default, Demo with COINGECKO_PLAN=demo). Server side only."""

from typing import Any

import httpx

from perptail.cache import Cache
from perptail.config import setting
from perptail.http import JsonHttp

PRO_URL = "https://pro-api.coingecko.com/api/v3"
DEMO_URL = "https://api.coingecko.com/api/v3"

# Big, well known symbols; anything else goes through /search.
KNOWN_IDS = {
    "BTC": "bitcoin", "ETH": "ethereum", "SOL": "solana", "BNB": "binancecoin",
    "XRP": "ripple", "DOGE": "dogecoin", "HYPE": "hyperliquid", "SUI": "sui",
    "JUP": "jupiter-exchange-solana", "BONK": "bonk", "WIF": "dogwifcoin",
    "PENGU": "pudgy-penguins", "PEPE": "pepe", "ZEC": "zcash", "NEAR": "near",
    "LINK": "chainlink", "AVAX": "avalanche-2", "ADA": "cardano", "TRX": "tron",
    "LTC": "litecoin", "UNI": "uniswap", "STRK": "starknet",
}


class CoinGecko:
    """Typed helpers for the CoinGecko endpoints PerpTail uses."""

    def __init__(self, api_key: str | None = None, plan: str | None = None, *,
                 cache: Cache | None = None, client: httpx.Client | None = None,
                 **http_options: Any) -> None:
        key = api_key if api_key is not None else setting("COINGECKO_API_KEY")
        plan = (plan or setting("COINGECKO_PLAN", "pro")).lower()
        base, header = (DEMO_URL, "x-cg-demo-api-key") if plan == "demo" else (
            PRO_URL, "x-cg-pro-api-key")
        headers = {header: key} if key else {}
        self.http = JsonHttp("coingecko", base, headers, cache=cache, client=client,
                             **http_options)

    def get(self, path: str, params: dict[str, Any] | None = None,
            ttl: float | None = 60.0) -> Any:
        return self.http.get(path, params, ttl)

    # --- core --------------------------------------------------------------------------
    def ping(self) -> dict[str, Any]:
        return self.get("/ping", ttl=30)

    def search(self, query: str) -> dict[str, Any]:
        return self.get("/search", {"query": query}, ttl=3600)

    def simple_price(self, ids: list[str]) -> dict[str, Any]:
        return self.get("/simple/price", {"ids": ",".join(ids), "vs_currencies": "usd"}, ttl=30)

    def markets(self, order: str = "volume_desc", per_page: int = 50) -> list[dict[str, Any]]:
        return self.get("/coins/markets", {"vs_currency": "usd", "order": order,
                                           "per_page": per_page, "page": 1}, ttl=300)

    def trending(self) -> dict[str, Any]:
        return self.get("/search/trending", ttl=300)

    def coin(self, coin_id: str) -> dict[str, Any]:
        params = {"localization": "false", "tickers": "false", "market_data": "false",
                  "community_data": "false", "developer_data": "false"}
        return self.get(f"/coins/{coin_id}", params, ttl=86_400)

    # --- derivatives -------------------------------------------------------------------
    def derivatives(self) -> list[dict[str, Any]]:
        """Top derivative tickers across venues (CoinGecko returns ~100 rows)."""
        return self.get("/derivatives", {"include_tickers": "unexpired"}, ttl=60)

    def derivatives_exchange(self, exchange_id: str) -> dict[str, Any]:
        """One venue with all of its tickers."""
        return self.get(f"/derivatives/exchanges/{exchange_id}",
                        {"include_tickers": "unexpired"}, ttl=60)

    # --- candles -----------------------------------------------------------------------
    def ohlc_range(self, coin_id: str, start_s: int, end_s: int, interval: str,
                   ttl: float | None) -> list[list[float]]:
        """`/coins/{id}/ohlc/range`: interval 'hourly' (<=31 days) or 'daily' (<=180 days)."""
        params = {"vs_currency": "usd", "from": start_s, "to": end_s, "interval": interval}
        return self.get(f"/coins/{coin_id}/ohlc/range", params, ttl=ttl)

    def solana_token_pools(self, address: str) -> list[dict[str, Any]]:
        data = self.get(f"/onchain/networks/solana/tokens/{address}/pools", {"page": 1},
                        ttl=86_400)
        return data.get("data", [])

    def solana_token_info(self, address: str) -> dict[str, Any]:
        """`/onchain/networks/solana/tokens/{address}/info`: GeckoTerminal token security info."""
        data = self.get(f"/onchain/networks/solana/tokens/{address}/info", ttl=3600)
        return data.get("data", {}).get("attributes", {})

    def solana_search_pools(self, query: str) -> dict[str, Any]:
        """`/onchain/search/pools` on Solana, with the base tokens included."""
        return self.get("/onchain/search/pools", {"query": query, "network": "solana",
                                                  "include": "base_token", "page": 1},
                        ttl=3600)

    def pool_ohlcv(self, pool: str, timeframe: str, aggregate: int, before_s: int,
                   limit: int, ttl: float | None) -> list[list[float]]:
        """`/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}`, newest first."""
        params = {"aggregate": aggregate, "before_timestamp": before_s, "limit": limit,
                  "currency": "usd"}
        data = self.get(f"/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}", params,
                        ttl=ttl)
        return data.get("data", {}).get("attributes", {}).get("ohlcv_list", [])

    # --- lookups -----------------------------------------------------------------------
    def coin_id(self, symbol: str) -> str | None:
        """Map a ticker like 'SOL' to a CoinGecko coin id."""
        symbol = symbol.upper()
        if symbol in KNOWN_IDS:
            return KNOWN_IDS[symbol]
        coins = [c for c in self.search(symbol).get("coins", [])
                 if c.get("symbol", "").upper() == symbol]
        coins.sort(key=lambda c: c.get("market_cap_rank") or 10**9)
        return coins[0]["id"] if coins else None
