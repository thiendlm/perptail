"""ArenaService: what the 5 `/api/arena/*` routes return, read from the Arena database.

Numbers are never recomputed from anything but stored rows: KPIs use `perptail.stats.summarise`
over the stored trades (same formulas as Audit and Analyzer), equity comes from the closed
trades' realized P&L. Sample sizes are always labelled: `n_trades`, and `small_sample: true`
when fewer than 30 trades closed.
"""

from __future__ import annotations

import statistics
from typing import Any

from perptail.arena import ledger
from perptail.arena.store import Store
from perptail.arena.strategies import AGENTS, INITIAL_CAPITAL, RISK_PCT
from perptail.models import now_ms, to_iso, to_ms
from perptail.stats import TradeStat, summarise

MIN_SAMPLE = 30
MODES = ("forward", "backtest")
STATUSES = ("OPEN", "BLOCKED", "CLOSED_TP", "CLOSED_SL", "EXPIRED", "HOLD")
SOLSCAN = "https://solscan.io/tx/{sig}?cluster=devnet"


def _ai_fallback(row: Any, meta: dict[str, Any]) -> bool:
    """Deterministic rationale (not a model answer). Older rows: no model and not BYPASSED."""
    if "ai_fallback" in meta:
        return bool(meta["ai_fallback"])
    return row["ai_decision"] not in (None, "BYPASSED") and not meta.get("ai_model")


class UnknownAgent(KeyError):
    """No agent with that slug."""


class NotTradable(ValueError):
    """The signal cannot be sent to the Trade page (reason in the message)."""


def _stat(row: dict[str, Any]) -> TradeStat:
    meta = row.get("meta") or {}
    closed = row["status"].startswith("CLOSED") and row["realized_r"] is not None
    filled = closed or (row["status"] == "OPEN" and bool(meta.get("filled", True)))
    return TradeStat(filled, closed, bool(meta.get("tp1_hit")),
                     row["realized_r"] if closed else None, None, row["fees_r"] or 0.0,
                     row["funding_r"] or 0.0, to_ms(row["closed_at"]) if closed else None,
                     row["markout_15m_r"], row["markout_1h_r"], row["markout_4h_r"])


def _sharpe(rs: list[float]) -> float | None:
    """Mean / standard deviation of the per-trade R (not annualised)."""
    if len(rs) < 2:
        return None
    sd = statistics.stdev(rs)
    return statistics.fmean(rs) / sd if sd > 0 else None


