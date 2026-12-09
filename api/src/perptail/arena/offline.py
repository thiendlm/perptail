"""Offline market data for `perptail-arena-daemon --dry-run --fixtures <dir>`.

The folder holds recorded candles, nothing is fetched:
- `<SYMBOL>_1m.json`: list of `[open_time_ms, open, high, low, close, volume]` 1-minute candles;
- `funding.json` (optional): `{"BTC": [[time_ms, rate_per_8h], ...]}`, default 0.0001 per 8h.
The clock is the end of the newest candle. No token is a Solana long-tail token here.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from perptail.arena.data import ArenaData
from perptail.candles import CandleSet
from perptail.http import UpstreamError
from perptail.models import INTERVAL_MS, MINUTE_MS, Candle, boundary, make_candle, resample

DEFAULT_FUNDING_8H = 0.0001


class FixtureMarket:
    """Candle service answering from the fixture files (same `get` as `CandleService`)."""

    def __init__(self, folder: Path) -> None:
        self.minutes: dict[str, list[Candle]] = {}
        for path in sorted(folder.glob("*_1m.json")):
            rows = json.loads(path.read_text())
            self.minutes[path.name[:-len("_1m.json")].upper()] = [
                make_candle(int(r[0]), "1m", *(float(x) for x in r[1:6])) for r in rows]
        if not self.minutes:
            raise ValueError(f"no <SYMBOL>_1m.json files in {folder}")
        funding = folder / "funding.json"
        self.funding: dict[str, list[tuple[int, float]]] = {
            k.upper(): [(int(t), float(v)) for t, v in rows]
            for k, rows in (json.loads(funding.read_text()) if funding.exists() else {}).items()}
        self.now_ms = max(c[-1].open_time_ms for c in self.minutes.values()) + MINUTE_MS

    def get(self, symbol: str, interval: str, start_ms: int, end_ms: int,
            prefer: str = "auto") -> CandleSet:
        if symbol not in self.minutes:
            raise UpstreamError(f"no fixture candles for {symbol}", 400, "fixtures")
        merged = self.minutes[symbol] if interval == "1m" else resample(
            self.minutes[symbol], interval)
        size = INTERVAL_MS[interval]
        end = min(end_ms, boundary(self.now_ms, interval))
        rows = [c for c in merged if start_ms <= c.open_time_ms < end
                and c.open_time_ms + size <= self.now_ms]
        return CandleSet(rows, "fixtures", f"fixtures:{symbol}")


class _FixtureBinance:
    def __init__(self, market: FixtureMarket) -> None:
        self.market = market

    def funding_history(self, symbol: str, start_ms: int, end_ms: int) -> list[tuple[int, float]]:
        rows = self.market.funding.get(symbol)
        if rows is None:
            step = 8 * 60 * MINUTE_MS
            return [(t, DEFAULT_FUNDING_8H) for t in range(
                start_ms // step * step, end_ms, step) if t >= start_ms]
        return [r for r in rows if start_ms <= r[0] < end_ms]

    def funding_intervals(self) -> dict[str, int]:
        return {}


class _FixtureMonitor:
    """One liquid Pacifica-like row per symbol: last close and last funding."""

    def __init__(self, market: FixtureMarket, binance: _FixtureBinance) -> None:
        self.market = market
        self.binance = binance

    def rows(self, symbols: list[str], **_: Any) -> dict[str, Any]:
        out = []
        for symbol in symbols:
            if symbol not in self.market.minutes:
                continue
            price = self.market.minutes[symbol][-1].close
            history = self.binance.funding_history(
                symbol, self.market.now_ms - 2 * 86_400_000, self.market.now_ms)
            rate = history[-1][1] if history else DEFAULT_FUNDING_8H
            venue = {"venue": "Pacifica", "exchange_id": "pacifica", "price": price,
                     "funding_rate": rate / 8, "funding_interval_h": 1,
                     "funding_apr": rate / 8 * 24 * 365, "open_interest_usd": 5e6,
                     "volume_24h_usd": 5e7, "liquid": True}
            out.append({"symbol": symbol, "coin_id": symbol.lower(), "venues": [venue]})
        return {"rows": out}


class _NoTokens:
    def report(self, symbol: str | None = None, address: str | None = None) -> dict[str, Any]:
        return {"symbol": symbol, "applicable": False, "blocked": False,
                "verdict": ["fixtures: no token data"],
                "checks": [{"id": "token_security", "ok": True, "hard": False,
                            "message": "Not applicable"}]}


def fixture_data(folder: str | Path) -> tuple[ArenaData, int]:
    """(`ArenaData` reading only the fixture folder, the fixture clock in ms)."""
    market = FixtureMarket(Path(folder))
    binance = _FixtureBinance(market)
    data = ArenaData(market, binance, _FixtureMonitor(market, binance),  # type: ignore[arg-type]
                     _NoTokens())  # type: ignore[arg-type]
    return data, market.now_ms
