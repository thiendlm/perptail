"""Position sizing and guardrails for one perp trade.

Formulas (isolated margin, linear USD-quoted perp):
- risk_usd   = account_usd * risk_pct            (risk_pct is a decimal, 0.01 = 1 %)
- size_base  = risk_usd / |entry - stop|          size_usd = size_base * entry
- margin_usd = size_usd / leverage
- liquidation when equity = maintenance margin:
    long:  liq = entry * (1 - 1/leverage) / (1 - mmr)
    short: liq = entry * (1 + 1/leverage) / (1 + mmr)
- funding_drag_r = side * hourly_rate * hold_hours * size_usd / risk_usd (cost > 0)
- fee_r = taker * (entry + stop) * size_base / risk_usd   (market in, stop out)
- r_multiple_targets = side * (target - entry) / |entry - stop|

- liquidation with fees (entry fee paid from margin, closing fee due at liquidation):
    long:  liq_fees = entry * (1 - 1/leverage + taker) / (1 - mmr - taker)
    short: liq_fees = entry * (1 + 1/leverage - taker) / (1 + mmr + taker)

Hard checks (any failure sets `blocked`): stop beyond liquidation, funding drag over the hold
> 25 % of 1R, leverage above the venue max, risk_pct > 2 %, a stale setup
(`entry_near_market`: |entry - live price| > max(1 % of price, 0.5 x |entry - stop|), or no
live price), and the Solana token-security
hard checks (honeypot; freeze authority on a non-verified token, see `perptail.token_security`).
Soft check `stop_liq_buffer` (warning only): the stop is closer to liquidation than 10 % of
the entry-to-liquidation distance, or fees move liquidation in front of the stop.
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from perptail.http import UpstreamError
from perptail.monitor import Monitor

MAX_RISK_PCT = 0.02
MAX_FUNDING_DRAG_R = 0.25
MAX_FEE_R = 0.10
MIN_LIQ_BUFFER = 0.10  # stop must keep 10 % of the entry-to-liquidation distance
# A setup is stale when the entry is further from the live price than this (see entry_tolerance).
ENTRY_TOL_PCT = 0.01
ENTRY_TOL_STOP_SHARE = 0.5


@dataclass(frozen=True)
class VenueRules:
    """Leverage cap and maintenance margin ratio (MMR) per symbol, with defaults."""

    name: str
    max_leverage: dict[str, float]
    default_max_leverage: float
    mmr: dict[str, float]
    default_mmr: float
    coingecko_id: str | None  # None: no CoinGecko funding for this venue
    taker: float

    def leverage_cap(self, symbol: str) -> float:
        return self.max_leverage.get(symbol, self.default_max_leverage)

    def maintenance(self, symbol: str) -> float:
        return self.mmr.get(symbol, self.default_mmr)


# Drift: not read from chain. Majors 20x / others 10x without high-leverage mode, and a
# conservative maintenance ratio (3 % majors, 5 % others), higher than Drift's own
# maintenance ratios, so our liquidation price is never further away than the real one.
# Hyperliquid: max leverage from its public meta (BTC 40x, ETH 25x, SOL 20x); maintenance
# = half the initial margin at max leverage, i.e. 1 / (2 * max_leverage), per its docs.
# Pacifica: max leverage per market from its public market info (GET /api/v1/info, mainnet
# perps, snapshot 2026-12-08; every market not listed is 10x). Maintenance margin =
# 1 / (2 * max_leverage) and tier-1 taker fee 0.04 %, both from Pacifica's docs
# (Liquidations, Trading Fees).
PACIFICA_MAX_LEVERAGE: dict[str, float] = {
    "BTC": 50, "ETH": 50, "EURUSD": 50, "USDJPY": 50,
    "SOL": 20, "BNB": 20, "DOGE": 20, "HYPE": 20, "XRP": 20, "QQQ": 20, "SP500": 20,
    "ICP": 5, "KAITO": 5, "PENGU": 5, "STRK": 5, "VIRTUAL": 5, "WIF": 5, "WLD": 5,
    "WLFI": 5, "ZK": 5, "ZRO": 5,
    "2Z": 3, "BP": 3, "CHIP": 3, "MEGA": 3, "MON": 3, "PIPPIN": 3, "PONS": 3,
    "USELESS": 3, "XTEN": 3,
}
PACIFICA_DEFAULT_MAX_LEVERAGE = 10


def _half_initial_margin(max_leverage: dict[str, float]) -> dict[str, float]:
    """Maintenance margin ratio = half the initial margin at max leverage."""
    return {symbol: 1 / (2 * lev) for symbol, lev in max_leverage.items()}


VENUE_RULES = {
    "drift": VenueRules("Drift", {"BTC": 20, "ETH": 20, "SOL": 20}, 10,
                        {"BTC": 0.03, "ETH": 0.03, "SOL": 0.03}, 0.05, None, 0.0005),
    "hyperliquid": VenueRules("Hyperliquid", {"BTC": 40, "ETH": 25, "SOL": 20}, 10,
                              {"BTC": 1 / 80, "ETH": 1 / 50, "SOL": 1 / 40}, 0.05,
                              "hyperliquid", 0.00045),
    "pacifica": VenueRules("Pacifica", PACIFICA_MAX_LEVERAGE, PACIFICA_DEFAULT_MAX_LEVERAGE,
                           _half_initial_margin(PACIFICA_MAX_LEVERAGE),
                           1 / (2 * PACIFICA_DEFAULT_MAX_LEVERAGE), "pacifica", 0.0004),
}


class RiskRequest(BaseModel):
    symbol: str
    side: Literal["long", "short"]
    entry: float = Field(gt=0)
    stop: float = Field(gt=0)
    targets: list[float] = Field(default_factory=list)
    account_usd: float = Field(gt=0)
    risk_pct: float = Field(gt=0)
    leverage: float = Field(gt=0)
    venue: str = "drift"
    hold_hours: float = Field(default=72, ge=0)
    taker: float | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _levels(self) -> RiskRequest:
        self.symbol = self.symbol.strip().upper()
        self.venue = self.venue.strip().lower()
        sign = 1 if self.side == "long" else -1
        if sign * (self.entry - self.stop) <= 0:
            raise ValueError("stop must be below entry for a long and above for a short")
        if self.venue not in VENUE_RULES:
            raise ValueError(f"venue must be one of {sorted(VENUE_RULES)}")
        return self


def liquidation_price(side: str, entry: float, leverage: float, mmr: float) -> float:
    """Isolated-margin liquidation price (fees ignored)."""
    if side == "long":
        return max(0.0, entry * (1 - 1 / leverage) / (1 - mmr))
    return entry * (1 + 1 / leverage) / (1 + mmr)


def liquidation_price_with_fees(side: str, entry: float, leverage: float, mmr: float,
                                taker: float) -> float:
    """Liquidation price when the entry fee and the closing (taker) fee are counted."""
    if side == "long":
        return max(0.0, entry * (1 - 1 / leverage + taker) / (1 - mmr - taker))
    return entry * (1 + 1 / leverage - taker) / (1 + mmr + taker)


def liq_buffer(side: str, entry: float, stop: float, liq: float) -> float:
    """How far the stop sits from liquidation, as a share of the entry-to-liquidation distance.

    1 = stop at entry, 0 = stop on the liquidation price, negative = beyond it.
    """
    sign = 1 if side == "long" else -1
    distance = sign * (entry - liq)
    return sign * (stop - liq) / distance if distance > 0 else 0.0


@dataclass
class FundingQuote:
    """Funding per hour and the live price (CoinGecko) used to check the entry."""

    hourly_rate: float | None
    source: str
    market_price: float | None = None
    market_price_source: str = "unavailable"


def entry_tolerance(market_price: float, entry: float, stop: float) -> float:
    """Largest allowed |entry - live price|: 1 % of the price or half the stop distance."""
    return max(ENTRY_TOL_PCT * market_price, ENTRY_TOL_STOP_SHARE * abs(entry - stop))


def _live_price(row: dict[str, Any], venue: VenueRules) -> tuple[float | None, str]:
    """The venue's own CoinGecko price when liquid, else the median of liquid venues."""
    priced = [v for v in row["venues"] if v.get("price")]
    own = next((v for v in priced if v["exchange_id"] == venue.coingecko_id and v.get("liquid")),
               None)
    if own is not None:
        return float(own["price"]), f"coingecko:{venue.coingecko_id}"
    liquid = [float(v["price"]) for v in priced if v.get("liquid")]
    if liquid:
        return statistics.median(liquid), f"coingecko:median-of-{len(liquid)}-liquid-venues"
    return None, "unavailable"


