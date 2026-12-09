"""Solana devnet Memo Proof-of-Check writer and burner keypair CLIs for the Arena.

Canonicalizes any JSON payload identically to ``web/lib/proofOfCheck.ts``, hashes
it with SHA-256, builds a compact ``kind="risk"`` Memo body (<= 566 UTF-8 bytes)
readable by the existing web Verify view, and sends it to the Solana Memo program
on devnet only (hard-refusing any mainnet RPC URL). Never raises from ``send_proof``.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import logging
import math
import os
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
from solders.hash import Hash
from solders.instruction import AccountMeta, Instruction
from solders.keypair import Keypair
from solders.message import Message
from solders.pubkey import Pubkey
from solders.transaction import Transaction

from perptail.arena.proof import canonical_json as _canonical_json
from perptail.config import REPO_ROOT, setting

logger = logging.getLogger(__name__)

MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
DEFAULT_DEVNET_RPC = "https://api.devnet.solana.com"
MAX_MEMO_BYTES = 566
RPC_TIMEOUT_SECONDS = 15.0
DEFAULT_KEYPAIR_OUT = "~/.config/perptail/arena-devnet.json"


def canonical_json(payload: dict[str, Any]) -> str:
    """Serialize ``payload`` with sorted keys and compact separators (UTF-8).

    Matches ``canonicalizeJson`` in ``web/lib/proofOfCheck.ts`` for ASCII keys, including how
    numbers print (``perptail.arena.proof``: ``1.0`` -> ``1``, ``1e-07`` -> ``1e-7``).
    """
    return _canonical_json(payload)


def sha256_hex(text: str) -> str:
    """Return lowercase hex SHA-256 digest of ``text`` encoded as UTF-8."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def utf8_byte_length(text: str) -> int:
    """Return the UTF-8 encoded byte length of ``text``."""
    return len(text.encode("utf-8"))


def _round_compact(value: Any, decimals: int = 6) -> float | int:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(num):
        return 0
    rounded = round(num, decimals)
    return int(rounded) if rounded.is_integer() else rounded


def _format_checks_summary(raw_checks: Any) -> str:
    """Format 'hard X/Y soft A/B' matching ``formatChecksSummary`` in proofOfCheck.ts."""
    if isinstance(raw_checks, str):
        return raw_checks.strip()
    if not isinstance(raw_checks, list):
        return "hard 0/0 soft 0/0"
    active = [c for c in raw_checks if isinstance(c, dict) and c.get("info") is not True]
    hard = [c for c in active if c.get("hard") is not False]
    soft = [c for c in active if c.get("hard") is False]
    hard_pass = sum(1 for c in hard if c.get("ok"))
    soft_pass = sum(1 for c in soft if c.get("ok"))
    return f"hard {hard_pass}/{len(hard)} soft {soft_pass}/{len(soft)}"


def _first_present(sources: tuple[dict[str, Any], ...], *keys: str) -> Any:
    for src in sources:
        for key in keys:
            if key in src and src[key] is not None:
                return src[key]
    return None


def _encode_compact(obj: dict[str, Any]) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


