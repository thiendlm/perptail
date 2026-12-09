"""Optional AI gate: ask Gemini (free tier) to read a message the rules could not parse.

Only used when GEMINI_API_KEY is set and the user did not turn it off. The model sees one
message text (never names or ids) and must answer with a strict JSON object; anything that
does not validate is dropped. Results are marked `source: "ai"` with lower confidence.
"""

import json
import logging
from typing import Any, Literal, Protocol

import httpx
from pydantic import BaseModel, ValidationError, field_validator

from perptail.config import setting

from .text import extract_numbers

log = logging.getLogger(__name__)

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
# gemini-2.0-flash was retired (HTTP 404), which silently disabled the gate.
DEFAULT_MODEL = "gemini-3-flash-preview"

PROMPT = (
    "You read one chat message from a crypto trading channel. Decide whether it announces a "
    "NEW perpetual-futures trade signal. Copy numbers exactly as written; never invent a "
    "value. If the message is not a new signal (a result, a chat reply, an update, a "
    "question) answer is_signal=false. Prices written like 51k5 mean 51500. Side is 'long' "
    "or 'short' (Vietnamese 'sọc' = short). entries are limit prices; entry_now=true if the "
    "author enters at market now. Message:\n\n"
)

SCHEMA: dict[str, Any] = {
    "type": "OBJECT",
    "properties": {
        "is_signal": {"type": "BOOLEAN"},
        "symbol": {"type": "STRING"},
        "side": {"type": "STRING", "enum": ["long", "short"]},
        "entries": {"type": "ARRAY", "items": {"type": "NUMBER"}},
        "entry_now": {"type": "BOOLEAN"},
        "stop": {"type": "NUMBER"},
        "targets": {"type": "ARRAY", "items": {"type": "NUMBER"}},
    },
    "required": ["is_signal"],
}


class AiSignal(BaseModel):
    """The only shape we accept back from the model."""

    is_signal: bool
    symbol: str | None = None
    side: Literal["long", "short"] | None = None
    entries: list[float] = []
    entry_now: bool = False
    stop: float | None = None
    targets: list[float] = []

    model_config = {"extra": "forbid"}

    @field_validator("symbol")
    @classmethod
    def _symbol(cls, value: str | None) -> str | None:
        if value is None:
            return None
        clean = value.strip().upper().removesuffix("USDT").removesuffix("/")
        return clean if clean.isalnum() and 2 <= len(clean) <= 15 else None


class Gate(Protocol):
    """Anything that can read one message (real Gemini client or a test fake)."""

    def parse(self, text: str) -> AiSignal | None: ...


class GeminiGate:
    """Call the Gemini REST API with a response schema. Key goes in a header, not the URL."""

    def __init__(self, api_key: str, client: httpx.Client | None = None,
                 model: str | None = None) -> None:
        self._key = api_key
        self._client = client or httpx.Client(timeout=30)
        self._model = model or _configured_model()

    def parse(self, text: str) -> AiSignal | None:
        config: dict[str, Any] = {"temperature": 0, "responseMimeType": "application/json",
                                  "responseSchema": SCHEMA}
        if self._model.startswith("gemini-3"):
            # Extraction needs no reasoning: default thinking took ~50 s, minimal 3-6 s.
            config["thinkingConfig"] = {"thinkingLevel": "minimal"}
        body = {"contents": [{"parts": [{"text": PROMPT + text[:1500]}]}],
                "generationConfig": config}
        try:
            response = self._client.post(GEMINI_URL.format(model=self._model), json=body,
                                         headers={"x-goog-api-key": self._key})
            response.raise_for_status()
            raw = _answer_text(response.json())
            return AiSignal.model_validate(json.loads(raw))
        except httpx.HTTPStatusError as error:
            log.warning("AI gate: HTTP %s from model %s", error.response.status_code, self._model)
        except httpx.HTTPError as error:
            log.warning("AI gate: request failed (%s)", type(error).__name__)
        except (KeyError, IndexError, TypeError, ValueError, ValidationError) as error:
            log.warning("AI gate: unusable answer (%s)", type(error).__name__)
        return None


def _configured_model() -> str:
    """GEMINI_MODEL, else ARENA_LLM_MODEL when it names a Gemini model, else the default."""
    explicit = setting("GEMINI_MODEL")
    if explicit:
        return explicit
    arena = setting("ARENA_LLM_MODEL")
    return arena if arena.startswith("gemini") else DEFAULT_MODEL


def _answer_text(payload: dict[str, Any]) -> str:
    """Join the text parts of the first candidate (skips thought/signature-only parts)."""
    parts = payload["candidates"][0]["content"]["parts"]
    return "".join(p["text"] for p in parts if isinstance(p.get("text"), str)
                   and not p.get("thought"))


def ungrounded_numbers(result: AiSignal, text: str) -> list[float]:
    """Numbers the model returned that do not appear in the message (prices must be copied)."""
    seen = extract_numbers(text)
    wanted = [*result.entries, *([result.stop] if result.stop is not None else []),
              *result.targets]
    return [n for n in wanted if not any(abs(n - v) <= 1e-9 * max(1.0, abs(v)) for v in seen)]


def gate_from_env() -> Gate | None:
    """A Gemini gate when GEMINI_API_KEY is set, else None (the AI step is skipped)."""
    key = setting("GEMINI_API_KEY")
    return GeminiGate(key) if key else None
