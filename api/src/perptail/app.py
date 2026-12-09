"""FastAPI app: the PerpTail HTTP API (see docs/SPEC.md for the contract)."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from perptail import __version__
from perptail.analyze import Analyzer
from perptail.arena.service import STATUSES, ArenaService, NotTradable, UnknownAgent
from perptail.arena.store import Store
from perptail.attribution import sources_from_detail, with_attributions
from perptail.audit import Auditor, AuditRequest
from perptail.binance import Binance
from perptail.candles import CandleService
from perptail.coingecko import CoinGecko
from perptail.config import REPO_ROOT, setting
from perptail.funding_intervals import VenueIntervals
from perptail.http import UpstreamError
from perptail.importer.ai import Gate, gate_from_env
from perptail.importer.service import MAX_UPLOAD_BYTES, run_import
from perptail.importer.telegram import ImportFormatError
from perptail.monitor import MIN_OI_USD, MIN_VOL_USD, Monitor
from perptail.ratelimit import TokenBucketLimiter, client_ip, limiter_from_env
from perptail.risk import VENUE_RULES, RiskRequest, assess, hourly_funding
from perptail.token_security import TokenSecurity, unavailable

CASE_STUDIES = REPO_ROOT / "docs" / "data" / "case-studies.json"
DEFAULT_CORS_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"]


def cors_origins_from_env() -> list[str]:
    """Read comma-separated CORS origins from CORS_ORIGINS (default localhost:3000)."""
    raw = setting("CORS_ORIGINS", "").strip()
    if not raw:
        return list(DEFAULT_CORS_ORIGINS)
    origins = [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]
    return origins or list(DEFAULT_CORS_ORIGINS)


@dataclass
class Services:
    """Everything the endpoints need; tests pass fakes built on fixtures."""

    coingecko: CoinGecko
    binance: Binance
    intervals: VenueIntervals | None = None
    arena_db: str | Path | None = None  # Arena SQLite file (default ARENA_DB / api/data)

    def __post_init__(self) -> None:
        self.candles = CandleService(self.coingecko, self.binance)
        self.monitor = Monitor(self.coingecko, self.binance, intervals=self.intervals)
        self.auditor = Auditor(self.candles, self.binance)
        self.analyzer = Analyzer(self.candles, self.binance)
        self.token_security = TokenSecurity(self.coingecko)
        self.arena = ArenaService(Store(self.arena_db))


def create_app(
    services: Services | None = None,
    *,
    limiter: TokenBucketLimiter | None = None,
    ai_gate: Gate | None = None,
) -> FastAPI:
    """Build the app. Services are created lazily so importing never needs a key."""
    app = FastAPI(title="PerpTail API", version=__version__)
    rate_limiter = limiter if limiter is not None else limiter_from_env()

    @app.middleware("http")
    async def rate_limit_middleware(request: Request, call_next: Any) -> Any:
        if request.method != "OPTIONS" and rate_limiter.enabled:
            allowed, retry_after = rate_limiter.allow(client_ip(request))
            if not allowed:
                wait = max(1, math.ceil(retry_after))
                return JSONResponse(
                    status_code=429,
                    content={"detail": "Rate limit exceeded. Try again shortly."},
                    headers={"Retry-After": str(wait)},
                )
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins_from_env(),
        allow_methods=["GET", "POST"],
        allow_headers=["*"],
    )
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
        sources = {"coingecko"}
        if any(v["funding_interval_source"] == "venue-api"
               for row in rows["rows"] for v in row["venues"]):
            sources.add("venue-api")
        return with_attributions(rows, sources)

    @app.post("/api/audit/import")
    def audit_import(
        request: Request,
        file: Annotated[UploadFile | None, File()] = None,
        text: Annotated[str | None, Form()] = None,
        timezone: Annotated[str | None, Form()] = None,
        chat_id: Annotated[str | None, Form()] = None,
        sender_id: Annotated[str | None, Form()] = None,
        use_ai: Annotated[bool, Form()] = True,
    ) -> dict[str, Any]:
        """Normalize a Telegram export or pasted text into rows to confirm (nothing stored)."""
        length = request.headers.get("content-length")
        if length and length.isdigit() and int(length) > MAX_UPLOAD_BYTES + 100_000:
            raise HTTPException(413, f"file too large (max {MAX_UPLOAD_BYTES // 1_000_000} MB)")
        data = file.file.read(MAX_UPLOAD_BYTES + 1) if file is not None else None
        if data is not None and len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, f"file too large (max {MAX_UPLOAD_BYTES // 1_000_000} MB)")
        try:
            return run_import(data, text, timezone, chat_id, sender_id,
                              ai_gate if use_ai else None)
        except ImportFormatError as error:
            raise HTTPException(422, str(error)) from None

    @app.post("/api/audit")
    def audit(body: AuditRequest) -> dict[str, Any]:
        if not body.signals and not body.text:
            raise HTTPException(422, "send 'signals' or 'text'")
        try:
            result = svc().auditor.audit(body)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        sources: set[str] = set()
        for trade in result["trades"]:
            sources |= sources_from_detail(trade.get("candle_detail") or "")
            if trade.get("funding_source") == "binance":
                sources.add("binance")
        return with_attributions(result, sources)

    @app.get("/api/analyze")
    def analyze(symbol: str = "SOL", tf: str = "15m",
                lookback_days: int = Query(30, ge=1, le=90)) -> dict[str, Any]:
        try:
            result = svc().analyzer.analyze(symbol, tf, lookback_days)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        except UpstreamError as error:
            if error.provider == "binance" and error.status == 400:
                # Binance answers 400 for a symbol it does not list: not an outage.
                return JSONResponse(status_code=404, content={"error": "unknown symbol"})
            raise
        sources = sources_from_detail(result["source_detail"])
        sources |= sources_from_detail(result["history_candles"])
        if result["signals"]:
            sources.add("binance")  # track-record funding: Binance settlement history
        return with_attributions(result, sources)

    @app.post("/api/risk")
    def risk(body: RiskRequest) -> dict[str, Any]:
        funding = hourly_funding(svc().monitor, body.symbol, VENUE_RULES[body.venue])
        try:
            token = svc().token_security.report(symbol=body.symbol)
        except UpstreamError as error:
            token = unavailable(body.symbol, str(error))
        sources = {"coingecko"}
        if token.get("applicable"):
            sources.add("geckoterminal")
        return with_attributions(assess(body, funding, token), sources)

    @app.get("/api/token-security")
    def token_security(symbol: str | None = None, address: str | None = None) -> dict[str, Any]:
        if bool(symbol) == bool(address):
            raise HTTPException(422, "give exactly one of 'symbol' or 'address'")
        try:
            report = svc().token_security.report(symbol=symbol, address=address)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        sources = {"coingecko"} if symbol else set()
        if report["applicable"]:
            sources.add("geckoterminal")
        return with_attributions(report, sources)

    # --- Agent Arena (data written by perptail-arena-daemon / perptail-arena-backtest) ------
    def arena() -> ArenaService:
        return svc().arena

    @app.get("/api/arena/overview")
    def arena_overview(mode: Literal["forward", "backtest"] = "forward") -> dict[str, Any]:
        return with_attributions(arena().overview(mode), arena().sources(mode))

    @app.get("/api/arena/equity-curves")
    def arena_equity(mode: Literal["forward", "backtest"] = "forward") -> dict[str, Any]:
        return with_attributions(arena().equity_curves(mode), arena().sources(mode))

    @app.get("/api/arena/feed")
    def arena_feed(mode: Literal["forward", "backtest"] = "forward", agent: str | None = None,
                   status: str | None = None, limit: int = Query(50, ge=1, le=500)
                   ) -> dict[str, Any]:
        if status is not None and status not in STATUSES:
            raise HTTPException(422, f"status must be one of {', '.join(STATUSES)}")
        try:
            payload = arena().feed(mode, agent or None, status or None, limit)
        except UnknownAgent:
            raise HTTPException(404, "unknown agent") from None
        return with_attributions(payload, arena().sources(mode))

    @app.get("/api/arena/agents/{slug}")
    def arena_agent(slug: str, mode: Literal["forward", "backtest"] = "forward"
                    ) -> dict[str, Any]:
        try:
            payload = arena().agent_detail(slug, mode)
        except UnknownAgent:
            raise HTTPException(404, "unknown agent") from None
        return with_attributions(payload, arena().sources("forward") | arena().sources("backtest"))

    @app.get("/api/arena/signals/{signal_id}/trade-payload")
    def arena_trade_payload(signal_id: int) -> dict[str, Any]:
        try:
            payload = arena().trade_payload(signal_id)
        except KeyError:
            raise HTTPException(404, "unknown signal") from None
        except NotTradable as error:
            raise HTTPException(409, str(error)) from None
        return with_attributions(payload, arena().sources("forward"))

    @app.get("/api/case-studies")
    def case_studies() -> Any:
        return json.loads(CASE_STUDIES.read_text(encoding="utf-8"))

    return app


app = create_app(ai_gate=gate_from_env())


def main() -> None:
    """Entry point for `uv run perptail-api`."""
    uvicorn.run("perptail.app:app", host="127.0.0.1", port=8000)