def _truncate_utf8(text: str, max_bytes: int) -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def build_memo(payload: dict[str, Any]) -> tuple[str, str, str]:
    """Compute canonical JSON, SHA-256 hex, and a compact Memo JSON <= 566 UTF-8 bytes.

    Reuses the field names of ``RiskProofMemo`` in ``web/lib/proofOfCheck.ts``
    (``app``, ``v``, ``kind="risk"``, ``sym``, ``side``, ``entry``, ``sl``, ``tp``,
    ``risk_pct``, ``verdict``, ``checks``, ``sha256``) so the existing Verify UI
    parses Arena proofs directly.
    """
    canonical = canonical_json(payload)
    digest = sha256_hex(canonical)

    setup = payload.get("setup") if isinstance(payload.get("setup"), dict) else {}
    risk = payload.get("risk") if isinstance(payload.get("risk"), dict) else {}
    sources = (setup, payload, risk)

    raw_sym = _first_present(sources, "symbol", "sym")
    sym = str(raw_sym).strip().upper()[:16] if raw_sym else "SOL"

    raw_side = str(_first_present(sources, "side") or "long").strip().lower()
    side = "short" if raw_side == "short" else "long"

    entry = _round_compact(_first_present(sources, "entry", "entry_price"), 6)
    sl = _round_compact(_first_present(sources, "stop", "sl", "stop_loss"), 6)

    raw_tp = _first_present(sources, "targets", "tp")
    tp_list = (
        [_round_compact(t, 6) for t in raw_tp[:5]]
        if isinstance(raw_tp, (list, tuple))
        else []
    )
    risk_pct = _round_compact(_first_present(sources, "risk_pct"), 5)

    raw_verdict = payload.get("verdict")
    if isinstance(raw_verdict, str) and raw_verdict.lower() in {"pass", "blocked"}:
        verdict = raw_verdict.lower()
    else:
        blocked = risk.get("blocked")
        if blocked is None:
            blocked = payload.get("blocked")
        if blocked is None and "guardrail_passed" in payload:
            blocked = not bool(payload["guardrail_passed"])
        verdict = "blocked" if blocked else "pass"

    checks_src = risk.get("checks") if "checks" in risk else payload.get("checks")
    checks = _format_checks_summary(checks_src)

    memo: dict[str, Any] = {
        "app": "perptail",
        "v": 1,
        "kind": "risk",
        "sym": sym,
        "side": side,
        "entry": entry,
        "sl": sl,
        "tp": tp_list,
        "risk_pct": risk_pct,
        "verdict": verdict,
        "checks": checks,
    }
    agent = payload.get("agent") or payload.get("agent_slug")
    if isinstance(agent, str) and agent.strip():
        memo["agent"] = agent.strip()[:32]
    memo["sha256"] = digest

    memo_text = _encode_compact(memo)

    # Truncate optional fields first to guarantee <= MAX_MEMO_BYTES without altering sha256.
    if utf8_byte_length(memo_text) > MAX_MEMO_BYTES and "agent" in memo:
        del memo["agent"]
        memo_text = _encode_compact(memo)

    while utf8_byte_length(memo_text) > MAX_MEMO_BYTES and len(memo.get("tp", [])) > 1:
        memo["tp"] = memo["tp"][:-1]
        memo_text = _encode_compact(memo)

    if utf8_byte_length(memo_text) > MAX_MEMO_BYTES and isinstance(memo.get("checks"), str):
        overflow = utf8_byte_length(memo_text) - MAX_MEMO_BYTES
        target_len = max(0, utf8_byte_length(memo["checks"]) - overflow)
        memo["checks"] = _truncate_utf8(memo["checks"], target_len)
        memo_text = _encode_compact(memo)

    for optional_key in ("checks", "tp", "risk_pct", "sl", "entry", "side", "verdict", "sym"):
        if utf8_byte_length(memo_text) <= MAX_MEMO_BYTES:
            break
        memo.pop(optional_key, None)
        memo_text = _encode_compact(memo)

    return canonical, digest, memo_text


def validate_rpc_url(url: str) -> str:
    """Ensure the Solana RPC URL is devnet/non-mainnet. Hard-refuses 'mainnet'."""
    cleaned = url.strip() or DEFAULT_DEVNET_RPC
    if "mainnet" in cleaned.lower():
        raise ValueError("Refusing to use a mainnet Solana RPC URL (devnet only)")
    if not cleaned.startswith(("http://", "https://")):
        raise ValueError("SOLANA_RPC_URL must be an http:// or https:// URL")
    return cleaned


def _resolve_outside_repo(path_str: str) -> Path:
    resolved = Path(path_str).expanduser().resolve()
    repo_root = REPO_ROOT.resolve()
    if resolved == repo_root or resolved.is_relative_to(repo_root):
        raise ValueError("Keypair path must be outside the repository")
    return resolved


def load_keypair(path_str: str) -> Keypair:
    """Load a Solana JSON keypair array from a path strictly outside the repo."""
    path = _resolve_outside_repo(path_str)
    if not path.is_file():
        raise FileNotFoundError(f"Keypair file not found: {path}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(raw, list)
        or len(raw) != 64
        or not all(isinstance(b, int) and 0 <= b <= 255 for b in raw)
    ):
        raise ValueError("Keypair file must contain a JSON array of 64 bytes")
    return Keypair.from_bytes(bytes(raw))


def build_signed_memo_tx(keypair: Keypair, memo_text: str, recent_blockhash: str) -> str:
    """Build and sign a Solana Memo transaction and return base64 wire bytes."""
    memo_bytes = memo_text.encode("utf-8")
    if len(memo_bytes) > MAX_MEMO_BYTES:
        raise ValueError(f"Memo is {len(memo_bytes)} bytes, exceeding {MAX_MEMO_BYTES}")
    program_id = Pubkey.from_string(MEMO_PROGRAM_ID)
    ix = Instruction(
        program_id=program_id,
        accounts=[AccountMeta(pubkey=keypair.pubkey(), is_signer=True, is_writable=False)],
        data=memo_bytes,
    )
    blockhash = Hash.from_string(recent_blockhash)
    message = Message.new_with_blockhash([ix], keypair.pubkey(), blockhash)
    tx = Transaction([keypair], message, blockhash)
    return base64.b64encode(bytes(tx)).decode("ascii")


def _rpc_call(
    http: httpx.Client,
    rpc_url: str,
    method: str,
    params: list[Any],
    req_id: int,
) -> Any:
    response = http.post(
        rpc_url,
        json={"jsonrpc": "2.0", "id": req_id, "method": method, "params": params},
        timeout=RPC_TIMEOUT_SECONDS,
    )
    if response.status_code != 200:
        raise RuntimeError(f"Solana RPC {method} returned HTTP {response.status_code}")
    body = response.json()
    if not isinstance(body, dict):
        raise RuntimeError(f"Solana RPC {method} returned non-object JSON")
    if "error" in body and body["error"] is not None:
        raise RuntimeError(f"Solana RPC {method} error: {body['error']}")
    return body.get("result")


