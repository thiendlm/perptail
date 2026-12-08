"""Summary numbers shared by the audit and the analyzer track record."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from perptail.models import to_iso


@dataclass(frozen=True)
class TradeStat:
    """What the summary needs from one trade."""

    filled: bool
    closed: bool  # filled and finished inside the data (has a real R)
    tp1_hit: bool
    real_r: float | None
    claimed_r: float | None
    fees_r: float
    funding_r: float
    exit_time: int | None


def max_drawdown(values: Sequence[float]) -> float:
    """Largest peak-to-trough drop of the cumulative sum (in R), starting from 0."""
    peak = total = worst = 0.0
    for value in values:
        total += value
        peak = max(peak, total)
        worst = max(worst, peak - total)
    return worst


def summarise(stats: Sequence[TradeStat]) -> dict[str, Any]:
    """AuditSummary. Rates use filled trades (tp1) or closed trades (R, win rate).

    `inflation_x` = claimed_r_total / real_r_total, only when real_r_total > 0 (else null).
    `r_gap_total` = claimed_r_total - real_r_total and `r_gap_per_trade` (per closed trade)
    are always numbers, so a losing book still has a "claimed vs real" comparison.
    """
    filled = [s for s in stats if s.filled]
    closed = sorted((s for s in filled if s.closed and s.real_r is not None),
                    key=lambda s: s.exit_time or 0)
    real = [s.real_r for s in closed if s.real_r is not None]
    claimed_total = sum(s.claimed_r or 0.0 for s in closed)
    real_total = sum(real)
    n_closed = len(closed)
    return {
        "n": len(stats),
        "filled": len(filled),
        "closed": n_closed,
        "open": len(filled) - n_closed,
        "tp1_hit_rate": sum(s.tp1_hit for s in filled) / len(filled) if filled else 0.0,
        "win_rate_net": sum(r > 0 for r in real) / n_closed if n_closed else 0.0,
        "real_r_total": real_total,
        "real_r_per_trade": real_total / n_closed if n_closed else 0.0,
        "claimed_r_total": claimed_total,
        "inflation_x": claimed_total / real_total if real_total > 0 else None,
        "r_gap_total": claimed_total - real_total,
        "r_gap_per_trade": (claimed_total - real_total) / n_closed if n_closed else 0.0,
        "max_drawdown_r": max_drawdown(real),
        "fees_r_per_trade": sum(s.fees_r for s in closed) / n_closed if n_closed else 0.0,
        "funding_r_per_trade": sum(s.funding_r for s in closed) / n_closed if n_closed else 0.0,
        "equity_r": _equity(closed),
    }


def _equity(closed: Sequence[TradeStat]) -> list[dict[str, Any]]:
    """Cumulative real R after each closed trade, for the equity curve."""
    total, out = 0.0, []
    for s in closed:
        total += s.real_r or 0.0
        out.append({"t": to_iso(s.exit_time), "r": total})
    return out
