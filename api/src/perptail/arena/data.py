"""Market data for the Arena: one object per cycle / backtest, so every agent shares the same
CoinGecko reads (candles, monitor rows, token security are fetched once and cached here).

Every failure is turned into an `UpstreamError`-safe result (empty list / `unavailable`
report) plus a note in `errors`, so one bad symbol never stops a cycle.
"""

from __future__ import annotations

import math
from typing import Any

from perptail.binance import Binance
from perptail.candles import CandleService, CandleSet
from perptail.confluence.indicator import atr, dmi, ema, rsi
from perptail.http import UpstreamError
from perptail.models import Candle, to_iso
from perptail.monitor import Monitor
from perptail.risk import VENUE_RULES, FundingQuote, funding_from_row
from perptail.token_security import MIN_GT_SCORE, TokenSecurity, unavailable

VENUE = "pacifica"


class ArenaData:
    """Cached reads for one run."""

    def __init__(self, candles: CandleService, binance: Binance, monitor: Monitor,
                 token_security: TokenSecurity) -> None:
        self.candles = candles
        self.binance = binance
        self.monitor = monitor
        self.token_security = token_security
        self.errors: list[str] = []
        self._tokens: dict[str, dict[str, Any]] = {}
        self._intervals: dict[str, int] | None = None
        self.candle_detail: dict[str, str] = {}  # symbol -> source detail of its 15m candles

    def note(self, message: str) -> None:
        """Remember a problem (shown in the run's error log), never raise."""
        self.errors.append(message)

    # --- candles ------------------------------------------------------------------------
    def candles_15m(self, symbol: str, start_ms: int, end_ms: int) -> CandleSet | None:
        try:
            data = self.candles.get(symbol, "15m", start_ms, end_ms)
        except (UpstreamError, ValueError) as error:
            self.note(f"{symbol} 15m candles: {error}")
            return None
        self.candle_detail[symbol] = data.detail
        return data

    def minutes(self, symbol: str, start_ms: int, end_ms: int) -> list[Candle]:
        """Closed 1-minute candles opening in [start, end), day by day (cached forever once
        closed). Empty list when the provider fails."""
        out: list[Candle] = []
        step = 86_400_000
        t = start_ms
        try:
            while t < end_ms:
                out += self.candles.get(symbol, "1m", t, min(t + step, end_ms)).candles
                t += step
        except (UpstreamError, ValueError) as error:
            self.note(f"{symbol} 1m candles: {error}")
            return []
        return out

    # --- funding ------------------------------------------------------------------------
    def interval_hours(self, symbol: str) -> int:
        """Binance funding interval of a symbol (8h unless Binance lists another)."""
        if self._intervals is None:
            try:
                self._intervals = self.binance.funding_intervals()
            except UpstreamError:
                self._intervals = {}
        return self._intervals.get(Binance.symbol(symbol), 8)

    def funding_history(self, symbol: str, start_ms: int,
                        end_ms: int) -> list[tuple[int, float]]:
        """(settlement ms, decimal rate per period) from Binance; [] when unavailable."""
        try:
            return self.binance.funding_history(symbol, start_ms, end_ms)
        except UpstreamError as error:
            self.note(f"{symbol} funding history: {error}")
            return []

    def funding_8h(self, symbol: str, history: list[tuple[int, float]]) -> list[
            tuple[int, float]]:
        """The same history as a rate per 8h, for the strategy thresholds."""
        factor = 8 / self.interval_hours(symbol)
        return [(t, rate * factor) for t, rate in history]

    # --- token security -----------------------------------------------------------------
    def token(self, symbol: str) -> dict[str, Any]:
        if symbol not in self._tokens:
            try:
                self._tokens[symbol] = self.token_security.report(symbol=symbol)
            except (UpstreamError, ValueError) as error:
                self.note(f"{symbol} token security: {error}")
                self._tokens[symbol] = unavailable(symbol, str(error))
        return self._tokens[symbol]

    def longtail_ok(self, symbol: str) -> bool:
        """A Solana token that passes token security (no hard block, GT score >= 50)."""
        report = self.token(symbol)
        score = report.get("gt_score")
        return bool(report.get("applicable") and not report.get("blocked")
                    and isinstance(score, int | float) and score >= MIN_GT_SCORE)

    # --- monitor ------------------------------------------------------------------------
    def monitor_rows(self, symbols: list[str]) -> dict[str, dict[str, Any]]:
        try:
            payload = self.monitor.rows(symbols)
        except UpstreamError as error:
            self.note(f"monitor: {error}")
            return {}
        for message in payload.get("errors", []):
            self.note(f"monitor: {message}")
        return {row["symbol"]: row for row in payload["rows"]}


