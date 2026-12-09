"""Turn messages into confirmable rows: rules first, optional AI gate, then link updates."""

import logging
import re
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from perptail.audit import MAX_SIGNALS, Signal, check_levels
from perptail.models import to_iso

from .ai import AiSignal, Gate, ungrounded_numbers
from .setup import SetupContext, parse_setup
from .telegram import Message
from .text import extract_numbers, lower
from .update import UpdateAction, classify_update

log = logging.getLogger(__name__)
EXCERPT_CHARS = 200
MAX_PARSE_CHARS = 3_000
MAX_AI_CALLS = 25
LINK_WINDOW = timedelta(days=7)
LONELY_WINDOW = timedelta(hours=12)
LOW_CONFIDENCE = 0.7
FAR_STOP = 0.3
ACTION_MAP = {"take_profit_full": "exit", "take_profit_partial": "take_profit_partial",
              "move_sl_be": "move_sl_be", "move_sl": "move_sl", "cancel": "cancel",
              "exit": "exit"}
_SIGNAL_WORDS = re.compile(
    r"\b(?:sl|tp|stop|target|entry|long|short|sọc|buy|sell|cắt lỗ|mục tiêu|vùng mua)\b")


@dataclass
class Row:
    """One candidate signal the user will confirm."""

    msg: Message
    source: str  # rules | ai
    confidence: float
    draft: dict[str, Any]
    issues: list[str] = field(default_factory=list)
    updates: list[dict[str, Any]] = field(default_factory=list)
    row_id: str = ""


@dataclass
class ImportResult:
    """Rows plus counters for the confirmation screen."""

    rows: list[dict[str, Any]]
    stats: dict[str, Any]


def _excerpt(text: str) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= EXCERPT_CHARS else flat[:EXCERPT_CHARS - 1] + "…"


def _draft(symbol: str | None, side: str | None, entries: list[float], entry_now: bool,
           stop: float | None, targets: list[float], leverage: float | None) -> dict[str, Any]:
    return {"symbol": symbol, "side": side, "entries": entries, "entry_now": entry_now,
            "stop": stop, "targets": targets, "leverage": leverage}


def looks_like_signal(text: str) -> bool:
    """Cheap test for 'this might be a signal' to decide whether AI is worth a call."""
    lowered = lower(text)
    return bool(_SIGNAL_WORDS.search(lowered)) and len(extract_numbers(lowered)) >= 2


def _rule_confidence(flags: list[str], entry_now: bool, entries: list[float]) -> float:
    confidence = 0.92
    if "implied_symbol" in flags:
        confidence = min(confidence, 0.6)
    if any(f.endswith("_typo_corrected") for f in flags):
        confidence = min(confidence, 0.65)
    if "inconsistent_levels" in flags:
        confidence = min(confidence, 0.4)
    if entry_now and not entries:
        confidence = min(confidence, 0.8)
    return confidence


def _finish(row: Row) -> dict[str, Any]:
    """Build the public row dict; `parsed` is set only when it is a complete Signal."""
    draft, issues = row.draft, list(row.issues)
    posted = to_iso(int(row.msg.posted_at.timestamp() * 1000)) if row.msg.posted_at else None
    parsed = None
    confidence = row.confidence
    if posted is None:
        issues.append("no post time: set it, the backtest starts there")
    missing = [name for name, ok in (
        ("symbol", draft["symbol"]), ("side", draft["side"]),
        ("entry or now", draft["entries"] or draft["entry_now"]),
        ("stop", draft["stop"] is not None), ("targets", draft["targets"])) if not ok]
    if missing:
        issues.append("missing: " + ", ".join(missing))
        confidence = min(confidence, 0.3)
    elif posted:
        parsed_signal = Signal(posted_at=posted, **draft)
        problem = check_levels(parsed_signal)
        if problem:
            issues.append(problem)
            confidence = min(confidence, 0.4)
        reference = sum(draft["entries"]) / len(draft["entries"]) if draft["entries"] else None
        if reference and abs(reference - draft["stop"]) / reference > FAR_STOP:
            issues.append(f"stop is {abs(reference - draft['stop']) / reference:.0%} away from "
                          "the entry: check for a typo")
            confidence = min(confidence, 0.5)
        parsed = parsed_signal.model_dump(exclude={"updates"})
    if row.msg.edited:
        issues.append("message was edited: this is its final text")
    if row.source == "ai":
        issues.append("read by AI, please check every number")
    return {"msg_id": row.msg.msg_id, "row_id": row.row_id, "posted_at": posted,
            "raw_excerpt": _excerpt(row.msg.text), "parsed": parsed, "draft": draft,
            "updates": row.updates, "confidence": round(confidence, 2), "source": row.source,
            "issues": issues}


def _link(action: UpdateAction, message: Message, text: str, rows: list[Row],
          by_msg: dict[int, list[Row]],
          update_links: dict[int, list[Row]]) -> tuple[list[Row], bool]:
    """Pick the setup rows an update belongs to. Returns (rows, guessed_by_time)."""
    when = message.posted_at
    candidates = [r for r in rows if r.msg.posted_at and when and r.msg.posted_at <= when
                  and when - r.msg.posted_at <= LINK_WINDOW and r.msg.msg_id != message.msg_id]
    # 1. reply: to the signal itself, or to an update that was already linked
    direct = by_msg.get(message.reply_to or -1) or update_links.get(message.reply_to or -1)
    if direct:
        words = set(re.findall(r"[a-z0-9]+", text))
        named = [r for r in direct if (r.draft["symbol"] or "").lower() in words]
        return (named or direct), False
    # 2. broad scope
    if action.scope != "targets":
        return candidates, False
    # 3. symbol mentioned in the text: the latest setup per symbol
    words = set(re.findall(r"[a-z0-9]+", text))
    picked: dict[str, Row] = {}
    for row in reversed(candidates):
        symbol = (row.draft["symbol"] or "").lower()
        if symbol and symbol in words:
            picked.setdefault(symbol, row)
    if picked:
        return list(picked.values()), False
    # 4. exactly one recent setup: a guess, flagged for the user
    recent = [r for r in candidates if when - r.msg.posted_at <= LONELY_WINDOW]
    if len(recent) == 1:
        return recent, True
    return [], False


