"""Extract new trade setups (symbol, side, entries, stop, targets) from one message.

Rule-based, Vietnamese-first with English support. Prices are read as written; the
`k` shorthand ("51k5-52k6") and typo guards on stop/targets are handled here.
"""

import re
from dataclasses import dataclass, field

from .text import LEVELS, NUMBER, clean_text, extract_numbers, lower

_SIDE = r"long|short|sọc"
_MODIFIER = rf"{_SIDE}|gem|shitcoin|xổ(?:\s+số)?|limit|zo|spot"
_TICKER = r"(?=[a-z0-9]*[a-z])[a-z0-9]{2,15}"
_HEAD = re.compile(
    rf"\b(?:(?:{_MODIFIER})\s+)*(?P<symbol>{_TICKER})"
    rf"(?:\s+(?:{_MODIFIER}))*\s*(?:\(xổ số\)\s*)?[:;]|"
    rf"\b(?P<bare>{_TICKER})\s*(?:/\s*|\s+)(?={LEVELS}\b)"
)
_ENTRY = re.compile(rf"(?<![\w.]){LEVELS}")
_STOP = re.compile(r"\bsl\s*(?::|cái đỉnh|đỉnh)\s*")
_TARGET = re.compile(r"\btp\s*:\s*")
# "vào 1 dép" = put one portion in right away (market); the listed level is the DCA limit.
_NOW = re.compile(r"\b(?:now|zo|vào luôn|ở đây|vào (?:1|một) dép)\b")
_NOW_REFERENCE = re.compile(rf"{_NOW.pattern}\s*\(\s*(?P<price>{NUMBER})\s*\)")
_SKIP = set(_MODIFIER.split("|")) | {
    "entry", "sl", "tp", "vùng", "nhịp", "nay", "giá", "giờ", "đây", "mua", "cỡ",
    "râu", "setup", "lại", "ae", "now", "múc", "dò", "vào", "rải", "hồi",
    "mới", "phản", "ứng", "số", "đoạn", "view", "roadmap", "tiếp", "all", "sáng",
    "be", "set", "up", "tin", "chơi", "biên", "chỉnh", "mồm", "risk",
    "ok", "thui", "thôi", "nhé", "còn", "cho", "dca", "dép", "dep",
    "buy", "sell", "stop", "loss", "take", "profit", "target", "targets", "market",
    "signal", "the", "and", "this", "lev", "leverage", "usdt",
}


@dataclass(frozen=True)
class SetupContext:
    """Symbol (and side) taken from a message this one replies to."""

    symbol: str | None = None
    side: str | None = None


@dataclass
class Setup:
    """One setup with prices as written by the poster."""

    symbol: str
    side: str  # LONG | SHORT
    entry_raw: list[float]
    sl_raw: float | None
    tp_raw: list[float]
    entry_now: bool = False
    market: str = "unknown"
    flags: list[str] = field(default_factory=list)
    now_reference: float | None = None
    leverage: float | None = None

    @property
    def entry_limits(self) -> list[float]:
        """Stated entries without the market reference price."""
        return self.entry_raw[1:] if self.now_reference is not None else self.entry_raw


def _ticker_before_price(prefix: str) -> tuple[str | None, str]:
    for match in reversed(list(_HEAD.finditer(prefix))):
        symbol = match["symbol"] or match["bare"]
        if symbol not in _SKIP and (
            _ENTRY.search(prefix[match.end():]) or _NOW.search(prefix[match.end():])
        ):
            return symbol.upper(), prefix[match.end():]
    # Some posts place the ticker deep in a sentence, before the price.
    range_match = next((match for match in _ENTRY.finditer(prefix)
                        if len(extract_numbers(match[0])) > 1), None)
    before = prefix[:range_match.start()] if range_match else _ENTRY.split(prefix, maxsplit=1)[0]
    first = re.match(rf"({_TICKER})\b", before)
    if first and first[0] not in _SKIP and re.search(
        r"\b(?:ae|vào|kéo|now)\b", before[first.end():]
    ):
        return first[0].upper(), prefix[first.end():]
    tokens = list(re.finditer(rf"\b{_TICKER}\b", before))
    for token in reversed(tokens):
        if token[0] not in _SKIP and (
            re.search(r"\b(?:long|short|sọc|limit|gem|shitcoin)\b", before)
            or token.end() == len(before.rstrip(" \n:/;"))
            or range_match is not None
        ):
            return token[0].upper(), prefix[token.end():]
    return None, prefix


def _level_after(text: str, label: re.Match[str]) -> list[float]:
    value = re.match(rf"(?:vùng\s+)?\(?({LEVELS})(?!\w)", text[label.end():])
    return extract_numbers(value[1]) if value else []


