"""Funding & basis monitor: one row per symbol, one entry per venue.

Data: CoinGecko `/derivatives/exchanges/{id}?include_tickers=unexpired` for each venue in
VENUES, refined with the more precise values of `/derivatives` when the same ticker is there
(the per-venue endpoint rounds funding to 3 decimals of a percent).

Units: CoinGecko gives `funding_rate` in percent per funding period; we return decimals
(0.0001 = 0.01 %). `basis` = (price - index) / index, computed here.
`funding_apr` = funding_rate * (24 / funding_interval_h) * 365 (simple, not compounded).

Funding intervals (hours) used, see FUNDING_INTERVAL_H:
- Binance: 8h, except symbols Binance lists with another interval in `/fapi/v1/fundingInfo`
  (public complement, e.g. 4h for some alts).
- Bybit, OKX: 8h (their default; some alts use 4h, which we do not detect).
- Hyperliquid: 1h (funding paid every hour; CoinGecko shows the hourly rate).
- Pacifica: 1h (hourly funding; CoinGecko shows the hourly rate).
- GMX v2 on Solana: 1h (GMX accrues funding continuously and quotes it per hour).
"""

from datetime import UTC, datetime
from typing import Any

from perptail.binance import Binance
from perptail.coingecko import CoinGecko
from perptail.http import UpstreamError

VENUES = ["binance_futures", "bybit", "okex_swap", "hyperliquid", "pacifica",
          "gmx-perpetuals-v2-solana"]
SOLANA_VENUES = {"pacifica", "gmx-perpetuals-v2-solana"}
FUNDING_INTERVAL_H = {"binance_futures": 8, "bybit": 8, "okex_swap": 8, "hyperliquid": 1,
                      "pacifica": 1, "gmx-perpetuals-v2-solana": 1}
DEFAULT_INTERVAL_H = 8
QUOTES = {"USDT", "USDC", "USD"}


def _float(value: Any) -> float | None:
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def funding_apr(rate: float, interval_h: float) -> float:
    """Annualise a per-period decimal funding rate (simple)."""
    return rate * (24 / interval_h) * 365


def basis(price: float | None, index: float | None) -> float | None:
    if price is None or not index:
        return None
    return (price - index) / index


class Monitor:
    """Build monitor rows from CoinGecko derivatives data."""

    def __init__(self, coingecko: CoinGecko, binance: Binance | None = None,
                 venues: list[str] | None = None) -> None:
        self.cg = coingecko
        self.binance = binance
        self.venues = venues or VENUES

    def binance_intervals(self) -> dict[str, int]:
        if self.binance is None:
            return {}
        try:
            return self.binance.funding_intervals()
        except UpstreamError:
            return {}

    def interval_h(self, exchange_id: str, ticker_symbol: str,
                   binance_intervals: dict[str, int]) -> int:
        if exchange_id == "binance_futures":
            return binance_intervals.get(ticker_symbol, DEFAULT_INTERVAL_H)
        return FUNDING_INTERVAL_H.get(exchange_id, DEFAULT_INTERVAL_H)

    def precise_rows(self) -> dict[tuple[str, str], dict[str, Any]]:
        """`/derivatives` rows keyed by (exchange_id, ticker symbol)."""
        try:
            rows = self.cg.derivatives()
        except UpstreamError:
            return {}
        return {(r.get("exchange_id", ""), r.get("symbol", "")): r for r in rows}

    def venue_entry(self, exchange_id: str, name: str, ticker: dict[str, Any],
                    precise: dict[str, Any] | None, intervals: dict[str, int]) -> dict[str, Any]:
        price = _float(ticker.get("last"))
        index = _float(ticker.get("index"))
        rate_pct = _float(ticker.get("funding_rate"))
        open_interest = _float(ticker.get("open_interest_usd"))
        if precise is not None:
            price = _float(precise.get("price")) or price
            index = _float(precise.get("index")) or index
            rate_pct = _float(precise.get("funding_rate"))
            open_interest = _float(precise.get("open_interest")) or open_interest
        rate = rate_pct / 100 if rate_pct is not None else None
        interval = self.interval_h(exchange_id, ticker.get("symbol", ""), intervals)
        return {
            "venue": name, "exchange_id": exchange_id, "is_solana": exchange_id in SOLANA_VENUES,
            "ticker": ticker.get("symbol"), "price": price, "index": index,
            "basis": basis(price, index), "funding_rate": rate,
            "funding_apr": funding_apr(rate, interval) if rate is not None else None,
            "open_interest_usd": open_interest,
            "volume_24h_usd": _float((ticker.get("converted_volume") or {}).get("usd")),
            "funding_interval_h": interval,
        }

    def rows(self, symbols: list[str]) -> dict[str, Any]:
        """The /api/monitor payload."""
        wanted = [s.strip().upper() for s in symbols if s.strip()]
        precise = self.precise_rows()
        intervals = self.binance_intervals()
        per_symbol: dict[str, list[dict[str, Any]]] = {s: [] for s in wanted}
        coin_ids: dict[str, str | None] = dict.fromkeys(wanted)
        errors = []
        for exchange_id in self.venues:
            try:
                venue = self.cg.derivatives_exchange(exchange_id)
            except UpstreamError as error:
                errors.append(str(error))
                continue
            best: dict[str, dict[str, Any]] = {}
            for ticker in venue.get("tickers", []):
                base = str(ticker.get("base", "")).upper()
                if base not in per_symbol or ticker.get("contract_type") != "perpetual":
                    continue
                if str(ticker.get("target", "")).upper() not in QUOTES:
                    continue
                volume = _float((ticker.get("converted_volume") or {}).get("usd")) or 0.0
                current = best.get(base)
                current_volume = _float(
                    ((current or {}).get("converted_volume") or {}).get("usd")) or 0.0
                if current is None or volume > current_volume:
                    best[base] = ticker
            for base, ticker in best.items():
                coin_ids[base] = coin_ids[base] or ticker.get("coin_id")
                entry = self.venue_entry(exchange_id, venue.get("name", exchange_id), ticker,
                                         precise.get((exchange_id, ticker.get("symbol", ""))),
                                         intervals)
                per_symbol[base].append(entry)
        rows = []
        for symbol in wanted:
            venues = sorted(per_symbol[symbol], key=lambda v: -(v["open_interest_usd"] or 0))
            rows.append({"symbol": symbol, "coin_id": coin_ids[symbol], "venues": venues,
                         **spread(venues)})
        rows.sort(key=lambda r: -(r["max_funding_spread_apr"] or 0))
        payload: dict[str, Any] = {
            "as_of": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source": "coingecko", "rows": rows,
        }
        if errors:
            payload["errors"] = errors
        return payload


def spread(venues: list[dict[str, Any]]) -> dict[str, Any]:
    """Largest funding APR gap: short the highest-funding venue, long the lowest."""
    priced = [v for v in venues if v["funding_apr"] is not None]
    if len(priced) < 2:
        return {"max_funding_spread_apr": 0.0, "note": "need two venues with funding"}
    high = max(priced, key=lambda v: v["funding_apr"])
    low = min(priced, key=lambda v: v["funding_apr"])
    return {
        "max_funding_spread_apr": high["funding_apr"] - low["funding_apr"],
        "note": f"short {high['venue']} / long {low['venue']} spread",
    }
