"""Recognize trade-management phrases: partial close, move SL to entry, cancel, exit."""

import re
from dataclasses import dataclass

from .text import LEVELS, NUMBER, clean_text, extract_numbers, lower, number

# Rules run in order; earlier rules own overlapping phrases.
RULES = {
    "cancel": (
        r"\b(?:hủy|huỷ|tạm bỏ|bỏ qua|bỏ nhé|(?:k|ko|không) vào nữa|"
        r"(?:k|ko|không) chơi nữa|cancel(?:led|ed)?|invalidated?)\b"
    ),
    "stop_hit": r"\b(?:chạm sl|dính sl|hit sl|sl rồi|sl r|ăn sl|bú sl|quét sl|stopped out)\b",
    "exit": (
        r"\b(?:(?<!cash )out(?:\s+hòa)?|thoát|cắt nhé|cắt lỗ|chạy hết|té nha|té nhé|"
        r"end kèo|close (?:all|everything|now)|exit (?:now|all))\b"
    ),
    "take_profit_full": (
        r"\b(?:done(?: all)?|chốt (?:lãi )?(?:hết|sạch|full|toàn bộ)|full tp|"
        r"take (?:all )?profits? (?:all|full)|all tp)\b"
    ),
    "take_profit_partial": (
        r"\b(?:chốt\s+(?:tiếp\s+)?(?:bớt|(?:1|một) phần|phần lớn|\d+)|"
        r"chốt lãi bớt|xử lý(?: bớt)?|chốt nhé|cash out bớt|"
        r"(?:take|book|secure)\s+(?:some\s+)?(?:partial\s+)?profits?|partial(?:s| tp| close)?|"
        r"close\s+(?:half|\d+\s*%))\b"
    ),
    "move_sl_be": (
        r"\b(?:be|breakeven|break even|kéo (?:sl )?(?:về )?(?:entry|hoà|hòa)|"
        r"(?:dời|dời|đổi|move) (?:sl|stop)(?: về| to)? (?:entry|be|hòa|hoà|breakeven)|"
        r"sl (?:về|to) (?:entry|be|breakeven))\b"
    ),
    "move_sl": r"\b(?:(?:dời|đổi|sửa|kéo|chỉnh|move) (?:sl|stop)|sl mới|new sl)\b",
    "status": r"\b(?:là dựng|bú|húp|full mâm|bay lệnh|pass tp)\b|^tp\s",
}
_NEGATED = re.compile(r"\b(?:k|ko|không|chưa|đừng|not|don't|dont|no)\s+$")
_PCT = re.compile(rf"({NUMBER})(?:\s*[-~]\s*({NUMBER}))?\s*%")
_BROAD = re.compile(
    r"\b(?:các (?:lệnh|kèo|coin)|mấy lệnh|all (?:alt|các)|(?:lệnh|kèo|tp|be) all|"
    r"hủy hết limit|chốt lãi toàn bộ|all (?:trades|positions|signals))\b"
)


@dataclass
class UpdateAction:
    """A management action found in a message."""

    action: str
    price: float | None = None
    pct: float | None = None
    scope: str = "targets"  # targets | all_open | all_pending
    confidence: float = 0.9


def classify_update(text: str) -> list[UpdateAction]:
    """Read independent actions in source order, or a low-confidence 'status'."""
    text = lower(clean_text(text))
    text = text.replace("huỷ", "hủy").replace("hoà", "hòa")
    matches = []
    for action, pattern in RULES.items():
        for match in re.finditer(pattern, text):
            before = text[:match.start()]
            if (_NEGATED.search(before) and action != "cancel") or any(
                match.start() < previous.end() and previous.start() < match.end()
                for previous, _ in matches
            ):
                continue
            if action == "take_profit_partial" and match[0] == "xử lý" and (
                re.match(r"\s+dở\b", text[match.end():])
                or (re.search(r"\b(?:đã|vừa|lỗi|tại sao|để)\b[^.\n]*$", before)
                    and not re.search(r"\b(?:có thể|vui lòng|tùy ae)\b", before))
            ):
                continue
            if action == "exit" and re.search(r"^(?:quyết định|lý do|đã báo ae)\b", before):
                continue
            matches.append((match, action))
    actionable = [(m, a) for m, a in matches if a != "status"]
    if not actionable:
        return [UpdateAction("status", confidence=0.45 if matches else 0.2)]
    actions: list[UpdateAction] = []
    for match, action in sorted(actionable, key=lambda item: item[0].start()):
        if any(existing.action == action for existing in actions):
            continue
        scope = "targets"
        if _BROAD.search(text):
            scope = "all_pending" if action == "cancel" else "all_open"
        pct = None
        if action == "take_profit_partial":
            pct_match = _PCT.search(text)
            half = re.search(r"\bhalf\b", text)
            pct = 50.0 if match[0].startswith("xử lý") or half else (
                number(pct_match[1]) if pct_match else None)
        price = None
        if action == "move_sl":
            tail = _PCT.sub("", text[match.end():].split("\n")[0])
            value = re.search(rf"(?<![\w.]){LEVELS}(?![\w.])", tail)
            prices = extract_numbers(value[0]) if value else []
            price = prices[0] if prices else None
        actions.append(UpdateAction(action, price, pct, scope,
                                    0.65 if match[0] == "xử lý" else 0.9))
    return actions