# Slang for entering part of the position right away: "lót dép", "ở đây 1 dép", "vào 1 dép".
# The levels after it ("5.5-5.7 tiếp", "dca 6") are the DCA limits for the rest of the size.
_PORTION_NOW = re.compile(r"\b(?:lót|vào|ở đây|đây)?\s*(?:(?:1|một)\s+)?dép\b(?:\s+trước)?")
_LABEL_AT = re.compile(r"\b(sl|tp)\s+(?:ở|tại|là)\s+")
_REENTRY = re.compile(r"\b(?:t|tôi|mình)?\s*(?:sẽ\s+)?(?:làm|vào|lên)\s+lại\s+")
_LEVERAGE = re.compile(r"(?:\blev(?:erage)?\s*x?\s*(\d{1,3})\s*x?\b|(?<![\w.])(\d{1,3})\s*x\b)")


def _normalize_english(text: str) -> str:
    """Rewrite common English call formats into the colon style the rules read."""
    text = re.sub(r"\$(?=[a-z])", "", text)
    text = re.sub(r"\b([a-z0-9]{2,10}?)\s*/?\s*usdt(?:\.p)?\b", r"\1", text)
    text = re.sub(r"\b(?:stop\s*-?\s*loss|stoploss|stop)\b\s*[:=@]?\s*", "sl: ", text)
    text = re.sub(r"\bsl\b\s*[:=@]?\s*(?=[\d(])", "sl: ", text)
    # "tp1 186 tp2 190 tp3 195" -> "tp: 186-190-195"
    label = r"(?:tp\s*\d?|t\d)\s*[:=]?\s*"
    text = re.sub(
        rf"\b{label}{NUMBER}(?:[\s,/]+{label}{NUMBER})+",
        lambda m: "tp: " + "-".join(re.findall(rf"{label}({NUMBER})", m[0])),
        text,
    )
    text = re.sub(r"\b(?:take\s*-?\s*profits?|targets?|tps?)\b\s*[:=@]?\s*(?=[\d(])", "tp: ", text)
    text = re.sub(r"\b(?:entry|entries|enter|buy zone|buy|sell zone|sell|zone)\b\s*[:=@]?\s*"
                  r"(?=[\d(])", "", text)
    text = re.sub(r"\b(?:at market|market|cmp)\b", "now", text)
    text = re.sub(rf"(?<=tp: )({NUMBER})((?:,\s+{NUMBER})+)",
                  lambda m: "-".join(re.findall(NUMBER, m[0])), text)  # tp: 3300, 3400
    text = re.sub(r"(?<=\d)\s*/\s*(?=\d)", "-", text)  # 186/190/195 -> 186-190-195
    text = re.sub(rf"\b({_TICKER})\s+(long|short)\s+(?=[\d(]|now)", r"\1 \2: ", text)
    return re.sub(rf"\b(long|short)\s+({_TICKER})\s+(?=[\d(]|now)", r"\1 \2: ", text)


def _normalize_slang(text: str) -> str:
    """Rewrite entry slang into the plain forms the setup parser understands."""
    text = _PORTION_NOW.sub(" now ", text)
    text = _LABEL_AT.sub(lambda match: f"{match[1]}: ", text)
    text = _REENTRY.sub(" ", text)
    return _normalize_english(text)


def _correct_exit(price: float, entries: list[float], direction: int, kind: str,
                  flags: list[str]) -> float:
    """Repair a misplaced decimal point on a stop/target that sits on the wrong side."""
    edge = max(entries) if direction > 0 else min(entries)
    if direction * (price - edge) > 0:
        return price
    candidates = [
        price * factor for factor in (10, 0.1, 100, 0.01)
        if 0 < direction * (price * factor - edge) <= edge * 0.25
    ]
    flag = f"{kind}_typo_corrected" if candidates else "inconsistent_levels"
    if flag not in flags:
        flags.append(flag)
    return min(candidates, key=lambda c: abs(c - edge)) if candidates else price