def hourly_funding(monitor: Monitor, symbol: str, venue: VenueRules) -> FundingQuote:
    """Current funding per hour from CoinGecko: the venue's own rate when its market is liquid,
    else the median of the liquid venues (a thin market's rate is not trusted)."""
    try:
        row = monitor.rows([symbol])["rows"][0]
    except (UpstreamError, IndexError):
        return FundingQuote(None, "unavailable")
    return funding_from_row(row, venue)


def funding_from_row(row: dict[str, Any], venue: VenueRules) -> FundingQuote:
    """Same as `hourly_funding` for a monitor row already in hand (no extra requests)."""
    price, price_source = _live_price(row, venue)
    priced = [v for v in row["venues"] if v["funding_rate"] is not None]
    hourly = {v["exchange_id"]: v["funding_rate"] / v["funding_interval_h"] for v in priced}
    liquid_ids = {v["exchange_id"] for v in priced if v.get("liquid")}
    if venue.coingecko_id and venue.coingecko_id in liquid_ids:
        return FundingQuote(hourly[venue.coingecko_id], f"coingecko:{venue.coingecko_id}",
                            price, price_source)
    # Median of liquid venues only: a thin market's extreme rate must not set the drag.
    liquid = [hourly[v["exchange_id"]] for v in priced if v.get("liquid")]
    if liquid:
        return FundingQuote(statistics.median(liquid),
                            f"coingecko:median-of-{len(liquid)}-liquid-venues",
                            price, price_source)
    return FundingQuote(None, "unavailable", price, price_source)


