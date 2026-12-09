"""Optional AI gate: ask Gemini (free tier) to read a message the rules could not parse.

Only used when GEMINI_API_KEY is set and the user did not turn it off. The model sees one
message text (never names or ids) and must answer with a strict JSON object; anything that
does not validate is dropped. Results are marked `source: "ai"` with lower confidence.
"""

import json
from typing import Any, Literal, Protocol

import httpx
from pydantic import BaseModel, ValidationError, field_validator

from perptail.config import setting

GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemini-2.0-flash"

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
        self._client = client or httpx.Client(timeout=15)
        self._model = model or setting("GEMINI_MODEL", DEFAULT_MODEL)

    def parse(self, text: str) -> AiSignal | None:
        body = {
            "contents": [{"parts": [{"text": PROMPT + text[:1500]}]}],
            "generationConfig": {"temperature": 0, "responseMimeType": "application/json",
                                 "responseSchema": SCHEMA},
        }
        try:
            response = self._client.post(GEMINI_URL.format(model=self._model), json=body,
                                         headers={"x-goog-api-key": self._key})
            response.raise_for_status()
            raw = response.json()["candidates"][0]["content"]["parts"][0]["text"]
            return AiSignal.model_validate(json.loads(raw))
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError, ValidationError):
            return None


def gate_from_env() -> Gate | None:
    """A Gemini gate when GEMINI_API_KEY is set, else None (the AI step is skipped)."""
    key = setting("GEMINI_API_KEY")
    return GeminiGate(key) if key else None
