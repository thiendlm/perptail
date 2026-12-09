"""Funding & basis monitor: one row per symbol, one entry per venue.

Data: CoinGecko `/derivatives/exchanges/{id}?include_tickers=unexpired` for each venue in
VENUES, refined with the more precise values of `/derivatives` when the same ticker is there
(the per-venue endpoint rounds funding to 3 decimals of a percent).

Units: CoinGecko gives `funding_rate` in percent per funding period; we return decimals
(0.0001 = 0.01 %). `basis` = (price - index) / index, computed here.
`funding_apr` = funding_rate * (24 / funding_interval_h) * 365 (simple, not compounded).

Funding intervals: CoinGecko does not say how long a funding period is, so each venue
entry carries `funding_interval_h` and `funding_interval_source` from
`perptail.funding_intervals` (Binance / Bybit / OKX public APIs, Hyperliquid / Pacifica /
GMX docs = 1h, else an 8h "assumed" default).

A `/derivatives` row refines price, index, funding and OI only where it has a value: a
missing field never overwrites the per-venue value.

Liquidity: a venue is `liquid` when open interest >= `min_oi` and 24h volume >= `min_vol`
(USD, defaults MIN_OI_USD / MIN_VOL_USD). The headline `max_funding_spread_apr` uses liquid
venues only, so a thin market with an extreme rate cannot drive it;
`max_funding_spread_apr_all` keeps every venue for transparency. A funding rate of exactly 0
on a low-volume venue is flagged "funding not reported": CoinGecko rounds per-venue funding
to 0.001 % per period, so 0 is a real (rounded) value on busy markets but on a thin market
it usually just means no funding is being set.
"""

from datetime import UTC, datetime
from typing import Any

from perptail.binance import Binance
from perptail.coingecko import CoinGecko
from perptail.funding_intervals import IntervalResolver, VenueIntervals
from perptail.http import UpstreamError

VENUES = ["binance_futures", "bybit", "okex_swap", "hyperliquid", "pacifica",
          "gmx-perpetuals-v2-solana"]
SOLANA_VENUES = {"pacifica", "gmx-perpetuals-v2-solana"}
QUOTES = {"USDT", "USDC", "USD"}
MIN_OI_USD = 250_000.0
MIN_VOL_USD = 100_000.0


def _float(value: Any) -> float | None:
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def funding_apr(rate: float, interval_h: float) -> float:
    """Annualise a per-period decimal funding rate (simple)."""
    return rate * (24 / interval_h) * 365


def liquidity(entry: dict[str, Any], min_oi: float = MIN_OI_USD,
              min_vol: float = MIN_VOL_USD) -> tuple[bool, str | None]:
    """(liquid, reason when not liquid) for one venue entry."""
    open_interest = entry.get("open_interest_usd") or 0.0
    volume = entry.get("volume_24h_usd") or 0.0
    reasons = []
    if open_interest < min_oi:
        reasons.append(f"open interest ${open_interest:,.0f} < ${min_oi:,.0f}")
    if volume < min_vol:
        reasons.append(f"24h volume ${volume:,.0f} < ${min_vol:,.0f}")
        if entry.get("funding_rate") == 0:
            reasons.append("funding not reported (exactly 0 on a thin market)")
    return (not reasons, "; ".join(reasons) or None)


def basis(price: float | None, index: float | None) -> float | None:
    if price is None or not index:
        return None
    return (price - index) / index