def send_proof(
    payload: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> str | None:
    """Hash ``payload`` and send a compact Proof-of-Check Memo tx on Solana devnet.

    Returns the base58 transaction signature, or ``None`` if no keypair is configured,
    the RPC URL is rejected, or any error occurs. Logs errors and never raises.
    """
    try:
        keypair_path = setting("ARENA_DEVNET_KEYPAIR", "").strip()
        if not keypair_path:
            logger.info("ARENA_DEVNET_KEYPAIR not set; skipping on-chain devnet memo")
            return None

        rpc_url = validate_rpc_url(setting("SOLANA_RPC_URL", DEFAULT_DEVNET_RPC))
        keypair = load_keypair(keypair_path)
        _, _, memo_text = build_memo(payload)

        def _send(http: httpx.Client) -> str | None:
            bh_result = _rpc_call(
                http, rpc_url, "getLatestBlockhash", [{"commitment": "confirmed"}], 1
            )
            blockhash = (
                bh_result.get("value", {}).get("blockhash")
                if isinstance(bh_result, dict)
                else None
            )
            if not isinstance(blockhash, str) or not blockhash:
                raise RuntimeError("Missing blockhash from Solana devnet RPC")

            tx_b64 = build_signed_memo_tx(keypair, memo_text, blockhash)
            sig = _rpc_call(
                http,
                rpc_url,
                "sendTransaction",
                [tx_b64, {"encoding": "base64", "preflightCommitment": "confirmed"}],
                2,
            )
            if not isinstance(sig, str) or not sig:
                raise RuntimeError("Missing signature from Solana devnet RPC")
            return sig

        if client is not None:
            return _send(client)
        with httpx.Client(timeout=RPC_TIMEOUT_SECONDS) as http:
            return _send(http)
    except Exception as error:  # noqa: BLE001 — contract: log and never raise
        logger.warning("Arena devnet memo failed (%s): %s", type(error).__name__, error)
        return None


def generate_keypair_file(out_path: str, *, force: bool = False) -> str:
    """Generate a new Solana devnet burner keypair outside the repo (chmod 600).

    Returns only the base58 public key.
    """
    target = _resolve_outside_repo(out_path)
    if target.exists() and not force:
        raise FileExistsError(f"Keypair already exists at {target}; pass --force to overwrite")
    target.parent.mkdir(parents=True, exist_ok=True)
    keypair = Keypair()
    payload = json.dumps(list(bytes(keypair))) + "\n"
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, payload.encode("utf-8"))
    finally:
        os.close(fd)
    os.chmod(target, 0o600)
    return str(keypair.pubkey())


def keygen_main(argv: list[str] | None = None) -> None:
    """CLI entry point for ``perptail-arena-keygen``."""
    parser = argparse.ArgumentParser(
        prog="perptail-arena-keygen",
        description="Generate a Solana devnet burner keypair outside the repo (chmod 600).",
    )
    parser.add_argument(
        "--out",
        default=DEFAULT_KEYPAIR_OUT,
        help=f"Output keypair JSON path outside the repo (default: {DEFAULT_KEYPAIR_OUT})",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Overwrite an existing keypair file.",
    )
    args = parser.parse_args(argv)
    try:
        pubkey = generate_keypair_file(args.out, force=args.force)
    except Exception as error:  # noqa: BLE001
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(1) from None
    print(pubkey)


def memo_test_main(argv: list[str] | None = None) -> None:
    """CLI entry point for ``perptail-arena-memo-test``."""
    parser = argparse.ArgumentParser(
        prog="perptail-arena-memo-test",
        description=(
            "Send one Proof-of-Check test memo on Solana devnet and print its explorer URL."
        ),
    )
    parser.parse_args(argv)
    payload = {
        "app": "perptail",
        "v": 1,
        "kind": "risk",
        "recorded_at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "agent": "arena-memo-test",
        "setup": {
            "symbol": "SOL",
            "side": "long",
            "entry": 100,
            "stop": 95,
            "targets": [110],
            "risk_pct": 0.01,
        },
        "risk": {
            "blocked": False,
            "checks": [{"id": "devnet_memo_smoke", "ok": True, "hard": True}],
        },
    }
    signature = send_proof(payload)
    if not signature:
        print(
            "Error: failed to send devnet memo. Set ARENA_DEVNET_KEYPAIR to a funded "
            "devnet burner keypair outside the repo and check SOLANA_RPC_URL.",
            file=sys.stderr,
        )
        raise SystemExit(1)
    print(f"https://explorer.solana.com/tx/{signature}?cluster=devnet")
