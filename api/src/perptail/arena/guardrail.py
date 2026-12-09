"""Layer 3: the hard risk guardrail (`perptail.risk.assess`) for an Arena candidate.

Venue is Pacifica (the venue the Trade page executes on). Sizing: 1 % of the $10,000 account
per trade (1R = $100), leverage 5x (capped by the market's Pacifica maximum).
"""

from __future__ import annotations

from typing import Any

from perptail.arena.strategies import INITIAL_CAPITAL, RISK_PCT, AgentSpec, Candidate
from perptail.risk import VENUE_RULES, FundingQuote, RiskRequest, assess

VENUE = "pacifica"
LEVERAGE = 5.0


def request_for(cand: Candidate, spec: AgentSpec, *, risk_pct: float = RISK_PCT,
                account_usd: float = INITIAL_CAPITAL) -> RiskRequest:
    """The /api/risk request that checks this candidate."""
    leverage = min(LEVERAGE, VENUE_RULES[VENUE].leverage_cap(cand.symbol))
    return RiskRequest(symbol=cand.symbol, side=cand.side, entry=cand.entry, stop=cand.stop,
                       targets=list(cand.targets), account_usd=account_usd, risk_pct=risk_pct,
                       leverage=leverage, venue=VENUE, hold_hours=spec.hold_hours)


def check(cand: Candidate, spec: AgentSpec, quote: FundingQuote, token: dict[str, Any],
          *, risk_pct: float = RISK_PCT) -> tuple[RiskRequest, dict[str, Any]]:
    """(request, `assess` result) for a candidate with the given funding / price quote."""
    request = request_for(cand, spec, risk_pct=risk_pct)
    return request, assess(request, quote, token)


def failed_checks(risk: dict[str, Any]) -> list[dict[str, Any]]:
    """The checks that failed (hard ones are what blocks), as stored in the signal row."""
    return [{"check_id": c["id"], "message": c["message"], "hard": c["hard"]}
            for c in risk["checks"] if not c["ok"] and not c.get("info")]
