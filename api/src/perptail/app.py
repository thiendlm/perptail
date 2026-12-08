"""FastAPI app: the PerpTail HTTP API (see docs/SPEC.md for the contract)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from perptail import __version__
from perptail.analyze import Analyzer
from perptail.audit import Auditor, AuditRequest
from perptail.binance import Binance
from perptail.candles import CandleService
from perptail.coingecko import ATTRIBUTION, CoinGecko
from perptail.config import REPO_ROOT
from perptail.funding_intervals import VenueIntervals
from perptail.http import UpstreamError
from perptail.monitor import MIN_OI_USD, MIN_VOL_USD, Monitor
from perptail.risk import VENUE_RULES, RiskRequest, assess, hourly_funding

CASE_STUDIES = REPO_ROOT / "docs" / "data" / "case-studies.json"


@dataclass
class Services:
    """Everything the endpoints need; tests pass fakes built on fixtures."""

    coingecko: CoinGecko
    binance: Binance
    intervals: VenueIntervals | None = None

    def __post_init__(self) -> None:
        self.candles = CandleService(self.coingecko, self.binance)
        self.monitor = Monitor(self.coingecko, self.binance, intervals=self.intervals)
        self.auditor = Auditor(self.candles, self.binance)
        self.analyzer = Analyzer(self.candles, self.binance)


def create_app(services: Services | None = None) -> FastAPI:
    """Build the app. Services are created lazily so importing never needs a key."""
    app = FastAPI(title="PerpTail API", version=__version__)
    app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000",
                                                      "http://127.0.0.1:3000"],
                       allow_methods=["GET", "POST"], allow_headers=["*"])
    state: dict[str, Services] = {}

    def svc() -> Services:
        if "s" not in state:
            state["s"] = services or Services(CoinGecko(), Binance(), VenueIntervals())
        return state["s"]

    @app.exception_handler(UpstreamError)
    def upstream(_: Request, error: UpstreamError) -> JSONResponse:
        return JSONResponse(status_code=502, content={"detail": str(error)})

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        try:
            svc().coingecko.ping()
            status = "ok"
        except UpstreamError:
            status = "error"
        return {"ok": True, "coingecko": status, "version": __version__}

    @app.get("/api/monitor")
    def monitor(symbols: str = "BTC,ETH,SOL", min_oi: float = MIN_OI_USD,
                min_vol: float = MIN_VOL_USD) -> dict[str, Any]:
        wanted = [s for s in symbols.split(",") if s.strip()]
        if not wanted or len(wanted) > 20:
            raise HTTPException(422, "give 1 to 20 comma-separated symbols")
        if min_oi < 0 or min_vol < 0:
            raise HTTPException(422, "min_oi and min_vol must be >= 0 (USD)")
        rows = svc().monitor.rows(wanted, min_oi=min_oi, min_vol=min_vol)
        return {**rows, "attribution": ATTRIBUTION}

    @app.post("/api/audit")
    def audit(body: AuditRequest) -> dict[str, Any]:
        if not body.signals and not body.text:
            raise HTTPException(422, "send 'signals' or 'text'")
        try:
            result = svc().auditor.audit(body)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        return {**result, "attribution": ATTRIBUTION}

    @app.get("/api/analyze")
    def analyze(symbol: str = "SOL", tf: str = "15m",
                lookback_days: int = Query(30, ge=1, le=90)) -> dict[str, Any]:
        try:
            result = svc().analyzer.analyze(symbol, tf, lookback_days)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        return {**result, "attribution": ATTRIBUTION}

    @app.post("/api/risk")
    def risk(body: RiskRequest) -> dict[str, Any]:
        funding = hourly_funding(svc().monitor, body.symbol, VENUE_RULES[body.venue])
        return {**assess(body, funding), "attribution": ATTRIBUTION}

    @app.get("/api/case-studies")
    def case_studies() -> Any:
        return json.loads(CASE_STUDIES.read_text(encoding="utf-8"))

    return app


app = create_app()


def main() -> None:
    """Entry point for `uv run perptail-api`."""
    uvicorn.run("perptail.app:app", host="127.0.0.1", port=8000)
