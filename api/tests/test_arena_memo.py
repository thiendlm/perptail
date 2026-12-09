"""Offline tests for perptail.arena.memo (Solana devnet Memo + keygen CLIs)."""

from __future__ import annotations

import base64
import json
import stat
from pathlib import Path
from typing import Any

import httpx
import pytest
from solders.hash import Hash
from solders.keypair import Keypair
from solders.transaction import Transaction

from perptail.arena.memo import (
    MAX_MEMO_BYTES,
    MEMO_PROGRAM_ID,
    build_memo,
    canonical_json,
    generate_keypair_file,
    keygen_main,
    memo_test_main,
    send_proof,
    sha256_hex,
    utf8_byte_length,
    validate_rpc_url,
)
from perptail.config import REPO_ROOT

# Shared cross-language test vector — MUST match web/lib/proofOfCheck.test.ts verbatim!
CROSS_LANG_PAYLOAD: dict[str, Any] = {
    "v": 1,
    "app": "perptail",
    "kind": "risk",
    "recorded_at": "2026-12-09T12:00:00Z",
    "agent": "confluence-guarded",
    "setup": {
        "venue": "pacifica",
        "symbol": "SOL",
        "side": "long",
        "entry": 182.5,
        "stop": 175.25,
        "targets": [188.5, 195.75, 204],
        "account_usd": 10000,
        "risk_pct": 0.01,
        "leverage": 10,
        "hold_hours": 72,
    },
    "risk": {
        "blocked": False,
        "note": "CoinGecko × Pacifica — verified",
        "checks": [
            {"ok": True, "id": "leverage", "hard": True},
            {"ok": True, "id": "funding_drag", "hard": True},
        ],
    },
    "token_security": None,
}
CROSS_LANG_CANONICAL = (
    '{"agent":"confluence-guarded","app":"perptail","kind":"risk",'
    '"recorded_at":"2026-12-09T12:00:00Z",'
    '"risk":{"blocked":false,"checks":['
    '{"hard":true,"id":"leverage","ok":true},'
    '{"hard":true,"id":"funding_drag","ok":true}],'
    '"note":"CoinGecko × Pacifica — verified"},'
    '"setup":{"account_usd":10000,"entry":182.5,"hold_hours":72,"leverage":10,'
    '"risk_pct":0.01,"side":"long","stop":175.25,"symbol":"SOL",'
    '"targets":[188.5,195.75,204],"venue":"pacifica"},'
    '"token_security":null,"v":1}'
)
CROSS_LANG_SHA256 = "10f67bb46513db6ec5ddc239cadcff5aae88405b83b5f9e0c318372e62cc0011"


def test_cross_language_canonical_json_and_sha256_vector() -> None:
    canonical = canonical_json(CROSS_LANG_PAYLOAD)
    assert canonical == CROSS_LANG_CANONICAL
    assert sha256_hex(canonical) == CROSS_LANG_SHA256


def test_build_memo_reuses_risk_fields_and_respects_566_byte_limit() -> None:
    canonical, digest, memo_text = build_memo(CROSS_LANG_PAYLOAD)
    assert canonical == CROSS_LANG_CANONICAL
    assert digest == CROSS_LANG_SHA256
    assert utf8_byte_length(memo_text) <= MAX_MEMO_BYTES

    parsed = json.loads(memo_text)
    assert parsed["app"] == "perptail"
    assert parsed["v"] == 1
    assert parsed["kind"] == "risk"
    assert parsed["sym"] == "SOL"
    assert parsed["side"] == "long"
    assert parsed["entry"] == 182.5
    assert parsed["sl"] == 175.25
    assert parsed["tp"] == [188.5, 195.75, 204]
    assert parsed["risk_pct"] == 0.01
    assert parsed["verdict"] == "pass"
    assert parsed["checks"] == "hard 2/2 soft 0/0"
    assert parsed["agent"] == "confluence-guarded"
    assert parsed["sha256"] == CROSS_LANG_SHA256


def test_build_memo_truncates_optional_fields_first_without_changing_sha256() -> None:
    huge_payload = {
        **CROSS_LANG_PAYLOAD,
        "agent": "very-long-arena-agent-slug-name",
        "checks": "x" * 700,
        "risk": {"blocked": True, "checks": "check-detail-" + ("é" * 400)},
    }
    canonical, digest, memo_text = build_memo(huge_payload)
    assert sha256_hex(canonical) == digest
    assert utf8_byte_length(memo_text) <= MAX_MEMO_BYTES
    parsed = json.loads(memo_text)
    assert parsed["app"] == "perptail"
    assert parsed["kind"] == "risk"
    assert parsed["sha256"] == digest
    assert "agent" not in parsed  # optional field dropped first


