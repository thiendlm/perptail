"""Canonical JSON and SHA-256 for Proof-of-Check, byte-identical to `web/lib/proofOfCheck.ts`.

The web side does `JSON.stringify` on key-sorted objects. Python's `json.dumps` differs from it
only in how numbers print (`1.0` vs `1`, `1e-07` vs `1e-7`, `NaN`), so numbers go through
`js_number` here, which follows the ECMAScript `Number::toString` rules. Keys are sorted by
code point (the web sorts by UTF-16 unit; same for the ASCII keys we use). `None` values stay
`null`; JS drops `undefined` keys, so never put one in a payload.
"""

from __future__ import annotations

import hashlib
import json
import math
from decimal import Decimal
from typing import Any


def js_number(value: float) -> str:
    """A float the way JavaScript prints it (shortest round-trip digits, ES rules)."""
    if math.isnan(value) or math.isinf(value):
        return "null"  # JSON.stringify turns NaN / Infinity into null
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    digits_tuple, exponent = Decimal(repr(abs(value))).as_tuple()[1:]
    digits = "".join(map(str, digits_tuple)).rstrip("0") or "0"
    exponent += len("".join(map(str, digits_tuple))) - len(digits)  # value = digits * 10**exponent
    k = len(digits)
    n = k + exponent  # decimal point position
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        text = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
        text = f"{mantissa}e{'+' if e >= 0 else '-'}{abs(e)}"
    return sign + text


def _encode(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return js_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, dict):
        items = (f"{json.dumps(str(k), ensure_ascii=False)}:{_encode(value[k])}"
                 for k in sorted(value, key=str))
        return "{" + ",".join(items) + "}"
    if isinstance(value, list | tuple):
        return "[" + ",".join(_encode(v) for v in value) + "]"
    raise TypeError(f"cannot canonicalise {type(value).__name__}")


def canonical_json(payload: Any) -> str:
    """Sorted keys, no whitespace, non-ASCII kept: same text as `canonicalizeJson` on the web."""
    return _encode(payload)


def sha256_hex(text: str) -> str:
    """Lowercase hex SHA-256 of the UTF-8 text."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def payload_hash(payload: Any) -> tuple[str, str]:
    """(canonical JSON, its SHA-256 hex) for a payload."""
    text = canonical_json(payload)
    return text, sha256_hex(text)
