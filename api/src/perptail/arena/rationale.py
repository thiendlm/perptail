"""Grounded AI persona gate for the PerpTail Agent Arena.

Calls the Anthropic Messages API server-side when ``ANTHROPIC_API_KEY`` is set,
passes only the market snapshot JSON, verifies that every number quoted in the
rationale exists in the snapshot (allowing rounding), and falls back to a
deterministic one-sentence approval on any missing key, timeout, schema error,
or ungrounded number. Never raises.
"""

from __future__ import annotations

import json
import logging
import math
import re
from typing import Any, Literal

import httpx

from perptail.config import setting

logger = logging.getLogger(__name__)

Decision = Literal["APPROVE", "REJECT", "REDUCE_SIZE", "BYPASSED"]

ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages"
ANTHROPIC_VERSION = "2023-06-01"
DEFAULT_MODEL = "claude-haiku-5-5"
TIMEOUT_SECONDS = 15.0
MAX_SENTENCES = 3

VALID_LLM_DECISIONS = frozenset({"APPROVE", "REJECT", "REDUCE_SIZE"})

DEFAULT_PERSONA = (
    "Cautious perpetual-futures risk reviewer evaluating setups strictly from the snapshot."
)
PERSONAS: dict[str, str] = {
    "confluence-raw": (
        "Baseline technical trader reviewing Confluence setups from raw market metrics."
    ),
    "confluence-guarded": (
        "Disciplined multi-timeframe trend follower who rejects overextended entries "
        "and steep funding drag."
    ),
    "limit-pullback-raw": (
        "Patient limit-zone pullback trader scaling around moving averages."
    ),
    "limit-pullback-regime": (
        "Macro trend follower who only approves pullbacks aligned with the 4h regime "
        "and reduces size in choppy conditions."
    ),
    "funding-longtail": (
        "Cautious funding trader and Solana long-tail specialist who avoids thin books "
        "and weak token security."
    ),
}

_ISO_TS_RE = re.compile(
    r"\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b"
)
_LABEL_NUM_RE = re.compile(r"(?<![A-Za-z0-9.])\d+(?:\.\d+)?|(?<=[A-Za-z_])\d+(?:\.\d+)?")
_RATIONALE_NUM_RE = re.compile(
    r"(?:(?<![A-Za-z0-9_.])(?P<sign>[+-])\s*(?P<dollar1>\$)?|(?P<dollar2>\$))?"
    r"(?P<int>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?P<frac>\d+))?"
    r"(?P<suffix>%|(?:\s*bps\b)|[KMBkmb](?![A-Za-z]))?"
)
_SENTENCE_SPLIT_RE = re.compile(r"(?:[.!?](?!\d))+(?:\s+|$)")

_PRIORITY_KEYS = (
    "price",
    "mark_price",
    "funding_rate",
    "funding_apr",
    "rsi_14",
    "rsi",
    "adx_14",
    "adx",
    "volume_24h_usd",
    "open_interest_usd",
    "gt_score",
    "basis",
)


def _system_prompt(agent_slug: str) -> str:
    persona = PERSONAS.get(agent_slug, DEFAULT_PERSONA)
    return (
        f"Persona: {persona}\n"
        "You will receive a single JSON market snapshot from CoinGecko/PerpTail.\n"
        'Respond with JSON ONLY (no markdown, no extra keys): '
        '{"decision":"APPROVE"|"REJECT"|"REDUCE_SIZE","rationale":"..."}\n'
        "Rules:\n"
        "- Rationale must be at most 3 sentences.\n"
        "- Quote ONLY numbers that appear in the provided snapshot JSON (rounding is allowed).\n"
        "- Never invent, estimate, or compute numbers not present in the snapshot."
    )


def _collect_snapshot_numbers(
    value: Any,
    numeric: list[float],
    labels: list[float],
    timestamps: set[str],
) -> None:
    """Recursively collect numeric values, key/label numbers, and ISO timestamps."""
    if isinstance(value, bool) or value is None:
        return
    if isinstance(value, (int, float)):
        num = float(value)
        if math.isfinite(num):
            numeric.append(num)
        return
    if isinstance(value, str):
        ts_matches = _ISO_TS_RE.findall(value)
        timestamps.update(ts_matches)
        cleaned = _ISO_TS_RE.sub(" ", value)
        for token in _LABEL_NUM_RE.findall(cleaned):
            labels.append(float(token))
        return
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(k, str):
                for token in _LABEL_NUM_RE.findall(k):
                    labels.append(float(token))
            _collect_snapshot_numbers(v, numeric, labels, timestamps)
        return
    if isinstance(value, (list, tuple)):
        for item in value:
            _collect_snapshot_numbers(item, numeric, labels, timestamps)