def assess(request: RiskRequest, funding: FundingQuote,
           token: dict[str, Any] | None = None) -> dict[str, Any]:
    """The /api/risk payload; `token` is a /api/token-security report (its checks are added)."""
    rules = VENUE_RULES[request.venue]
    sign = 1 if request.side == "long" else -1
    distance = abs(request.entry - request.stop)
    risk_usd = request.account_usd * request.risk_pct
    size_base = risk_usd / distance
    size_usd = size_base * request.entry
    margin_usd = size_usd / request.leverage
    mmr = rules.maintenance(request.symbol)
    liq = liquidation_price(request.side, request.entry, request.leverage, mmr)
    beyond = sign * (request.stop - liq) <= 0
    taker = request.taker if request.taker is not None else rules.taker
    fee_r = taker * (request.entry + request.stop) * size_base / risk_usd
    liq_fees = liquidation_price_with_fees(request.side, request.entry, request.leverage, mmr,
                                           taker)
    buffer = liq_buffer(request.side, request.entry, request.stop, liq)
    fees_liq_first = sign * (request.stop - liq_fees) <= 0
    drag = None
    if funding.hourly_rate is not None:
        drag = sign * funding.hourly_rate * request.hold_hours * size_usd / risk_usd
    cap = rules.leverage_cap(request.symbol)
    mark = funding.market_price
    if mark is None:
        entry_ok = False
        entry_msg = "Live price unavailable, cannot check that the entry is current."
    else:
        entry_ok = abs(request.entry - mark) <= entry_tolerance(mark, request.entry, request.stop)
        entry_msg = (f"Entry {request.entry:.6g} vs market {mark:.6g}: setup is current."
                     if entry_ok else
                     f"Setup is stale: entry {request.entry:.6g} vs market {mark:.6g}; "
                     "update entry.")
    checks = [
        _check("entry_near_market", entry_ok, True, entry_msg),
        _check("stop_before_liquidation", not beyond, True,
               f"Liquidation at {liq:.6g}; stop at {request.stop:.6g} "
               + ("triggers first." if not beyond else "is beyond it, so you get liquidated.")),
        _check("funding_drag", drag is not None and drag <= MAX_FUNDING_DRAG_R, True,
               "Funding unavailable, cannot check drag." if drag is None else
               f"Funding over {request.hold_hours:g}h costs {drag:.3f}R (limit "
               f"{MAX_FUNDING_DRAG_R}R)."),
        _check("leverage", request.leverage <= cap, True,
               f"Leverage {request.leverage:g}x, {rules.name} max for {request.symbol} is "
               f"{cap:g}x."),
        _check("risk_pct", request.risk_pct <= MAX_RISK_PCT, True,
               f"Risking {request.risk_pct:.2%} of the account (limit {MAX_RISK_PCT:.0%})."),
        _check("stop_liq_buffer", buffer >= MIN_LIQ_BUFFER and not fees_liq_first, False,
               ("Stop is beyond liquidation" if buffer < 0 else
                f"Stop keeps {buffer:.0%} of the entry-to-liquidation distance")
               + f" (warning under {MIN_LIQ_BUFFER:.0%}); with fees, liquidation is at "
               f"{liq_fees:.6g}"
               + (", before the stop." if fees_liq_first else ".")),
        _check("margin_fits", margin_usd <= request.account_usd, False,
               f"Margin {margin_usd:,.2f} USD vs account {request.account_usd:,.2f} USD."),
        _check("fees", fee_r <= MAX_FEE_R, False,
               f"Entry and stop fees cost {fee_r:.3f}R (warning above {MAX_FEE_R}R)."),
    ]
    if token is not None:
        checks += token["checks"]
    return {
        "symbol": request.symbol, "side": request.side, "venue": request.venue,
        "risk_usd": risk_usd,
        "size_usd": size_usd, "size_base": size_base, "margin_usd": margin_usd,
        "liq_price": liq, "liq_price_with_fees": liq_fees, "liq_buffer": buffer,
        "maintenance_margin_ratio": mmr, "stop_beyond_liq": beyond,
        "funding_rate": funding.hourly_rate, "funding_interval_h": 1,
        "funding_source": funding.source,
        "market_price": mark, "market_price_source": funding.market_price_source,
        "funding_drag_r": drag, "fee_r": fee_r,
        "r_multiple_targets": [sign * (t - request.entry) / distance for t in request.targets],
        "checks": checks,
        "token_security": token,
        "blocked": any(c["hard"] and not c["ok"] for c in checks),
    }


def _check(check_id: str, ok: bool, hard: bool, message: str) -> dict[str, Any]:
    return {"id": check_id, "ok": ok, "hard": hard, "message": message}
