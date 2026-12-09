"""One Gemini REST client shared by the Audit import gate and the Arena AI gate.

Same model resolution, minimal thinking (default thinking took ~50 s and timed out at 15 s),
a 30 s timeout, thought parts skipped, and a logged reason whenever a call yields nothing.
The key travels in a header and is never logged; message text is never logged.
"""

import logging
from dataclasses import dataclass
from typing import Any

import httpx

from perptail.config import setting

log = logging.getLogger(__name__)

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
GENERATE_URL = API_BASE + "/models/{model}:generateContent"
# gemini-2.0-flash was retired (HTTP 404), which silently disabled the gates.
DEFAULT_MODEL = "gemini-3-flash-preview"
TIMEOUT_SECONDS = 30.0


def explicit_model() -> str | None:
    """GEMINI_MODEL, else ARENA_LLM_MODEL when it names a Gemini model, else None."""
    chosen = setting("GEMINI_MODEL").strip()
    if not chosen:
        arena = setting("ARENA_LLM_MODEL").strip()
        chosen = arena if arena.removeprefix("models/").startswith("gemini") else ""
    return chosen.removeprefix("models/") or None


def configured_model() -> str:
    """The model to use when nothing else (such as Arena's ListModels pick) decides."""
    return explicit_model() or DEFAULT_MODEL


def thinking_config(model: str) -> dict[str, Any] | None:
    """Extraction and short rationales need no reasoning: ask for the least thinking."""
    name = model.lower()
    if name.startswith("gemini-3"):
        return {"thinkingLevel": "minimal"}
    if name.startswith("gemini-2.5"):
        return {"thinkingBudget": 0}
    return None


def answer_text(payload: Any) -> str | None:
    """Join the non-thought text parts of the first candidate."""
    try:
        parts = payload["candidates"][0]["content"]["parts"]
    except (KeyError, IndexError, TypeError):
        return None
    if not isinstance(parts, list):
        return None
    texts = [p["text"] for p in parts if isinstance(p, dict)
             and isinstance(p.get("text"), str) and not p.get("thought")]
    return "\n".join(texts).strip() or None


@dataclass
class GeminiAnswer:
    """The text of an answer, or None plus a short reason (also logged)."""

    text: str | None
    status: int | None = None
    reason: str | None = None


def generate(client: httpx.Client, api_key: str, model: str, *, contents: str,
             schema: dict[str, Any], system: str | None = None, max_tokens: int | None = None,
             label: str = "Gemini") -> GeminiAnswer:
    """One generateContent call with a strict JSON response schema. Never raises."""
    config: dict[str, Any] = {"temperature": 0.0, "responseMimeType": "application/json",
                              "responseSchema": schema}
    if max_tokens:
        config["maxOutputTokens"] = max_tokens
    thinking = thinking_config(model)
    if thinking:
        config["thinkingConfig"] = thinking
    body: dict[str, Any] = {"contents": [{"role": "user", "parts": [{"text": contents}]}],
                            "generationConfig": config}
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    try:
        response = client.post(GENERATE_URL.format(model=model), json=body,
                               headers={"x-goog-api-key": api_key,
                                        "content-type": "application/json"},
                               timeout=TIMEOUT_SECONDS)
    except httpx.TimeoutException:
        return _failed(label, model, None, "timeout")
    except httpx.HTTPError as error:
        return _failed(label, model, None, f"request failed ({type(error).__name__})")
    if response.status_code != 200:
        return _failed(label, model, response.status_code, f"HTTP {response.status_code}")
    try:
        text = answer_text(response.json())
    except ValueError:
        text = None
    if text is None:
        return _failed(label, model, 200, "empty or unreadable answer")
    return GeminiAnswer(text, 200)


def _failed(label: str, model: str, status: int | None, reason: str) -> GeminiAnswer:
    log.warning("%s: Gemini fallback, model %s: %s", label, model, reason)
    return GeminiAnswer(None, status, reason)