def quote_for(row: dict[str, Any] | None) -> FundingQuote:
    """Hourly funding + live price for the Pacifica rules from a monitor row."""
    if row is None:
        return FundingQuote(None, "unavailable")
    return funding_from_row(row, VENUE_RULES[VENUE])


def historical_quote(history: list[tuple[int, float]], interval_h: int, at_ms: int,
                     price: float) -> FundingQuote:
    """Backtest quote: the last Binance settlement at or before `at_ms` (per hour) and the
    signal bar's close as the market price."""
    rate = None
    for t, value in history:
        if t > at_ms:
            break
        rate = value
    source = "binance:last-settlement" if rate is not None else "unavailable"
    hourly = rate / interval_h if rate is not None else None
    return FundingQuote(hourly, source, price, "backtest:signal-bar-close")


def indicators(candles: list[Candle]) -> dict[str, float | None]:
    """RSI(14), ADX(14), EMA20, EMA50, ATR(14) and the close of the last 15m candle."""
    high, low, close = ([getattr(c, k) for c in candles] for k in ("high", "low", "close"))
    _, _, adx = dmi(high, low, close, 14, 14)

    def last(series: list[float]) -> float | None:
        return None if not series or math.isnan(series[-1]) else round(series[-1], 6)

    return {"last_close": close[-1] if close else None, "rsi_14": last(rsi(close, 14)),
            "adx_14": last(adx), "ema_20": last(ema(close, 20)), "ema_50": last(ema(close, 50)),
            "atr_14": last(atr(high, low, close, 14))}


def _venue_view(row: dict[str, Any] | None) -> dict[str, Any] | None:
    """The venue entry whose numbers describe the market: Pacifica when liquid, else the
    liquid venue with the most open interest."""
    if not row or not row["venues"]:
        return None
    liquid = [v for v in row["venues"] if v.get("liquid")]
    own = next((v for v in liquid if v["exchange_id"] == "pacifica"), None)
    return own or max(liquid or row["venues"], key=lambda v: v["open_interest_usd"] or 0)


def build_snapshot(symbol: str, row: dict[str, Any] | None, candles: list[Candle],
                   detail: str, token: dict[str, Any], as_of_ms: int) -> tuple[
                       dict[str, Any], list[dict[str, Any]]]:
    """(snapshot for the AI gate, `coingecko_sources` list) for one symbol.

    The snapshot holds only numbers that were read from the providers in this cycle; the
    sources list repeats them with the endpoint and fetch time so a screen can cite them.
    """
    fetched = to_iso(as_of_ms)
    quote = quote_for(row)
    venue = _venue_view(row)
    ind = indicators(candles)
    snapshot: dict[str, Any] = {
        "as_of": fetched, "symbol": symbol, "price": quote.market_price,
        "funding_rate_8h": quote.hourly_rate * 8 if quote.hourly_rate is not None else None,
        "funding_apr": quote.hourly_rate * 24 * 365 if quote.hourly_rate is not None else None,
        "funding_source": quote.source,
        "open_interest_usd": venue["open_interest_usd"] if venue else None,
        "volume_24h_usd": venue["volume_24h_usd"] if venue else None,
        "venue": venue["venue"] if venue else None,
        **{f"{k}_15m" if k != "last_close" else k: v for k, v in ind.items()},
        "token_security": {
            k: token.get(k) for k in ("applicable", "blocked", "gt_score", "gt_verified",
                                       "is_honeypot", "mint_authority", "freeze_authority",
                                       "verdict")},
    }
    sources: list[dict[str, Any]] = []
    if venue:
        sources.append({"source": "coingecko", "endpoint": "/derivatives/exchanges/"
                        f"{venue['exchange_id']}", "fetched_at_utc": fetched, "metrics": {
                            "venue": venue["venue"], "price": venue["price"],
                            "funding_rate": venue["funding_rate"],
                            "funding_apr": venue["funding_apr"],
                            "funding_interval_h": venue["funding_interval_h"],
                            "open_interest_usd": venue["open_interest_usd"],
                            "volume_24h_usd": venue["volume_24h_usd"],
                            "market_price_source": quote.market_price_source}})
    sources.append({"source": _candle_source(detail), "endpoint": detail,
                    "fetched_at_utc": fetched, "metrics": ind})
    if token.get("applicable"):
        sources.append({"source": "geckoterminal",
                        "endpoint": f"/onchain/networks/solana/tokens/{token.get('address')}/info",
                        "fetched_at_utc": fetched, "metrics": snapshot["token_security"]})
    return snapshot, sources


def _candle_source(detail: str) -> str:
    if detail.startswith("coingecko-onchain"):
        return "geckoterminal"
    return "binance" if detail.startswith("binance") else "coingecko"