def _candidate_values_and_tolerances(match: re.Match[str]) -> list[tuple[float, float]]:
    """Return possible (value, half_ulp_tolerance) interpretations for a number token."""
    sign = -1.0 if match.group("sign") == "-" else 1.0
    int_part = match.group("int").replace(",", "")
    frac_part = match.group("frac") or ""
    decimals = len(frac_part)
    base = sign * float(f"{int_part}.{frac_part}" if frac_part else int_part)
    half_ulp = 0.5 * (10.0 ** (-decimals))
    suffix = (match.group("suffix") or "").strip()
    has_dollar = bool(match.group("dollar1") or match.group("dollar2"))

    if suffix == "%":
        return [
            (base * 0.01, half_ulp * 0.01),
            (base, half_ulp),
        ]
    if suffix.lower() == "bps":
        return [
            (base * 1e-4, half_ulp * 1e-4),
            (base, half_ulp),
        ]
    if suffix in {"K", "k"}:
        return [(base * 1e3, half_ulp * 1e3)]
    if suffix == "M" or (suffix == "m" and has_dollar):
        return [(base * 1e6, half_ulp * 1e6)]
    if suffix == "m":
        # Lowercase 'm' without '$' is usually minutes (e.g., 15m), but could mean millions.
        return [(base, half_ulp), (base * 1e6, half_ulp * 1e6)]
    if suffix in {"B", "b"}:
        return [(base * 1e9, half_ulp * 1e9)]
    return [(base, half_ulp)]


def _matches_any(candidates: list[tuple[float, float]], target_numbers: list[float]) -> bool:
    for value, tol in candidates:
        bound = tol + 1e-9
        for target in target_numbers:
            if abs(value - target) <= bound:
                return True
    return False


def _count_sentences(text: str) -> int:
    cleaned = text.strip()
    if not cleaned:
        return 0
    parts = [p.strip() for p in _SENTENCE_SPLIT_RE.split(cleaned) if p.strip()]
    return len(parts)


def is_rationale_grounded(rationale: str, snapshot: dict[str, Any]) -> bool:
    """Return True when every number in ``rationale`` matches a number in ``snapshot``."""
    numeric: list[float] = []
    labels: list[float] = []
    timestamps: set[str] = set()
    _collect_snapshot_numbers(snapshot, numeric, labels, timestamps)
    all_targets = numeric + labels

    scrubbed = rationale
    for ts in sorted(timestamps, key=len, reverse=True):
        scrubbed = scrubbed.replace(ts, " ")

    matches = list(_RATIONALE_NUM_RE.finditer(scrubbed))
    if not matches:
        return len(numeric) == 0

    for match in matches:
        candidates = _candidate_values_and_tolerances(match)
        if not _matches_any(candidates, all_targets):
            return False
    return True


def _flatten_scalars(data: Any, out: dict[str, int | float | str]) -> None:
    """Collect shallow/nested scalar fields for deterministic fallback text."""
    if not isinstance(data, dict):
        return
    for key, val in data.items():
        if isinstance(val, bool) or val is None:
            continue
        if isinstance(val, (int, float)) and math.isfinite(float(val)):
            out.setdefault(str(key), val)
        elif isinstance(val, dict):
            _flatten_scalars(val, out)


def _format_metric(value: int | float | str) -> str:
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return f"{value:g}"
    return str(value)


def _deterministic_rationale(
    agent_slug: str,
    candidate: dict[str, Any] | None,
    snapshot: dict[str, Any] | None,
) -> str:
    """Build a deterministic one-sentence approval grounded strictly in snapshot fields."""
    snap = snapshot if isinstance(snapshot, dict) else {}
    cand = candidate if isinstance(candidate, dict) else {}

    symbol = snap.get("symbol") or cand.get("symbol")
    side = snap.get("side") or cand.get("side")
    subject_parts = [str(p) for p in (symbol, side) if isinstance(p, str) and p.strip()]
    subject = " ".join(subject_parts) if subject_parts else (agent_slug or "setup")

    scalars: dict[str, int | float | str] = {}
    _flatten_scalars(snap, scalars)

    picked: list[str] = []
    used: set[str] = set()
    for key in _PRIORITY_KEYS:
        if key in scalars and len(picked) < 4:
            picked.append(f"{key}={_format_metric(scalars[key])}")
            used.add(key)
    for key in sorted(scalars):
        if key not in used and len(picked) < 4:
            picked.append(f"{key}={_format_metric(scalars[key])}")

    if picked:
        metrics = ", ".join(picked)
        return f"Approved {subject} from snapshot metrics ({metrics})."
    return f"Approved {subject} via deterministic fallback on snapshot check."


