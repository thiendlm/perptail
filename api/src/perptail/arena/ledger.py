"""Turning candidates and simulator results into stored rows, equity and proof payloads."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from perptail.arena.guardrail import failed_checks
from perptail.arena.proof import payload_hash
from perptail.arena.sim import CLOSED, EXPIRED, OPEN, Trade
from perptail.arena.strategies import INITIAL_CAPITAL, RISK_PCT, AgentSpec, Candidate
from perptail.models import DAY_MS, to_iso
from perptail.risk import RiskRequest
from perptail.stats import max_drawdown

LIMIT_EXPIRY_MS = 3 * DAY_MS


def settlement_fields(trade: Trade, cand_time_ms: int, risk_pct: float) -> dict[str, Any]:
    """Row fields for a finished (or still open) trade."""
    meta = {"close_reason": trade.reason, "flags": list(trade.flags), "filled": trade.filled,
            "tp1_hit": trade.tp1_hit}
    if trade.fill_time_ms is not None and trade.entry_avg is not None:
        meta.update(fill_at=to_iso(trade.fill_time_ms), entry_avg=trade.entry_avg)
    if trade.state == CLOSED:
        r = trade.net_r or 0.0
        return {"status": "CLOSED_TP" if r > 0 else "CLOSED_SL", "realized_r": r,
                "realized_pnl_usd": r * INITIAL_CAPITAL * risk_pct, "fees_r": trade.fees_r,
                "funding_r": trade.funding_r, "closed_at": to_iso(trade.exit_time_ms),
                "meta": meta}
    if trade.state == EXPIRED:
        return {"status": "EXPIRED", "closed_at": to_iso(cand_time_ms + LIMIT_EXPIRY_MS),
                "meta": meta}
    if trade.state == OPEN:
        return {"status": "OPEN", "meta": meta}
    return {"status": "EXPIRED", "closed_at": to_iso(cand_time_ms),
            "meta": {**meta, "unsettled": "no or incomplete candle data"}}


def equity_points(trades: Sequence[tuple[str, float]],
                  start_time: str) -> list[dict[str, Any]]:
    """Equity after each closed trade: `trades` = (closed_at, pnl_usd) oldest first.

    cumulative_r = pnl / ($10,000 x 1 %), so a half-size trade moves it by 0.5R.
    """
    unit = INITIAL_CAPITAL * RISK_PCT
    points = [{"t": start_time, "equity_usd": INITIAL_CAPITAL, "cumulative_r": 0.0,
               "drawdown_r": 0.0}]
    total = peak = 0.0
    for when, pnl in trades:
        total += pnl / unit
        peak = max(peak, total)
        points.append({"t": when, "equity_usd": INITIAL_CAPITAL + total * unit,
                       "cumulative_r": total, "drawdown_r": peak - total})
    return points


def drawdown_now(trades: Sequence[tuple[str, float]]) -> float:
    unit = INITIAL_CAPITAL * RISK_PCT
    return max_drawdown([pnl / unit for _, pnl in trades])


def ai_is_fallback(ai: dict[str, Any]) -> bool:
    """True when the rationale is the deterministic text, not a real model answer."""
    if ai.get("decision") in (None, "BYPASSED"):
        return False
    return bool(ai.get("fallback", ai.get("model") is None))


def proof_payload(*, mode: str, spec: AgentSpec, cand: Candidate, request: RiskRequest,
                  risk: dict[str, Any], token: dict[str, Any], status: str,
                  ai: dict[str, Any], sources: list[dict[str, Any]],
                  recorded_at: str) -> dict[str, Any]:
    """The full payload that is hashed. Same shape as the web `kind: "risk"` proof (setup +
    risk + token_security) plus an `arena` block, so ProofVerifyView can read it."""
    return {
        "app": "perptail", "v": 1, "kind": "risk", "recorded_at": recorded_at,
        "setup": {"symbol": request.symbol, "side": request.side, "entry": request.entry,
                  "stop": request.stop, "targets": request.targets,
                  "account_usd": request.account_usd, "risk_pct": request.risk_pct,
                  "leverage": request.leverage, "venue": request.venue,
                  "hold_hours": request.hold_hours},
        "risk": risk, "token_security": token,
        "arena": {"agent": spec.slug, "mode": mode, "status": status,
                  "signal_time": to_iso(cand.signal_time_ms), "kind": cand.kind,
                  "note": cand.note, "entry_edges": list(cand.entry_edges),
                  "tp_split": list(cand.tp_split) if cand.tp_split else None,
                  "ai_decision": ai["decision"], "ai_rationale": ai["rationale"],
                  "ai_model": ai.get("model"),
                  "coingecko_sources": sources},
    }


def signal_fields(*, agent_id: int, mode: str, spec: AgentSpec, cand: Candidate,
                  request: RiskRequest, risk: dict[str, Any], status: str,
                  ai: dict[str, Any], sources: list[dict[str, Any]], token: dict[str, Any],
                  recorded_at: str, extra_meta: dict[str, Any] | None = None) -> dict[str, Any]:
    """All columns of a new signal row (settlement columns are filled later)."""
    blocked = bool(risk["blocked"])
    payload = proof_payload(mode=mode, spec=spec, cand=cand, request=request, risk=risk,
                            token=token, status=status, ai=ai, sources=sources,
                            recorded_at=recorded_at)
    canonical, digest = payload_hash(payload)
    return {
        "agent_id": agent_id, "mode": mode, "symbol": cand.symbol, "side": cand.side,
        "status": status, "signal_time": to_iso(cand.signal_time_ms),
        "entry_price": cand.entry, "entry_edges_json": list(cand.entry_edges),
        "stop_loss": cand.stop, "targets_json": list(cand.targets),
        "tp_split_json": list(cand.tp_split) if cand.tp_split else None,
        "leverage": request.leverage, "risk_pct": request.risk_pct,
        "position_size_usd": risk["size_usd"],
        "guardrail_passed": 0 if blocked else 1,
        "guardrail_reasons_json": failed_checks(risk),
        "estimated_risk_saved_pct": request.risk_pct * 100 if blocked and status == "BLOCKED"
        else 0.0,
        "coingecko_sources_json": sources,
        "ai_decision": ai["decision"], "ai_rationale": ai["rationale"],
        "canonical_payload_json": canonical, "proof_hash": digest,
        "opened_at": to_iso(cand.signal_time_ms),
        "meta_json": {"kind": cand.kind, "note": cand.note, "ai_model": ai.get("model"),
                      "ai_fallback": ai_is_fallback(ai),
                      "ai_fallback_reason": (
                          ai.get("fallback_reason") if ai_is_fallback(ai) else None
                      ),
                      "ref_price": cand.ref_price, **(extra_meta or {})},
    }


def hold_fields(*, agent_id: int, mode: str, cand: Candidate, ai_note: str) -> dict[str, Any]:
    """A HOLD row: a filter said no trade (no risk check, no proof)."""
    return {
        "agent_id": agent_id, "mode": mode, "symbol": cand.symbol, "side": cand.side,
        "status": "HOLD", "signal_time": to_iso(cand.signal_time_ms), "entry_price": cand.entry,
        "entry_edges_json": list(cand.entry_edges), "stop_loss": cand.stop,
        "targets_json": list(cand.targets),
        "tp_split_json": list(cand.tp_split) if cand.tp_split else None,
        "ai_decision": "BYPASSED", "ai_rationale": ai_note,
        "guardrail_reasons_json": [{"check_id": "regime", "message": cand.hold_reason,
                                    "hard": False}],
        "opened_at": to_iso(cand.signal_time_ms),
        "meta_json": {"kind": cand.kind, "note": cand.note, "hold_reason": cand.hold_reason},
    }