def test_send_proof_builds_valid_signed_devnet_memo_tx(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    keypair_file = tmp_path / "arena-devnet.json"
    pubkey = generate_keypair_file(str(keypair_file))
    monkeypatch.setenv("ARENA_DEVNET_KEYPAIR", str(keypair_file))
    monkeypatch.setenv("SOLANA_RPC_URL", "https://api.devnet.solana.com")

    rpc_calls: list[dict[str, Any]] = []
    blockhash = str(Hash.from_bytes(bytes(range(1, 33))))
    fake_sig = (
        "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        rpc_calls.append(body)
        if body["method"] == "getLatestBlockhash":
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": {
                "value": {"blockhash": blockhash, "lastValidBlockHeight": 12345}
            }})
        if body["method"] == "sendTransaction":
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": 2, "result": fake_sig})
        return httpx.Response(400)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    sig = send_proof(CROSS_LANG_PAYLOAD, client=client)
    assert sig == fake_sig
    assert [c["method"] for c in rpc_calls] == ["getLatestBlockhash", "sendTransaction"]

    # Decode and cryptographically verify the signed wire transaction.
    tx_b64 = rpc_calls[1]["params"][0]
    tx = Transaction.from_bytes(base64.b64decode(tx_b64))
    tx.verify()
    keys = [str(k) for k in tx.message.account_keys]
    assert keys[0] == pubkey
    ix = tx.message.instructions[0]
    assert keys[ix.program_id_index] == MEMO_PROGRAM_ID
    memo_json = json.loads(bytes(ix.data).decode("utf-8"))
    assert memo_json["app"] == "perptail"
    assert memo_json["kind"] == "risk"
    assert memo_json["sha256"] == CROSS_LANG_SHA256


@pytest.mark.parametrize("bad_url", [
    "https://api.mainnet-beta.solana.com",
    "https://MAINNET.helius-rpc.com/?api-key=abc",
    "http://mainnet.local:8899",
])
def test_mainnet_url_is_hard_refused(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    bad_url: str,
) -> None:
    with pytest.raises(ValueError, match="mainnet"):
        validate_rpc_url(bad_url)

    keypair_file = tmp_path / "burner.json"
    generate_keypair_file(str(keypair_file))
    monkeypatch.setenv("ARENA_DEVNET_KEYPAIR", str(keypair_file))
    monkeypatch.setenv("SOLANA_RPC_URL", bad_url)

    called = False

    def fail_if_called(_: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200)

    client = httpx.Client(transport=httpx.MockTransport(fail_if_called))
    assert send_proof(CROSS_LANG_PAYLOAD, client=client) is None
    assert not called


def test_send_proof_returns_none_when_unconfigured_or_inside_repo_or_rpc_fails(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ARENA_DEVNET_KEYPAIR", raising=False)
    assert send_proof(CROSS_LANG_PAYLOAD) is None

    # Path inside the repo is refused.
    monkeypatch.setenv("ARENA_DEVNET_KEYPAIR", str(REPO_ROOT / "arena-devnet.json"))
    assert send_proof(CROSS_LANG_PAYLOAD) is None

    # RPC error never raises.
    keypair_file = tmp_path / "burner.json"
    generate_keypair_file(str(keypair_file))
    monkeypatch.setenv("ARENA_DEVNET_KEYPAIR", str(keypair_file))
    monkeypatch.setenv("SOLANA_RPC_URL", "https://api.devnet.solana.com")
    err_body = {"jsonrpc": "2.0", "id": 1, "error": {"code": -32000}}
    err_client = httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=err_body))
    )
    assert send_proof(CROSS_LANG_PAYLOAD, client=err_client) is None


def test_keygen_cli_permissions_and_output(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    out_file = tmp_path / "nested" / "arena-devnet.json"
    keygen_main(["--out", str(out_file)])
    captured = capsys.readouterr()
    pubkey = captured.out.strip()
    assert captured.err == ""
    assert len(pubkey) >= 32 and "\n" not in pubkey

    mode = stat.S_IMODE(out_file.stat().st_mode)
    assert mode == 0o600

    raw = json.loads(out_file.read_text(encoding="utf-8"))
    assert isinstance(raw, list) and len(raw) == 64
    loaded = Keypair.from_bytes(bytes(raw))
    assert str(loaded.pubkey()) == pubkey
    # Secret bytes are never printed.
    assert str(raw[0:8]) not in captured.out

    # Refuses overwrite without --force.
    with pytest.raises(SystemExit) as exc:
        keygen_main(["--out", str(out_file)])
    assert exc.value.code == 1

    # Refuses path inside the repository.
    with pytest.raises(SystemExit) as exc_repo:
        keygen_main(["--out", str(REPO_ROOT / "bad-keypair.json")])
    assert exc_repo.value.code == 1


def test_memo_test_cli_prints_explorer_link(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake_sig = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM"
    monkeypatch.setattr("perptail.arena.memo.send_proof", lambda _payload: fake_sig)
    memo_test_main([])
    out = capsys.readouterr().out.strip()
    assert out == f"https://explorer.solana.com/tx/{fake_sig}?cluster=devnet"

    monkeypatch.setattr("perptail.arena.memo.send_proof", lambda _payload: None)
    with pytest.raises(SystemExit) as exc:
        memo_test_main([])
    assert exc.value.code == 1