def _fallback(
    agent_slug: str,
    candidate: dict[str, Any] | None,
    snapshot: dict[str, Any] | None,
) -> dict[str, Any]:
    return {
        "decision": "APPROVE",
        "rationale": _deterministic_rationale(agent_slug, candidate, snapshot),
        "model": None,
    }


def _extract_anthropic_text(payload: Any) -> str | None:
    if not isinstance(payload, dict):
        return None
    blocks = payload.get("content")
    if not isinstance(blocks, list):
        return None
    texts = [
        block["text"]
        for block in blocks
        if isinstance(block, dict)
        and block.get("type") == "text"
        and isinstance(block.get("text"), str)
    ]
    return "\n".join(texts).strip() if texts else None


def evaluate(
    agent_slug: str,
    candidate: dict[str, Any],
    snapshot: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> dict[str, Any]:
    """Evaluate a candidate setup against a market snapshot using the AI persona gate.

    Returns ``{"decision": ..., "rationale": ..., "model": ...}``. Never raises.
    """
    try:
        api_key = setting("ANTHROPIC_API_KEY", "").strip()
        if not api_key:
            return _fallback(agent_slug, candidate, snapshot)

        model = setting("ARENA_LLM_MODEL", "").strip() or DEFAULT_MODEL
        snapshot_json = json.dumps(
            snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        )
        request_body = {
            "model": model,
            "max_tokens": 256,
            "temperature": 0.0,
            "system": _system_prompt(agent_slug),
            "messages": [{"role": "user", "content": snapshot_json}],
        }
        headers = {
            "x-api-key": api_key,
            "anthropic-version": ANTHROPIC_VERSION,
            "content-type": "application/json",
        }

        if client is not None:
            response = client.post(
                ANTHROPIC_MESSAGES_URL,
                headers=headers,
                json=request_body,
                timeout=TIMEOUT_SECONDS,
            )
        else:
            with httpx.Client(timeout=TIMEOUT_SECONDS) as http:
                response = http.post(
                    ANTHROPIC_MESSAGES_URL,
                    headers=headers,
                    json=request_body,
                    timeout=TIMEOUT_SECONDS,
                )

        if response.status_code != 200:
            logger.warning("Arena rationale HTTP %s for %s", response.status_code, agent_slug)
            return _fallback(agent_slug, candidate, snapshot)

        raw_text = _extract_anthropic_text(response.json())
        if not raw_text:
            logger.warning("Arena rationale empty response for %s", agent_slug)
            return _fallback(agent_slug, candidate, snapshot)

        parsed = json.loads(raw_text)
        if not isinstance(parsed, dict) or set(parsed.keys()) != {"decision", "rationale"}:
            logger.warning("Arena rationale schema mismatch for %s", agent_slug)
            return _fallback(agent_slug, candidate, snapshot)

        decision = parsed["decision"]
        rationale = parsed["rationale"]
        if (
            not isinstance(decision, str)
            or decision not in VALID_LLM_DECISIONS
            or not isinstance(rationale, str)
            or not rationale.strip()
        ):
            logger.warning("Arena rationale invalid values for %s", agent_slug)
            return _fallback(agent_slug, candidate, snapshot)

        clean_rationale = " ".join(rationale.split())
        if _count_sentences(clean_rationale) > MAX_SENTENCES:
            logger.warning(
                "Arena rationale exceeded %d sentences for %s", MAX_SENTENCES, agent_slug
            )
            return _fallback(agent_slug, candidate, snapshot)

        if not is_rationale_grounded(clean_rationale, snapshot):
            logger.warning("Arena rationale ungrounded number for %s; falling back", agent_slug)
            return _fallback(agent_slug, candidate, snapshot)

        return {
            "decision": decision,
            "rationale": clean_rationale,
            "model": model,
        }
    except Exception as error:  # noqa: BLE001 — contract: never raise
        logger.warning("Arena rationale fallback (%s) for %s", type(error).__name__, agent_slug)
        return _fallback(agent_slug, candidate, snapshot)