def normalize(messages: list[Message], *, gate: Gate | None = None) -> ImportResult:
    """Build rows from messages (already filtered to the chat and sender the user chose)."""
    rows: list[Row] = []
    by_msg: dict[int, list[Row]] = {}
    update_links: dict[int, list[Row]] = {}
    stats = {"messages": len(messages), "signals_rules": 0, "signals_ai": 0, "unparsed": 0,
             "updates_linked": 0, "updates_orphan": 0, "ai_calls": 0,
             "ai_enabled": gate is not None, "truncated": False}
    ai_budget = MAX_AI_CALLS if gate else 0
    for message in messages:
        text = message.text[:MAX_PARSE_CHARS]
        context = None
        if message.reply_to in by_msg:
            first = by_msg[message.reply_to][0]
            context = SetupContext(first.draft["symbol"], first.draft["side"])
        setups = parse_setup(text, context)
        if setups:
            for index, setup in enumerate(setups):
                row = Row(message, "rules", _rule_confidence(setup.flags, setup.entry_now,
                                                            setup.entry_limits),
                          _draft(setup.symbol, setup.side.lower(), setup.entry_limits,
                                 setup.entry_now, setup.sl_raw, setup.tp_raw, setup.leverage),
                          issues=_flag_issues(setup.flags, setup.market))
                row.row_id = f"{message.msg_id}" + (f".{index + 1}" if index else "")
                rows.append(row)
                by_msg.setdefault(message.msg_id, []).append(row)
                stats["signals_rules"] += 1
            continue
        actions = [a for a in classify_update(text) if a.action in ACTION_MAP]
        # Four or more prices is a call, not an update ("cắt lỗ 0.19" inside a new call).
        if actions and not (looks_like_signal(text) and len(extract_numbers(text)) >= 4):
            linked_any = False
            for action in actions:
                targets, guessed = _link(action, message, lower(text), rows, by_msg, update_links)
                for row in targets:
                    row.updates.append(_update_dict(action, message, guessed))
                    update_links.setdefault(message.msg_id, []).append(row)
                    linked_any = True
            stats["updates_linked" if linked_any else "updates_orphan"] += 1
            continue
        if not looks_like_signal(text):
            continue
        row = _ai_row(message, text, gate if ai_budget > 0 else None, stats)
        if gate and ai_budget > 0:
            ai_budget -= 1
        if row is None:
            row = Row(message, "rules", 0.2, _draft(None, None, [], False, None, [], None),
                      issues=["looks like a signal but could not be read: fill it in or exclude"])
            stats["unparsed"] += 1
        else:
            stats["signals_ai"] += 1
        row.row_id = str(message.msg_id)
        rows.append(row)
        by_msg.setdefault(message.msg_id, []).append(row)
    if len(rows) > MAX_SIGNALS:
        rows = rows[-MAX_SIGNALS:]
        stats["truncated"] = True
    public = [_finish(row) for row in rows]
    stats["rows"] = len(public)
    stats["low_confidence"] = sum(r["confidence"] < LOW_CONFIDENCE for r in public)
    return ImportResult(public, stats)


def _update_dict(action: UpdateAction, message: Message, guessed: bool) -> dict[str, Any]:
    posted = to_iso(int(message.posted_at.timestamp() * 1000)) if message.posted_at else None
    confidence = min(action.confidence, 0.55) if guessed else action.confidence
    return {"msg_id": message.msg_id, "at": posted, "action": ACTION_MAP[action.action],
            "price": action.price, "pct": action.pct, "confidence": round(confidence, 2),
            "raw_excerpt": _excerpt(message.text),
            "note": "linked to the latest signal by time (no reply or symbol)" if guessed else None}


def _flag_issues(flags: list[str], market: str) -> list[str]:
    names = {"sl_typo_corrected": "stop looked like a decimal typo and was corrected",
             "tp_typo_corrected": "a target looked like a decimal typo and was corrected",
             "inconsistent_levels": "stop/targets are on the wrong side of the entry",
             "implied_symbol": "symbol not written: assumed BTC from the k-style prices"}
    issues = [names[f] for f in flags if f in names]
    if market == "spot":
        issues.append("posted as spot: the audit simulates a perp on the same price")
    return issues


def _ai_row(message: Message, text: str, gate: Gate | None, stats: dict[str, Any]) -> Row | None:
    if gate is None:
        return None
    stats["ai_calls"] += 1
    result: AiSignal | None = gate.parse(text)
    if result is None:
        log.warning("AI gate: no usable answer for message %s", message.msg_id)
        return None
    if not result.is_signal or not result.symbol or not result.side:
        log.info("AI gate: message %s judged not a signal (or no symbol/side)", message.msg_id)
        return None
    bad = ungrounded_numbers(result, text)
    if bad:
        log.warning("AI gate: message %s dropped, numbers not in the text: %s",
                    message.msg_id, bad)
        return None
    draft = _draft(result.symbol, result.side, result.entries, result.entry_now, result.stop,
                   result.targets, None)
    return Row(message, "ai", 0.5, draft)
