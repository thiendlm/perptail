"""One import request: bytes or pasted text in, confirmable rows out. Nothing is stored."""

from typing import Any

from .ai import Gate
from .normalize import normalize
from .telegram import (
    Chat,
    ImportFormatError,
    chat_messages,
    load_export,
    parse_pasted,
    parse_timezone,
    sender_counts,
)

MAX_UPLOAD_BYTES = 20_000_000
MAX_PASTED_CHARS = 400_000


def run_import(data: bytes | None, text: str | None, timezone: str | None,
               chat_id: str | None, sender_id: str | None, gate: Gate | None) -> dict[str, Any]:
    """Return `{rows, stats, chats, senders, chat_id}`; raises ImportFormatError on bad input."""
    zone = parse_timezone(timezone)
    if data is not None:
        if len(data) > MAX_UPLOAD_BYTES:
            raise ImportFormatError(f"file too large (max {MAX_UPLOAD_BYTES // 1_000_000} MB)")
        chats = load_export(data)
        listing = [{"chat_id": c.chat_id, "name": c.name, "messages": len(c.messages)}
                   for c in chats]
        chat = _pick(chats, chat_id)
        if chat is None:
            return {"rows": [], "stats": _empty_stats(), "chats": listing, "senders": [],
                    "chat_id": None, "needs_chat": True}
        senders = sender_counts(chat)
        messages = chat_messages(chat, zone, sender_id)
        result = normalize(messages, gate=gate)
        return {"rows": result.rows, "stats": result.stats, "chats": listing,
                "senders": [{"sender_id": k, "name": n, "messages": c} for k, n, c in senders]
                if len(senders) > 1 else [], "chat_id": chat.chat_id, "needs_chat": False}
    if text and text.strip():
        if len(text) > MAX_PASTED_CHARS:
            raise ImportFormatError(f"pasted text too long (max {MAX_PASTED_CHARS} characters)")
        result = normalize(parse_pasted(text, zone), gate=gate)
        return {"rows": result.rows, "stats": result.stats, "chats": [], "senders": [],
                "chat_id": None, "needs_chat": False}
    raise ImportFormatError("send a Telegram result.json file or paste the messages")


def _pick(chats: list[Chat], chat_id: str | None) -> Chat | None:
    if chat_id is not None:
        for chat in chats:
            if chat.chat_id == chat_id:
                return chat
        raise ImportFormatError("that chat is not in the export")
    return chats[0] if len(chats) == 1 else None


def _empty_stats() -> dict[str, Any]:
    return {"messages": 0, "signals_rules": 0, "signals_ai": 0, "unparsed": 0,
            "updates_linked": 0, "updates_orphan": 0, "ai_calls": 0, "ai_enabled": False,
            "truncated": False, "rows": 0, "low_confidence": 0}