class Monitor:
    """Build monitor rows from CoinGecko derivatives data."""

    def __init__(self, coingecko: CoinGecko, binance: Binance | None = None,
                 venues: list[str] | None = None,
                 intervals: VenueIntervals | None = None) -> None:
        self.cg = coingecko
        self.binance = binance
        self.venues = venues or VENUES
        self.intervals = intervals

    def binance_intervals(self) -> dict[str, int] | None:
        """Binance symbols with a non-8h interval; None when unavailable."""
        if self.binance is None:
            return None
        try:
            return self.binance.funding_intervals()
        except UpstreamError:
            return None

    def precise_rows(self) -> dict[tuple[str, str], dict[str, Any]]:
        """`/derivatives` rows keyed by (exchange_id, ticker symbol)."""
        try:
            rows = self.cg.derivatives()
        except UpstreamError:
            return {}
        return {(r.get("exchange_id", ""), r.get("symbol", "")): r for r in rows}

    def venue_entry(self, exchange_id: str, name: str, ticker: dict[str, Any],
                    precise: dict[str, Any] | None,
                    intervals: IntervalResolver) -> dict[str, Any]:
        price = _float(ticker.get("last"))
        index = _float(ticker.get("index"))
        rate_pct = _float(ticker.get("funding_rate"))
        open_interest = _float(ticker.get("open_interest_usd"))
        if precise is not None:
            price = _float(precise.get("price")) or price
            index = _float(precise.get("index")) or index
            precise_rate = _float(precise.get("funding_rate"))
            rate_pct = precise_rate if precise_rate is not None else rate_pct
            open_interest = _float(precise.get("open_interest")) or open_interest
        rate = rate_pct / 100 if rate_pct is not None else None
        interval = intervals.get(exchange_id, str(ticker.get("symbol", "")))
        return {
            "venue": name, "exchange_id": exchange_id, "is_solana": exchange_id in SOLANA_VENUES,
            "ticker": ticker.get("symbol"), "price": price, "index": index,
            "basis": basis(price, index), "funding_rate": rate,
            "funding_apr": funding_apr(rate, interval.hours) if rate is not None else None,
            "open_interest_usd": open_interest,
            "volume_24h_usd": _float((ticker.get("converted_volume") or {}).get("usd")),
            "funding_interval_h": interval.hours,
            "funding_interval_source": interval.source,
        }

    def rows(self, symbols: list[str], min_oi: float = MIN_OI_USD,
             min_vol: float = MIN_VOL_USD) -> dict[str, Any]:
        """The /api/monitor payload; `min_oi` / `min_vol` (USD) set what counts as liquid."""
        wanted = [s.strip().upper() for s in symbols if s.strip()]
        precise = self.precise_rows()
        intervals = IntervalResolver(self.intervals, self.binance_intervals())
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
                entry["liquid"], entry["liquidity_reason"] = liquidity(entry, min_oi, min_vol)
                per_symbol[base].append(entry)
        rows = []
        for symbol in wanted:
            venues = sorted(per_symbol[symbol], key=lambda v: -(v["open_interest_usd"] or 0))
            everything = spread(venues)
            rows.append({"symbol": symbol, "coin_id": coin_ids[symbol], "venues": venues,
                         **spread([v for v in venues if v["liquid"]], "liquid venues"),
                         "max_funding_spread_apr_all": everything["max_funding_spread_apr"],
                         "note_all": everything["note"]})
        rows.sort(key=lambda r: (r["max_funding_spread_apr"] is None,
                                 -(r["max_funding_spread_apr"] or 0)))
        payload: dict[str, Any] = {
            "as_of": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source": "coingecko", "liquidity": {"min_oi_usd": min_oi, "min_vol_usd": min_vol},
            "rows": rows,
            # Symbols no venue lists a perpetual for (typo or not a perp): not an empty market.
            "unknown_symbols": [s for s in wanted if not per_symbol[s]],
        }
        if errors:
            payload["errors"] = errors
        return payload


def spread(venues: list[dict[str, Any]], kind: str = "venues") -> dict[str, Any]:
    """Largest funding APR gap: short the highest-funding venue, long the lowest.

    None (with a note) when fewer than two of the given venues have a funding rate.
    """
    priced = [v for v in venues if v["funding_apr"] is not None]
    if len(priced) < 2:
        return {"max_funding_spread_apr": None, "note": f"need two {kind} with funding"}
    high = max(priced, key=lambda v: v["funding_apr"])
    low = min(priced, key=lambda v: v["funding_apr"])
    return {
        "max_funding_spread_apr": high["funding_apr"] - low["funding_apr"],
        "note": f"short {high['venue']} / long {low['venue']} spread",
    }
