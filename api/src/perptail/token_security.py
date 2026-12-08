"""Solana token security from CoinGecko on-chain (GeckoTerminal) token info.

Steps:
1. Find the token's Solana mint: SOL -> wrapped SOL; a symbol known to CoinGecko -> its
   `platforms.solana` (coin detail); a symbol CoinGecko does not know -> the most relevant
   Solana pool from `/onchain/search/pools` whose base token has that symbol (flagged, it may
   be a copycat). A coin with no Solana mint (BTC, ETH...) is "not applicable".
2. Read `/onchain/networks/solana/tokens/{mint}/info`: gt_score, gt_verified,
   mint_authority, freeze_authority, is_honeypot, developer_holding_percentage, holders.
3. Turn it into checks (same shape as /api/risk checks) and plain-English verdict lines.

Rules (shares are decimals, 0.5 = 50 %):
- HARD (blocks a trade): is_honeypot is true; freeze authority set on a token that is not
  GeckoTerminal-verified.
- SOFT (warning): mint authority set; freeze authority set on a verified token;
  gt_score < 50; top 10 holders > 50 %; developer holding > 10 %.
- A value GeckoTerminal does not report never blocks: it shows as a warning ("not reported").
  Exception: an unknown honeypot status on a GeckoTerminal-verified token is only an info
  note (check passes, `info: true`); on an unverified token it stays a warning.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from perptail.candles import WSOL
from perptail.coingecko import CoinGecko

MIN_GT_SCORE = 50.0
MAX_TOP10_SHARE = 0.50
MAX_DEV_SHARE = 0.10
BASE58 = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")


def is_solana_address(text: str) -> bool:
    """True for a string that looks like a Solana base58 address."""
    return bool(BASE58.match(text))


def _flag(value: Any) -> bool | None:
    """GeckoTerminal answers 'yes' / 'no' / 'unknown' (or a bool, or an address)."""
    if isinstance(value, bool):
        return value
    if value is None:
        return None
    text = str(value).strip().lower()
    if text in {"", "unknown", "null"}:
        return None
    if text in {"no", "false", "none", "0"}:
        return False
    return True  # "yes", "true" or an authority address


def _share(percent: Any) -> float | None:
    """'64.6886' (percent) -> 0.646886."""
    try:
        return float(percent) / 100
    except (TypeError, ValueError):
        return None


def _score(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


@dataclass
class Mint:
    """Where the token lives on Solana and how we found it."""

    address: str | None
    resolved_by: str  # wrapped-sol | coingecko-platforms | onchain-search | address | none
    coin_id: str | None = None
    note: str | None = None


class TokenSecurity:
    """Build the /api/token-security report."""

    def __init__(self, coingecko: CoinGecko) -> None:
        self.cg = coingecko

    def resolve(self, symbol: str) -> Mint:
        """Find the Solana mint of a ticker (see the module docstring)."""
        symbol = symbol.strip().upper()
        if symbol == "SOL":
            return Mint(WSOL, "wrapped-sol", "solana",
                        "SOL is native; the wrapped SOL mint is checked.")
        coin_id = self.cg.coin_id(symbol)
        if coin_id:
            platforms = self.cg.coin(coin_id).get("platforms") or {}
            address = platforms.get("solana") or None
            if address:
                return Mint(address, "coingecko-platforms", coin_id)
            return Mint(None, "none", coin_id,
                        f"Not applicable: {symbol} ({coin_id}) has no Solana token mint on "
                        "CoinGecko, so Solana token security checks do not apply.")
        found = self._search(symbol)
        if found:
            return Mint(found, "onchain-search", None,
                        f"{symbol} is not on CoinGecko; this is the most relevant Solana pool's "
                        "token with that symbol. Check the address: it may be a copycat.")
        return Mint(None, "none", None,
                    f"Not applicable: no Solana token found for {symbol}.")

    def _search(self, symbol: str) -> str | None:
        data = self.cg.solana_search_pools(symbol)
        tokens = {t.get("id"): t.get("attributes", {}) for t in data.get("included", [])}
        for pool in data.get("data", []):
            base_id = pool.get("relationships", {}).get("base_token", {}).get("data", {}).get("id")
            token = tokens.get(base_id) or {}
            if str(token.get("symbol", "")).upper().lstrip("$") == symbol:
                return token.get("address") or None
        return None

    def report(self, symbol: str | None = None, address: str | None = None) -> dict[str, Any]:
        """The /api/token-security payload for a ticker or a Solana mint address."""
        if address:
            if not is_solana_address(address):
                raise ValueError("address must be a Solana base58 mint address")
            mint = Mint(address, "address")
        elif symbol:
            mint = self.resolve(symbol)
        else:
            raise ValueError("give symbol or address")
        label = (symbol or "").strip().upper() or None
        if mint.address is None:
            return {"symbol": label, "network": "solana", "applicable": False,
                    "address": None, "coin_id": mint.coin_id, "resolved_by": mint.resolved_by,
                    "note": mint.note, "checks": [_check("token_security", True, False, mint.note)],
                    "verdict": [mint.note], "blocked": False}
        info = self.cg.solana_token_info(mint.address)
        fields = normalize(info)
        checks = security_checks(fields)
        return {
            "symbol": label or fields["token_symbol"], "network": "solana", "applicable": True,
            "address": mint.address, "coin_id": mint.coin_id or info.get("coingecko_coin_id"),
            "resolved_by": mint.resolved_by, "note": mint.note, **fields,
            "checks": checks, "verdict": verdict(checks),
            "blocked": any(c["hard"] and not c["ok"] for c in checks),
        }


def unavailable(symbol: str, error: str) -> dict[str, Any]:
    """Report used by /api/risk when token info could not be read (a warning, not a block)."""
    message = f"Solana token security unavailable ({error}); could not check this token."
    return {"symbol": symbol, "network": "solana", "applicable": None, "address": None,
            "note": message, "checks": [_check("token_security", False, False, message)],
            "verdict": [message], "blocked": False}


def normalize(info: dict[str, Any]) -> dict[str, Any]:
    """GeckoTerminal token info -> typed fields (shares as decimals)."""
    holders = info.get("holders") or {}
    distribution = holders.get("distribution_percentage") or {}
    return {
        "token_name": info.get("name"),
        "token_symbol": info.get("symbol"),
        "gt_score": _score(info.get("gt_score")),
        "gt_score_details": info.get("gt_score_details"),
        "gt_verified": info.get("gt_verified"),
        "mint_authority": _flag(info.get("mint_authority")),
        "freeze_authority": _flag(info.get("freeze_authority")),
        "is_honeypot": _flag(info.get("is_honeypot")),
        "developer_holding_share": _share(info.get("developer_holding_percentage")),
        "holders_count": holders.get("count"),
        "top_10_holders_share": _share(distribution.get("top_10")),
        "holders_distribution": {k: _share(v) for k, v in distribution.items()},
        "holders_updated_at": holders.get("last_updated"),
    }


def _check(check_id: str, ok: bool, hard: bool, message: str) -> dict[str, Any]:
    return {"id": check_id, "ok": ok, "hard": hard, "message": message}


def security_checks(f: dict[str, Any]) -> list[dict[str, Any]]:
    """Hard and soft checks from normalized token info (see the module docstring)."""
    verified = f["gt_verified"] is True
    honeypot, freeze, mint = f["is_honeypot"], f["freeze_authority"], f["mint_authority"]
    score, top10, dev = f["gt_score"], f["top_10_holders_share"], f["developer_holding_share"]
    if honeypot is None and verified:
        honeypot_check = {**_check(
            "token_honeypot", True, False,
            "Honeypot status not reported by GeckoTerminal (unknown); the token is "
            "GeckoTerminal-verified, so this is an info note, not a warning."), "info": True}
    else:
        honeypot_check = _check(
            "token_honeypot", honeypot is False, honeypot is True,
            "GeckoTerminal flags this token as a honeypot: you may not be able to sell."
            if honeypot else "Not flagged as a honeypot." if honeypot is False else
            "Honeypot status not reported by GeckoTerminal (unknown) and the token is not "
            "verified.")
    checks = [
        honeypot_check,
        _check("token_freeze_authority", freeze is False, freeze is True and not verified,
               ("Freeze authority is set and the token is not GeckoTerminal-verified: "
                "your tokens can be frozen." if not verified else
                "Freeze authority is set (token is GeckoTerminal-verified).")
               if freeze else "No freeze authority." if freeze is False else
               "Freeze authority not reported."),
        _check("token_mint_authority", mint is False, False,
               "Mint authority is set: new supply can be minted." if mint else
               "No mint authority: supply is fixed." if mint is False else
               "Mint authority not reported."),
        _check("token_gt_score", score is not None and score >= MIN_GT_SCORE, False,
               "GeckoTerminal score not reported." if score is None else
               f"GeckoTerminal score {score:.0f}/100 (warning under {MIN_GT_SCORE:.0f})."),
        _check("token_top10_holders", top10 is not None and top10 <= MAX_TOP10_SHARE, False,
               "Holder distribution not reported." if top10 is None else
               f"Top 10 holders own {top10:.1%} of supply (warning above "
               f"{MAX_TOP10_SHARE:.0%})."),
        _check("token_developer_holding", dev is not None and dev <= MAX_DEV_SHARE, False,
               "Developer holding not reported." if dev is None else
               f"Developer wallet holds {dev:.1%} of supply (warning above "
               f"{MAX_DEV_SHARE:.0%})."),
    ]
    return checks


def verdict(checks: list[dict[str, Any]]) -> list[str]:
    """Plain-English summary: a headline, every failed check, then info notes."""
    hard = [c for c in checks if c["hard"] and not c["ok"]]
    soft = [c for c in checks if not c["hard"] and not c["ok"]]
    if hard:
        head = "BLOCK: a hard token-security check fails, do not trade this token."
    elif soft:
        head = f"CAUTION: {len(soft)} warning(s) from GeckoTerminal token info."
    else:
        head = "No red flags in GeckoTerminal token info."
    notes = [f"Info: {c['message']}" for c in checks if c.get("info")]
    return [head] + [c["message"] for c in hard + soft] + notes