def kpis(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """KPI block for one agent and mode from its stored signals."""
    trades = [r for r in rows if r["status"] in {"OPEN", "CLOSED_TP", "CLOSED_SL"}]
    stats = summarise([_stat(r) for r in trades])
    closed = sorted((r["closed_at"], r["realized_pnl_usd"]) for r in trades
                    if r["status"].startswith("CLOSED") and r["realized_pnl_usd"] is not None)
    last = ledger.equity_points(closed, "")[-1]
    n = stats["closed"]
    blocked = [r for r in rows if r["status"] == "BLOCKED"]
    return {
        "equity_usd": last["equity_usd"], "net_r": stats["real_r_total"],
        "pnl_pct": (last["equity_usd"] - INITIAL_CAPITAL) / INITIAL_CAPITAL * 100,
        "tp1_hit_rate": stats["tp1_hit_rate"], "win_rate_net": stats["win_rate_net"],
        "max_drawdown_r": stats["max_drawdown_r"],
        "sharpe": _sharpe([r["realized_r"] for r in trades if r["status"].startswith("CLOSED")
                           and r["realized_r"] is not None]),
        "sharpe_basis": "per-trade R, not annualised",
        "trades_count": n, "n_trades": n, "open_count": stats["open"],
        "blocked_count": sum((r.get("meta") or {}).get("blocked_by") != "ai"
                             for r in blocked),
        "ai_rejected_count": sum((r.get("meta") or {}).get("blocked_by") == "ai"
                                 for r in blocked),
        "hold_count": sum(r["status"] == "HOLD" for r in rows),
        "unfiltered_count": sum(bool((r.get("meta") or {}).get("unfiltered")) for r in trades),
        "fees_r_per_trade": stats["fees_r_per_trade"],
        "funding_r_per_trade": stats["funding_r_per_trade"],
        "avg_markout_15m_r": stats["avg_markout_15m_r"],
        "avg_markout_1h_r": stats["avg_markout_1h_r"],
        "avg_markout_4h_r": stats["avg_markout_4h_r"],
        "adverse_selection_rate_1h": stats["adverse_selection_rate_1h"],
        "small_sample": n < MIN_SAMPLE,
        "sample_note": (f"n = {n} closed trades" + (" (small sample, fewer than 30)"
                                                     if n < MIN_SAMPLE else "")),
    }


def blocked_sentence(blocked: int, counterfactual_r: float | None, n: int) -> str:
    """Plain-English headline for what the guardrail did (the counterfactual, not risk at stake)."""
    if not blocked:
        return "The guardrail has not blocked any setup yet."
    setups = f"{blocked} setup{'s' if blocked != 1 else ''}"
    if counterfactual_r is None:
        return (f"The guardrail blocked {setups}; their outcome is unknown "
                "(blocked live setups are not simulated).")
    verdict = ("they would have made" if counterfactual_r > 0 else
               "they would have lost" if counterfactual_r < 0 else "they would have broken even")
    return (f"The guardrail blocked {setups}; taken, {verdict} {counterfactual_r:+.2f}R "
            f"(simulated for {n}).")


def signal_item(row: dict[str, Any]) -> dict[str, Any]:
    """One signal as the API returns it."""
    meta = row.get("meta") or {}
    sig = row["solana_tx_sig"]
    passed = None if row["guardrail_passed"] is None else bool(row["guardrail_passed"])
    return {
        "id": row["id"], "agent_slug": row["agent_slug"], "agent_name": row["agent_name"],
        "guardrail_enabled": bool(row["agent_guardrail"]), "mode": row["mode"],
        "symbol": row["symbol"], "side": row["side"], "status": row["status"],
        "signal_time": row["signal_time"], "kind": meta.get("kind"), "note": meta.get("note"),
        "entry_price": row["entry_price"], "entry_edges": row["entry_edges"] or [],
        "stop_loss": row["stop_loss"], "targets": row["targets"] or [],
        "tp_split": row["tp_split"], "leverage": row["leverage"], "risk_pct": row["risk_pct"],
        "position_size_usd": row["position_size_usd"], "guardrail_passed": passed,
        "guardrail_reasons": row["guardrail_reasons"] or [],
        "unfiltered": bool(meta.get("unfiltered")), "blocked_by": meta.get("blocked_by"),
        "estimated_risk_saved_pct": row["estimated_risk_saved_pct"],
        "counterfactual": meta.get("counterfactual"),
        "coingecko_sources": row["coingecko_sources"] or [],
        "ai_decision": row["ai_decision"], "ai_rationale": row["ai_rationale"],
        "ai_model": meta.get("ai_model"),
        "ai_fallback": _ai_fallback(row, meta),
        "proof_hash": row["proof_hash"], "solana_tx_sig": sig,
        "solscan_url": SOLSCAN.format(sig=sig) if sig else None,
        "canonical_payload_json": row["canonical_payload_json"],
        "realized_r": row["realized_r"], "realized_pnl_usd": row["realized_pnl_usd"],
        "fees_r": row["fees_r"], "funding_r": row["funding_r"],
        "markout_15m_r": row["markout_15m_r"], "markout_1h_r": row["markout_1h_r"],
        "markout_4h_r": row["markout_4h_r"],
        "close_reason": meta.get("close_reason"), "opened_at": row["opened_at"],
        "closed_at": row["closed_at"],
        "can_send_to_trade": row["mode"] == "forward" and row["status"] == "OPEN"
        and passed is True,
    }


class ArenaService:
    """Read-side of the Arena."""

    def __init__(self, store: Store | None = None) -> None:
        self.store = store or Store()

    def sources(self, mode: str) -> set[str]:
        """Attribution sources for a mode: CoinGecko always, plus what its rows cited."""
        return {"coingecko"} | self.store.source_tags(mode)

    def _by_agent(self, mode: str) -> dict[str, list[dict[str, Any]]]:
        out: dict[str, list[dict[str, Any]]] = {a.slug: [] for a in AGENTS}
        for row in self.store.signals(mode, newest_first=False):
            out.setdefault(row["agent_slug"], []).append(row)
        return out

    def _agents(self) -> dict[str, dict[str, Any]]:
        stored = {a["slug"]: a for a in self.store.agents()}
        return {a.slug: stored.get(a.slug) or {
            "slug": a.slug, "name": a.name, "style": a.style, "description": a.description,
            "strategy_config": a.config, "guardrail_enabled": int(a.guardrail_enabled),
            "id": None} for a in AGENTS}

    # --- routes -------------------------------------------------------------------------
    def overview(self, mode: str) -> dict[str, Any]:
        by_agent, agents = self._by_agent(mode), self._agents()
        board = []
        for slug, agent in agents.items():
            board.append({"slug": slug, "name": agent["name"], "style": agent["style"],
                          "guardrail_enabled": bool(agent["guardrail_enabled"]),
                          **kpis(by_agent[slug])})
        rows = [r for rs in by_agent.values() for r in rs]
        blocked = [r for r in rows if r["status"] == "BLOCKED"
                   and (r.get("meta") or {}).get("blocked_by") != "ai"]
        counterfactual = [r["meta"]["counterfactual"]["net_r"] for r in blocked
                          if (r.get("meta") or {}).get("counterfactual", {}).get("net_r")
                          is not None]
        at_stake = sum(r["estimated_risk_saved_pct"] or 0.0 for r in blocked)
        cf_total = sum(counterfactual) if counterfactual else None
        summary_sentence = blocked_sentence(len(blocked), cf_total, len(counterfactual))
        runs = self.store.runs(mode)
        usable = [r for r in runs if r["status"] != "failed"]
        since = usable[0]["started_at"] if usable and mode == "forward" else None
        return {
            "mode": mode, "active_agents": len(agents), "live_since_utc": since,
            "live_uptime_hours": (now_ms() - to_ms(since)) / 3_600_000 if since else None,
            "total_signals": sum(r["status"] != "HOLD" for r in rows),
            "blocked_count": len(blocked),
            "ai_rejected_count": sum((r.get("meta") or {}).get("blocked_by") == "ai"
                                     for r in rows),
            "risk_at_stake_pct": at_stake,
            "estimated_risk_saved_pct": at_stake,  # deprecated alias of risk_at_stake_pct
            "risk_at_stake_basis": f"sum of the {RISK_PCT:.0%} of capital each blocked setup "
                                   "would have risked (exposure avoided, not money saved)",
            "blocked_summary": summary_sentence,
            "blocked_counterfactual_r": cf_total,
            "blocked_counterfactual_n": len(counterfactual),
            "onchain_proofs_count": sum(bool(r["solana_tx_sig"]) for r in rows),
            "last_run_at": runs[-1]["finished_at"] or runs[-1]["started_at"] if runs else None,
            "initial_capital": INITIAL_CAPITAL, "risk_per_trade_pct": RISK_PCT * 100,
            "leaderboard": board,
        }

    def equity_curves(self, mode: str) -> dict[str, Any]:
        series = []
        for slug, agent in self._agents().items():
            points = (self.store.equity(mode, agent["id"]) if agent["id"] else [])
            series.append({"slug": slug, "name": agent["name"],
                           "guardrail_enabled": bool(agent["guardrail_enabled"]),
                           "points": [{"t": p["timestamp"], "equity_usd": p["equity_usd"],
                                       "cumulative_r": p["cumulative_r"],
                                       "drawdown_r": p["drawdown_r"],
                                       "open_positions": p["open_positions_count"]}
                                      for p in points]})
        return {"mode": mode, "initial_capital": INITIAL_CAPITAL, "series": series}

    def feed(self, mode: str, agent: str | None, status: str | None,
             limit: int) -> dict[str, Any]:
        if agent and agent not in self._agents():
            raise UnknownAgent(agent)
        rows = self.store.signals(mode, agent_slug=agent, status=status, limit=limit)
        return {"mode": mode, "agent": agent, "status": status, "limit": limit,
                "count": len(rows), "signals": [signal_item(r) for r in rows]}

    def agent_detail(self, slug: str, mode: str) -> dict[str, Any]:
        agents = self._agents()
        if slug not in agents:
            raise UnknownAgent(slug)
        agent = agents[slug]
        spec = next(a for a in AGENTS if a.slug == slug)
        per_mode = {m: self.store.signals(m, agent_slug=slug, newest_first=False)
                    for m in MODES}
        return {
            "mode": mode, "slug": slug, "name": agent["name"], "style": agent["style"],
            "description": agent["description"], "guardrail_enabled": bool(
                agent["guardrail_enabled"]),
            "simulator": spec.simulator, "strategy_config": agent.get("strategy_config")
            or spec.config,
            "kpis": {m: kpis(rows) for m, rows in per_mode.items()},
            "trades": [signal_item(r) for r in reversed(per_mode[mode])],
        }

    def trade_payload(self, signal_id: int) -> dict[str, Any]:
        """The setup of an OPEN, guardrail-passed forward signal in the Trade page's format."""
        row = self.store.get_signal(signal_id)
        if row is None:
            raise KeyError(signal_id)
        if row["mode"] != "forward":
            raise NotTradable("backtest signals are history; only live signals can be traded")
        if row["status"] != "OPEN":
            raise NotTradable(f"signal is {row['status']}, only OPEN signals can be traded")
        if not row["guardrail_passed"]:
            raise NotTradable("signal did not pass the guardrail")
        item = signal_item(row)
        request = {"symbol": row["symbol"], "side": row["side"], "entry": row["entry_price"],
                   "stop": row["stop_loss"], "targets": row["targets"],
                   "account_usd": INITIAL_CAPITAL, "risk_pct": row["risk_pct"],
                   "leverage": row["leverage"], "venue": "pacifica",
                   "hold_hours": 72 if item["kind"] == "limit_pullback" else 24}
        return {
            "signal_id": row["id"], "agent_slug": row["agent_slug"], "symbol": row["symbol"],
            "side": row["side"], "entry": row["entry_price"], "entry_edges": item["entry_edges"],
            "stop": row["stop_loss"], "targets": row["targets"], "tp_split": row["tp_split"],
            "risk_pct": row["risk_pct"], "leverage": row["leverage"], "venue": "pacifica",
            "posted_at": row["signal_time"], "as_of": to_iso(now_ms()),
            "risk_request": request, "proof_hash": row["proof_hash"],
            "solana_tx_sig": row["solana_tx_sig"],
            "note": "entry is the price when the setup was posted: re-anchor it on the live "
                    "price (carryHistoricalSetup) and re-run /api/risk before signing",
        }
