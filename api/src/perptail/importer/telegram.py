"""Read a Telegram Desktop `result.json` export, or pasted text, into plain messages.

Only what the audit needs is kept: id, UTC time, text, reply id and an `edited` flag. Photos,
stickers, forwards and service messages are ignored. Nothing is written to disk.
"""

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone, tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

MAX_MESSAGES = 100_000


class ImportFormatError(ValueError):
    """The upload is not something we can read (message is safe to show the user)."""


@dataclass(frozen=True)
class Message:
    """One chat message. `sender` is used only for the optional sender filter."""

    msg_id: int
    posted_at: datetime | None  # timezone-aware UTC, None when unknown
    text: str
    reply_to: int | None = None
    edited: bool = False
    sender: str | None = None


@dataclass(frozen=True)
class Chat:
    """A chat inside the export (name is shown only so the user can pick one)."""

    chat_id: str
    name: str
    messages: list[dict[str, Any]]


def parse_timezone(value: str | None) -> tzinfo:
    """Accept an IANA name ("Asia/Ho_Chi_Minh") or an offset ("UTC+7", "+07:00")."""
    if not value or value.strip().upper() in {"UTC", "Z"}:
        return UTC
    text = value.strip()
    match = re.fullmatch(r"(?:UTC|GMT)?\s*([+-])(\d{1,2})(?::?(\d{2}))?", text, re.I)
    if match:
        offset = timedelta(hours=int(match[2]), minutes=int(match[3] or 0))
        if offset > timedelta(hours=14):
            raise ImportFormatError(f"timezone offset out of range: {value}")
        return timezone(-offset if match[1] == "-" else offset)
    try:
        return ZoneInfo(text)
    except (ZoneInfoNotFoundError, ValueError):
        raise ImportFormatError(f"unknown timezone: {value}") from None


def flatten_text(value: Any) -> str:
    """Telegram stores text as a string or a list of strings and entity objects."""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts = []
        for part in value:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict) and isinstance(part.get("text"), str):
                parts.append(part["text"])
        return "".join(parts)
    return ""


def _message_time(raw: dict[str, Any], zone: tzinfo) -> datetime | None:
    unix = raw.get("date_unixtime")
    try:
        if unix is not None:
            return datetime.fromtimestamp(int(unix), UTC)
        date = raw.get("date")
        if isinstance(date, str):
            parsed = datetime.fromisoformat(date)
            return (parsed if parsed.tzinfo else parsed.replace(tzinfo=zone)).astimezone(UTC)
    except (ValueError, OverflowError, OSError):
        return None
    return None


def load_export(data: bytes) -> list[Chat]:
    """Parse the JSON and return every chat found (one for a single-chat export)."""
    try:
        document = json.loads(data)
    except (ValueError, UnicodeDecodeError):
        raise ImportFormatError("this file is not valid JSON; export the chat as JSON") from None
    if not isinstance(document, dict):
        raise ImportFormatError("unexpected JSON: expected a Telegram Desktop export object")
    if isinstance(document.get("messages"), list):
        return [Chat(str(document.get("id", "0")), str(document.get("name") or "Chat"),
                     document["messages"])]
    chats = document.get("chats")
    listing = chats.get("list") if isinstance(chats, dict) else None
    if not isinstance(listing, list):
        raise ImportFormatError("no messages found: is this a Telegram Desktop result.json?")
    found = [Chat(str(chat.get("id", index)), str(chat.get("name") or f"Chat {index + 1}"),
                  chat["messages"])
             for index, chat in enumerate(listing)
             if isinstance(chat, dict) and isinstance(chat.get("messages"), list)]
    if not found:
        raise ImportFormatError("no chats with messages in this export")
    return found


def sender_counts(chat: Chat) -> list[tuple[str, str, int]]:
    """(sender key, display name, text-message count) so the user can keep one sender."""
    counts: dict[str, list[Any]] = {}
    for raw in chat.messages:
        if isinstance(raw, dict) and raw.get("type") == "message" and flatten_text(raw.get("text")):
            key = str(raw.get("from_id") or raw.get("from") or "")
            entry = counts.setdefault(key, [str(raw.get("from") or "Unknown"), 0])
            entry[1] += 1
    return sorted(((key, name, n) for key, (name, n) in counts.items()), key=lambda x: -x[2])


def chat_messages(chat: Chat, zone: tzinfo, sender: str | None = None) -> list[Message]:
    """Text messages of one chat (optionally from one sender), oldest first."""
    out = []
    for raw in chat.messages[:MAX_MESSAGES]:
        if not isinstance(raw, dict) or raw.get("type") != "message":
            continue
        text = flatten_text(raw.get("text")).strip()
        msg_id = raw.get("id")
        if not text or not isinstance(msg_id, int):
            continue
        key = str(raw.get("from_id") or raw.get("from") or "")
        if sender is not None and key != sender:
            continue
        reply = raw.get("reply_to_message_id")
        out.append(Message(msg_id, _message_time(raw, zone), text,
                           reply if isinstance(reply, int) else None,
                           bool(raw.get("edited") or raw.get("edited_unixtime")), key))
    out.sort(key=lambda m: (m.posted_at or datetime.min.replace(tzinfo=UTC), m.msg_id))
    return out


_STAMP = (r"(?:(?P<iso>\d{4}-\d{2}-\d{2})[T ](?P<t1>\d{1,2}:\d{2}(?::\d{2})?)\s*(?:Z|UTC)?|"
          r"(?P<d>\d{1,2})[./](?P<m>\d{1,2})[./](?P<y>\d{4}),?\s+(?P<t2>\d{1,2}:\d{2}(?::\d{2})?))")
_HEADER = re.compile(rf"^(?:[^\[\n]{{0,80}},\s*)?\[?{_STAMP}\]?\s*:?\s*(?P<rest>.*)$")


def _stamp(match: re.Match[str], zone: tzinfo) -> datetime | None:
    try:
        if match["iso"]:
            year, month, day = (int(x) for x in match["iso"].split("-"))
            clock = match["t1"]
        else:
            year, month, day, clock = int(match["y"]), int(match["m"]), int(match["d"]), match["t2"]
        parts = [int(x) for x in clock.split(":")]
        return datetime(year, month, day, *parts, tzinfo=zone).astimezone(UTC)
    except ValueError:
        return None


def parse_pasted(text: str, zone: tzinfo) -> list[Message]:
    """Split pasted text into messages: a stamp line starts one, blank lines separate them."""
    messages: list[Message] = []
    lines: list[str] = []
    posted: datetime | None = None

    def flush() -> None:
        nonlocal lines, posted
        body = "\n".join(lines).strip()
        if body:
            messages.append(Message(len(messages) + 1, posted, body))
        lines, posted = [], None

    for line in text.splitlines():
        header = _HEADER.match(line.strip())
        if header and _stamp(header, zone):
            flush()
            posted = _stamp(header, zone)
            if header["rest"]:
                lines.append(header["rest"])
        elif not line.strip():
            flush()
        else:
            lines.append(line)
    flush()
    return messages