def parse_setup(text: str, context: SetupContext | None = None) -> list[Setup]:
    """Parse each marked setup in a post, with optional reply context."""
    raw = lower(clean_text(text))
    leverage = None
    lev = _LEVERAGE.search(raw)
    if lev and not re.search(r"\btp\s*:?\s*x\d", raw):
        leverage = float(lev[1] or lev[2])
        raw = raw[:lev.start()] + " " + raw[lev.end():]
    text = _normalize_slang(raw)
    context = context or SetupContext()
    setups = []
    stops = list(_STOP.finditer(text))
    targets = list(_TARGET.finditer(text))
    if len(stops) > 1 or len(targets) > 1:
        # SL/TP also resemble ticker headers. Only split on actual call headers.
        lines = []
        start = 0
        for boundary in re.finditer(r"(?:\n|[;/])\s*", text):
            rest = text[boundary.end():]
            header = _HEAD.match(rest)
            if not header or (header["symbol"] or header["bare"]) in _SKIP:
                continue
            if _STOP.search(text[start:boundary.start()]) and _TARGET.search(
                text[start:boundary.start()]
            ):
                lines.append(text[start:boundary.start()])
                start = boundary.end()
        if lines:
            lines.append(text[start:])
            return [s for line in lines for s in parse_setup(line, context)]

    first_label = min((label.start() for label in stops + targets), default=len(text))
    prefix = text[:first_label].strip(" \n/:")
    symbol, entry_text = _ticker_before_price(prefix)
    implied_btc = False
    if not symbol and context.symbol is None and re.match(
        r"^(?:set\s*up\s+)?limit\s+(?:long|short|sọc)\s*:", prefix
    ):
        # These posts omit the asset. "k" prices (e.g. 51k5-52k6) are taken as BTC.
        levels = extract_numbers(prefix.split(":", 1)[1])
        if not (re.search(r"\d\s*k", prefix) and levels and min(levels) >= 10_000):
            return []
        symbol, entry_text, implied_btc = "BTC", prefix.split(":", 1)[1], True
    if not symbol and context.symbol:
        symbol, entry_text = context.symbol, prefix
    if not symbol or re.match(r"^(?:chỉnh lại|sửa entry)\b", prefix):
        return []
    entry_text = re.sub(r"\bvào (?:1|một) dép\b", " ", entry_text)
    entry = _ENTRY.search(entry_text)
    if entry and len(extract_numbers(entry[0])) == 1:
        entry = next((m for m in _ENTRY.finditer(entry_text)
                      if len(extract_numbers(m[0])) > 1), entry)
    now_reference = _NOW_REFERENCE.search(entry_text)
    if now_reference:
        entry = _ENTRY.match(entry_text, now_reference.start("price"))
    explicit = list(re.finditer(rf"\b({_SIDE})\b", prefix))
    if first_label == len(text):
        # An entry-only post needs a compact call header, with an explicit side or colon.
        if not entry or not re.fullmatch(
            rf"(?:(?:{_MODIFIER})\s+)*{re.escape(symbol.lower())}"
            rf"(?:\s+(?:{_MODIFIER}))*\s*:?[\s(/]*(?:now\s*\(?\s*)?"
            rf"{LEVELS}\s*\)?\s*\$?", prefix
        ) or (not explicit and ":" not in prefix):
            return []
    elif not (stops and targets) and not explicit and not context.side:
        return []

    entries = extract_numbers(entry[0]) if entry else []
    is_now = bool(_NOW.search(prefix))
    if not entries and not is_now:
        return []
    stop = _level_after(text, stops[0]) if stops else []
    target = _level_after(text, targets[0]) if targets else []
    # BTC-style shorthand may omit k on entire fields while keeping it on others.
    if any(v >= 1000 for v in entries + stop + target) and re.search(r"\d+k", text):
        entries, stop, target = (
            [v * 1000 if 0 < v < 100 else v for v in levels]
            for levels in (entries, stop, target)
        )
    flags = ["implied_symbol"] if implied_btc else []
    limits = entries[1:] if now_reference else entries
    if explicit:
        side = "LONG" if explicit[-1][0] == "long" else "SHORT"
    elif limits and stop and target:
        midpoint = (min(limits) + max(limits)) / 2
        if max(target) > midpoint > stop[0]:
            side = "LONG"
        elif min(target) < midpoint < stop[0]:
            side = "SHORT"
        else:
            return []
    elif is_now and not limits and stop and target and stop[0] < min(target):
        side = "LONG"
    elif is_now and not limits and stop and target and stop[0] > max(target):
        side = "SHORT"
    elif context.side and stop and target:
        side = context.side
    else:
        return []
    market = "spot" if re.search(r"\b(?:spot|gem|xổ)\b", prefix) else "unknown"
    if re.search(r"\b(?:ft|futures|perp)\b", prefix):
        market = "futures"
    if context.side and not explicit:
        side = context.side
    stop_value = stop[0] if stop else None
    # Typo guard: a stop/target on the wrong side of the entries is often a misplaced decimal.
    if limits:
        direction = 1 if side == "LONG" else -1
        if stop_value is not None:
            stop_value = _correct_exit(stop_value, limits, -direction, "sl", flags)
        target = [_correct_exit(t, limits, direction, "tp", flags) for t in target]
    setups.append(Setup(symbol, side, entries, stop_value, target, is_now, market,
                        flags=flags, now_reference=entries[0] if now_reference else None,
                        leverage=leverage))
    return setups
