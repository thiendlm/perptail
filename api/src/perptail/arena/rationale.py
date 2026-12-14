"""Grounded AI persona gate for the PerpTail Agent Arena.

Provider order (server-side only):
1. ``GEMINI_API_KEY`` -> Google Gemini REST ``generateContent`` (JSON response schema;
   auto-picks the newest Flash model via ``ListModels`` when ``ARENA_LLM_MODEL`` is unset).
2. ``ANTHROPIC_API_KEY`` -> Anthropic Messages API.
3. Neither set -> deterministic one-sentence approval grounded in the snapshot.

Passes only the public market snapshot JSON, verifies that every number quoted in the
rationale exists in the snapshot (allowing rounding), enforces per-cycle call caps and
rest-of-cycle HTTP 429 fallback, and falls back deterministically on any failure.
Never raises.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx

from perptail.config import setting
from perptail.gemini import (
    API_BASE as GEMINI_API_BASE,
)
from perptail.gemini import (
    TIMEOUT_SECONDS,
    explicit_model,
    generate,
)

logger = logging.getLogger(__name__)

Decision = Literal["APPROVE", "REJECT", "REDUCE_SIZE", "BYPASSED"]
Provider = Literal["gemini", "anthropic"]
FallbackReason = Literal[
    "http_503",
    "http_429",
    "timeout",
    "agent_cap",
    "cycle_cap",
    "invalid_answer",
    "no_provider",
    "error",
]
FALLBACK_REASONS = frozenset({
    "http_503",
    "http_429",
    "timeout",
    "agent_cap",
    "cycle_cap",
    "invalid_answer",
    "no_provider",
    "error",
})

GEMINI_MODELS_URL = f"{GEMINI_API_BASE}/models"
GEMINI_MAX_LIST_PAGES = 5

ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages"
ANTHROPIC_VERSION = "2023-06-01"
DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5"
DEFAULT_MODEL = DEFAULT_ANTHROPIC_MODEL  # kept for backwards-compatible imports

MAX_SENTENCES = 3
DEFAULT_MAX_CALLS_PER_CYCLE = 10
MAX_CALLS_PER_AGENT_PER_CYCLE = 1

VALID_LLM_DECISIONS = frozenset({"APPROVE", "REJECT", "REDUCE_SIZE"})

GEMINI_RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "OBJECT",
    "properties": {
        "decision": {
            "type": "STRING",
            "enum": ["APPROVE", "REJECT", "REDUCE_SIZE"],
        },
        "rationale": {
            "type": "STRING",
        },
    },
    "required": ["decision", "rationale"],
}

_GEMINI_EXCLUDED_SUBSTRINGS = (
    "tts",
    "image",
    "audio",
    "live",
    "omni",
    "computer-use",
    "robotics",
    "embedding",
    "thinking",
    "customtools",
    "tuning",
    "vision",
)
_GEMINI_VERSION_RE = re.compile(r"^gemini-(\d+)(?:\.(\d+))?-")
_GEMINI_CANONICAL_FLASH_RE = re.compile(r"^gemini-\d+(?:\.\d+)?-flash$")
_GEMINI_REVISION_RE = re.compile(r"(?:^|-)(\d{2,4})(?=$|-)")

# Cached auto-picked Gemini model per SHA-256 fingerprint of the API key (never stores the key).
_GEMINI_MODEL_CACHE: dict[str, str] = {}
# Cached ListModels results and skipped/unhealthy auto-picked models per key fingerprint.
_GEMINI_MODELS_LIST_CACHE: dict[str, list[str]] = {}
_GEMINI_SKIPPED_MODELS: dict[str, set[str]] = {}
_ACTIVE_BUDGET: CycleBudget | None = None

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
    "funding_rate_8h",
    "funding_apr",
    "rsi_14",
    "rsi_14_15m",
    "rsi",
    "adx_14",
    "adx_14_15m",
    "adx",
    "volume_24h_usd",
    "open_interest_usd",
    "gt_score",
    "basis",
)


def _max_calls_from_env() -> int:
    """Read ARENA_LLM_MAX_CALLS_PER_CYCLE (non-negative int, default 10)."""
    raw = setting("ARENA_LLM_MAX_CALLS_PER_CYCLE", "").strip()
    if not raw:
        return DEFAULT_MAX_CALLS_PER_CYCLE
    try:
        return max(0, int(raw))
    except ValueError:
        logger.warning(
            "Invalid ARENA_LLM_MAX_CALLS_PER_CYCLE=%r; using %d",
            raw,
            DEFAULT_MAX_CALLS_PER_CYCLE,
        )
        return DEFAULT_MAX_CALLS_PER_CYCLE


@dataclass
class CycleBudget:
    """Tracks per-cycle LLM call limits and HTTP 429 circuit-breaker state."""

    max_calls: int = DEFAULT_MAX_CALLS_PER_CYCLE
    max_per_agent: int = MAX_CALLS_PER_AGENT_PER_CYCLE
    calls_made: int = 0
    calls_by_agent: dict[str, int] = field(default_factory=dict)
    last_error_by_agent: dict[str, FallbackReason] = field(default_factory=dict)
    rate_limited: bool = False

    @classmethod
    def from_env(cls, *, max_calls: int | None = None) -> CycleBudget:
        cap = _max_calls_from_env() if max_calls is None else max(0, max_calls)
        return cls(max_calls=cap)

    def can_call(self, agent_slug: str) -> tuple[bool, FallbackReason | None]:
        """Return (allowed, fallback_reason) before attempting an LLM call."""
        if self.rate_limited:
            return False, "http_429"
        if self.calls_made >= self.max_calls:
            return False, "cycle_cap"
        if self.calls_by_agent.get(agent_slug, 0) >= self.max_per_agent:
            return False, self.last_error_by_agent.get(agent_slug, "agent_cap")
        return True, None

    def record_call(self, agent_slug: str) -> None:
        """Record one LLM generation attempt for ``agent_slug``."""
        self.calls_made += 1
        self.calls_by_agent[agent_slug] = self.calls_by_agent.get(agent_slug, 0) + 1

    def record_failure(self, agent_slug: str, reason: FallbackReason) -> None:
        """Remember the root-cause provider failure for ``agent_slug`` in this cycle."""
        self.last_error_by_agent[agent_slug] = reason

    def trip_rate_limit(self) -> None:
        """Disable LLM calls for the rest of this cycle after an HTTP 429."""
        self.rate_limited = True


def begin_cycle(max_calls: int | None = None) -> CycleBudget:
    """Start a fresh per-cycle LLM budget used by default inside ``evaluate``."""
    global _ACTIVE_BUDGET
    _ACTIVE_BUDGET = CycleBudget.from_env(max_calls=max_calls)
    return _ACTIVE_BUDGET


def end_cycle() -> None:
    """Clear the active per-cycle LLM budget."""
    global _ACTIVE_BUDGET
    _ACTIVE_BUDGET = None


@contextmanager
def cycle_budget(max_calls: int | None = None) -> Iterator[CycleBudget]:
    """Context manager scoping a ``CycleBudget`` to one Arena forward cycle."""
    global _ACTIVE_BUDGET
    previous = _ACTIVE_BUDGET
    current = CycleBudget.from_env(max_calls=max_calls)
    _ACTIVE_BUDGET = current
    try:
        yield current
    finally:
        _ACTIVE_BUDGET = previous


def reset_model_cache() -> None:
    """Clear the cached auto-selected Gemini model (used in tests)."""
    _GEMINI_MODEL_CACHE.clear()
    _GEMINI_MODELS_LIST_CACHE.clear()
    _GEMINI_SKIPPED_MODELS.clear()


def _key_fingerprint(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()


TRADE_KEYS = ("side", "entry", "stop", "targets")


def with_proposed_trade(snapshot: dict[str, Any] | None,
                        candidate: dict[str, Any] | None) -> dict[str, Any]:
    """Snapshot plus the trade being judged, so the model knows LONG vs SHORT.

    Without `proposed_trade` the model saw only market data and judged every setup as a
    long (bug found 2026-12-14: 16 of 17 AI-rejected shorts cited missing bullish momentum).
    """
    out = dict(snapshot or {})
    cand = candidate if isinstance(candidate, dict) else {}
    trade = {k: cand.get(k) for k in TRADE_KEYS if cand.get(k) is not None}
    if isinstance(trade.get("side"), str):
        trade["side"] = trade["side"].upper()
    if trade:
        out["proposed_trade"] = trade
    return out


def _system_prompt(agent_slug: str) -> str:
    persona = PERSONAS.get(agent_slug, DEFAULT_PERSONA)
    return (
        f"Persona: {persona}\n"
        "You will receive a single JSON market snapshot from CoinGecko/PerpTail. Its "
        "`proposed_trade` object is the setup you are judging: `side` is LONG or SHORT, "
        "with its entry, stop and targets.\n"
        'Respond with JSON ONLY (no markdown, no extra keys): '
        '{"decision":"APPROVE"|"REJECT"|"REDUCE_SIZE","rationale":"..."}\n'
        "Rules:\n"
        "- Judge the trade in its own direction: for a SHORT, bearish trend and momentum "
        "SUPPORT the trade and bullish signals argue against it; for a LONG, the reverse.\n"
        "- Name the side (long or short) you are judging in the rationale.\n"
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
    *,
    reason: FallbackReason = "error",
) -> dict[str, Any]:
    return {
        "decision": "APPROVE",
        "rationale": _deterministic_rationale(agent_slug, candidate, snapshot),
        "model": None,
        "fallback": True,
        "fallback_reason": reason,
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


def _gemini_flash_rank(model_id: str) -> tuple[Any, ...]:
    """Sort key picking the newest general-purpose Gemini Flash model."""
    lower = model_id.lower()
    match = _GEMINI_VERSION_RE.match(lower)
    major = int(match.group(1)) if match else 0
    minor = int(match.group(2)) if match and match.group(2) is not None else 0
    if "exp" in lower:
        stability = 0
    elif "preview" in lower:
        stability = 1
    else:
        stability = 2
    is_not_lite = 0 if ("lite" in lower or "-8b" in lower) else 1
    is_canonical = 1 if _GEMINI_CANONICAL_FLASH_RE.fullmatch(lower) else 0
    tail = lower[match.end() :] if match else lower
    revisions = tuple(int(part) for part in _GEMINI_REVISION_RE.findall(tail))
    return (major, minor, stability, is_not_lite, is_canonical, revisions, lower)


def rank_gemini_flash_models(models: list[Any]) -> list[str]:
    """Return Flash models supporting ``generateContent``, sorted newest-first."""
    candidates: list[str] = []
    seen: set[str] = set()
    for item in models:
        if not isinstance(item, dict):
            continue
        methods = item.get("supportedGenerationMethods")
        if not isinstance(methods, list) or "generateContent" not in methods:
            continue
        raw_name = item.get("name")
        if not isinstance(raw_name, str):
            continue
        model_id = raw_name.removeprefix("models/").strip()
        lower = model_id.lower()
        if not lower.startswith("gemini-") or "flash" not in lower:
            continue
        if any(bad in lower for bad in _GEMINI_EXCLUDED_SUBSTRINGS):
            continue
        if model_id not in seen:
            seen.add(model_id)
            candidates.append(model_id)
    candidates.sort(key=_gemini_flash_rank, reverse=True)
    return candidates


def pick_gemini_flash_model(models: list[Any]) -> str | None:
    """Choose the newest Flash model supporting ``generateContent`` from ListModels items."""
    ranked = rank_gemini_flash_models(models)
    return ranked[0] if ranked else None


def _status_to_reason(status: int | None) -> FallbackReason:
    if status == 503:
        return "http_503"
    if status == 429:
        return "http_429"
    return "error"


def _resolve_gemini_model(
    api_key: str,
    http: httpx.Client,
    budget: CycleBudget | None,
) -> tuple[str | None, bool, FallbackReason | None]:
    """Return ``(model_id, is_auto, error_reason)`` from override or cached ``ListModels``."""
    explicit = explicit_model()
    if explicit:
        return explicit, False, None

    fingerprint = _key_fingerprint(api_key)
    cached = _GEMINI_MODEL_CACHE.get(fingerprint)
    if cached:
        return cached, True, None

    ranked = _GEMINI_MODELS_LIST_CACHE.get(fingerprint)
    if ranked is None:
        headers = {"x-goog-api-key": api_key}
        collected: list[Any] = []
        page_token: str | None = None
        for _ in range(GEMINI_MAX_LIST_PAGES):
            params: dict[str, Any] = {"pageSize": 100}
            if page_token:
                params["pageToken"] = page_token
            response = http.get(
                GEMINI_MODELS_URL,
                headers=headers,
                params=params,
                timeout=TIMEOUT_SECONDS,
            )
            if response.status_code == 429:
                if budget is not None:
                    budget.trip_rate_limit()
                logger.warning("Arena Gemini ListModels HTTP 429; falling back for rest of cycle")
                return None, True, "http_429"
            if response.status_code != 200:
                logger.warning("Arena Gemini ListModels HTTP %s", response.status_code)
                return None, True, _status_to_reason(response.status_code)
            payload = response.json()
            if isinstance(payload, dict) and isinstance(payload.get("models"), list):
                collected.extend(payload["models"])
            page_token = payload.get("nextPageToken") if isinstance(payload, dict) else None
            if not isinstance(page_token, str) or not page_token:
                break

        ranked = rank_gemini_flash_models(collected)
        if not ranked:
            logger.warning("Arena Gemini ListModels returned no supported flash model")
            return None, True, "error"
        _GEMINI_MODELS_LIST_CACHE[fingerprint] = ranked

    skipped = _GEMINI_SKIPPED_MODELS.get(fingerprint, set())
    chosen = next((m for m in ranked if m not in skipped), ranked[0])
    _GEMINI_MODEL_CACHE[fingerprint] = chosen
    logger.info("Arena Gemini gate selected model: %s", chosen)
    return chosen, True, None


def _mark_auto_model_unhealthy(api_key: str, model: str) -> None:
    """Evict a failing auto-picked model so later cycles can try the next Flash candidate."""
    fingerprint = _key_fingerprint(api_key)
    if _GEMINI_MODEL_CACHE.get(fingerprint) == model:
        del _GEMINI_MODEL_CACHE[fingerprint]
    _GEMINI_SKIPPED_MODELS.setdefault(fingerprint, set()).add(model)


def _call_gemini(
    api_key: str,
    agent_slug: str,
    snapshot_json: str,
    http: httpx.Client,
    budget: CycleBudget | None,
) -> tuple[str | None, str | None, FallbackReason | None]:
    """Call Gemini through the shared client; return (raw_text, model, error_reason)."""
    model, is_auto, resolve_err = _resolve_gemini_model(api_key, http, budget)
    if not model:
        return None, None, resolve_err or "error"

    if budget is not None:
        budget.record_call(agent_slug)

    answer = generate(
        http, api_key, model, contents=snapshot_json, schema=GEMINI_RESPONSE_SCHEMA,
        system=_system_prompt(agent_slug), max_tokens=1024, label=f"Arena gate ({agent_slug})",
    )
    if answer.status == 429 and budget is not None:
        budget.trip_rate_limit()
        logger.warning("Arena Gemini HTTP 429; falling back for rest of cycle")
    if answer.text is None:
        if answer.reason == "timeout":
            reason: FallbackReason = "timeout"
        elif answer.status == 200:
            reason = "invalid_answer"
        else:
            reason = _status_to_reason(answer.status)
        if budget is not None and reason != "invalid_answer":
            budget.record_failure(agent_slug, reason)
        if is_auto and (answer.reason == "timeout" or answer.status in {404, 503}):
            _mark_auto_model_unhealthy(api_key, model)
        return None, None, reason
    return answer.text, model, None


def _call_anthropic(
    api_key: str,
    agent_slug: str,
    snapshot_json: str,
    http: httpx.Client,
    budget: CycleBudget | None,
) -> tuple[str | None, str | None, FallbackReason | None]:
    """Call the Anthropic Messages API; return (raw_text, model, error_reason)."""
    model = setting("ARENA_LLM_MODEL", "").strip() or DEFAULT_ANTHROPIC_MODEL
    if budget is not None:
        budget.record_call(agent_slug)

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
    response = http.post(
        ANTHROPIC_MESSAGES_URL,
        headers=headers,
        json=request_body,
        timeout=TIMEOUT_SECONDS,
    )
    if response.status_code == 429:
        if budget is not None:
            budget.trip_rate_limit()
            budget.record_failure(agent_slug, "http_429")
        logger.warning(
            "Arena Anthropic HTTP 429 for %s; falling back for rest of cycle",
            agent_slug,
        )
        return None, None, "http_429"
    if response.status_code != 200:
        reason = _status_to_reason(response.status_code)
        if budget is not None:
            budget.record_failure(agent_slug, reason)
        logger.warning("Arena rationale HTTP %s for %s", response.status_code, agent_slug)
        return None, None, reason

    return _extract_anthropic_text(response.json()), model, None


def _select_provider() -> tuple[Provider, str] | None:
    """Return ``(provider, api_key)`` in priority order: Gemini, then Anthropic."""
    gemini_key = setting("GEMINI_API_KEY", "").strip()
    if gemini_key:
        return "gemini", gemini_key
    anthropic_key = setting("ANTHROPIC_API_KEY", "").strip()
    if anthropic_key:
        return "anthropic", anthropic_key
    return None


def _validate_response(
    raw_text: str | None,
    model: str | None,
    agent_slug: str,
    snapshot: dict[str, Any],
) -> dict[str, Any] | None:
    """Parse JSON output and enforce schema, sentence limit, and number grounding."""
    if not raw_text or not model:
        logger.warning("Arena rationale empty response for %s", agent_slug)
        return None

    parsed = json.loads(raw_text)
    if not isinstance(parsed, dict) or set(parsed.keys()) != {"decision", "rationale"}:
        logger.warning("Arena rationale schema mismatch for %s", agent_slug)
        return None

    decision = parsed["decision"]
    rationale = parsed["rationale"]
    if (
        not isinstance(decision, str)
        or decision not in VALID_LLM_DECISIONS
        or not isinstance(rationale, str)
        or not rationale.strip()
    ):
        logger.warning("Arena rationale invalid values for %s", agent_slug)
        return None

    clean_rationale = " ".join(rationale.split())
    if _count_sentences(clean_rationale) > MAX_SENTENCES:
        logger.warning(
            "Arena rationale exceeded %d sentences for %s", MAX_SENTENCES, agent_slug
        )
        return None

    if not is_rationale_grounded(clean_rationale, snapshot):
        logger.warning("Arena rationale ungrounded number for %s; falling back", agent_slug)
        return None

    return {
        "decision": decision,
        "rationale": clean_rationale,
        "model": model,
        "fallback": False,
        "fallback_reason": None,
    }


def evaluate(
    agent_slug: str,
    candidate: dict[str, Any],
    snapshot: dict[str, Any],
    *,
    client: httpx.Client | None = None,
    budget: CycleBudget | None = None,
) -> dict[str, Any]:
    """Evaluate a candidate setup against a market snapshot using the AI persona gate.

    Returns ``{"decision", "rationale", "model", "fallback", "fallback_reason"}``. Never raises.
    """
    active_budget = budget if budget is not None else _ACTIVE_BUDGET
    try:
        selected = _select_provider()
        if selected is None:
            return _fallback(agent_slug, candidate, snapshot, reason="no_provider")

        if active_budget is not None:
            allowed, cap_reason = active_budget.can_call(agent_slug)
            if not allowed:
                logger.info(
                    "Arena AI gate skipped for %s (%s); using deterministic fallback",
                    agent_slug,
                    cap_reason,
                )
                return _fallback(
                    agent_slug, candidate, snapshot, reason=cap_reason or "agent_cap"
                )
        elif _max_calls_from_env() <= 0:
            logger.info(
                "Arena AI gate disabled (ARENA_LLM_MAX_CALLS_PER_CYCLE=0); using fallback"
            )
            return _fallback(agent_slug, candidate, snapshot, reason="cycle_cap")

        provider, api_key = selected
        gate_input = with_proposed_trade(snapshot, candidate)
        snapshot_json = json.dumps(
            gate_input, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        )

        if client is not None:
            raw_text, model, call_err = (
                _call_gemini(api_key, agent_slug, snapshot_json, client, active_budget)
                if provider == "gemini"
                else _call_anthropic(api_key, agent_slug, snapshot_json, client, active_budget)
            )
        else:
            with httpx.Client(timeout=TIMEOUT_SECONDS) as http:
                raw_text, model, call_err = (
                    _call_gemini(api_key, agent_slug, snapshot_json, http, active_budget)
                    if provider == "gemini"
                    else _call_anthropic(api_key, agent_slug, snapshot_json, http, active_budget)
                )

        if raw_text is None or model is None:
            return _fallback(agent_slug, candidate, snapshot, reason=call_err or "error")

        validated = _validate_response(raw_text, model, agent_slug, gate_input)
        if validated is not None:
            return validated
        return _fallback(agent_slug, candidate, snapshot, reason="invalid_answer")
    except httpx.TimeoutException:
        if active_budget is not None:
            active_budget.record_failure(agent_slug, "timeout")
        logger.warning("Arena rationale fallback (TimeoutException) for %s", agent_slug)
        return _fallback(agent_slug, candidate, snapshot, reason="timeout")
    except json.JSONDecodeError:
        logger.warning("Arena rationale fallback (JSONDecodeError) for %s", agent_slug)
        return _fallback(agent_slug, candidate, snapshot, reason="invalid_answer")
    except Exception as error:  # noqa: BLE001 — contract: never raise
        if active_budget is not None:
            active_budget.record_failure(agent_slug, "error")
        logger.warning("Arena rationale fallback (%s) for %s", type(error).__name__, agent_slug)
        return _fallback(agent_slug, candidate, snapshot, reason="error")
