"""Normalize message text and read price notation (rule-based, Vietnamese + English)."""

import re
import unicodedata

NUMBER = r"\d+(?:[.,]\d+)?(?:[kK](?:\d+)?)?"
LEVELS = rf"{NUMBER}(?:\s*[.)]?\s*[-~]\s*\(?\s*{NUMBER})*"


def lower(text: str) -> str:
    """Lowercase text while keeping Vietnamese accents."""
    return unicodedata.normalize("NFC", text).casefold()


def clean_text(text: str) -> str:
    """Normalize unicode, dashes and zero-width characters."""
    text = unicodedata.normalize("NFKC", text).translate(
        str.maketrans({"–": "-", "—": "-", "−": "-", "​": None})
    )
    return text.strip()


def number(token: str) -> float:
    """Read decimal commas and shorthand such as 80k3 (= 80300)."""
    whole, separator, fraction = token.lower().replace(",", ".").partition("k")
    if separator:
        return (float(whole) + (float("0." + fraction) if fraction else 0)) * 1000
    return float(whole)


def extract_numbers(text: str) -> list[float]:
    """Read prices in order; a k suffix on one number of a range applies to all of it."""
    text = clean_text(text)
    values = []
    for group in re.findall(rf"(?<![\w]){LEVELS}", text):
        tokens = re.findall(NUMBER, group)
        shared_k = any("k" in token.lower() for token in tokens)
        values.extend(
            number(token) * (1000 if shared_k and "k" not in token.lower() else 1)
            for token in tokens
        )
    return values
