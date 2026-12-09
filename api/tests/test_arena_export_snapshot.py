"""Arena snapshot export: shape, metadata, caps and the safety pass (temp DB, offline)."""

import json

import pytest

from perptail.arena.export_snapshot import (
    UnsafeSnapshot,
    build_snapshot,
    main,
    safety_check,
    write_snapshot,
)
from perptail.arena.store import Store
from perptail.arena.strategies import AGENTS


def small_store(tmp_path, n_signals: int = 3) -> Store:
    store = Store(tmp_path / "arena.db")
    ids = {a.slug: store.upsert_agent(a.slug, a.name, a.style, a.description, a.config,
                                      a.guardrail_enabled) for a in AGENTS}
    for mode in ("forward", "backtest"):
        for i in range(n_signals):
            store.insert_signal(
                agent_id=ids["confluence-guarded"], mode=mode, symbol="BTC", side="long",
                status="CLOSED_WIN", signal_time=f"2026-12-0{i + 1}T00:00:00Z",
                entry_price=100.0, stop_loss=99.0, targets_json=[101.0, 102.0],
                guardrail_passed=1, guardrail_reasons_json=["ok"],
                coingecko_sources_json=[{"source": "coingecko",
                                         "endpoint": "/coins/bitcoin/ohlc"}],
                canonical_payload_json='{"a":1}', proof_hash="ab" * 32,
                solana_tx_sig="5" * 60, realized_r=1.5, markout_1h_r=0.4,
                opened_at=f"2026-12-0{i + 1}T00:00:00Z", closed_at="2026-12-09T00:00:00Z")
    return store


def test_shape_and_metadata(tmp_path):
    snap = build_snapshot(small_store(tmp_path))
    assert snap["snapshot_mode"] == "recorded_snapshot"
    assert snap["snapshot_generated_at_utc"].endswith("Z")
    assert snap["provenance_note"].startswith("Exported from the PerpTail Arena SQLite store")
    for mode in ("forward", "backtest"):
        bundle = snap[mode]
        assert set(bundle) == {"overview", "equity_curves", "feed"}
        assert bundle["overview"]["mode"] == mode
        assert bundle["overview"]["attributions"][0]["source"] == "coingecko"
        assert len(bundle["overview"]["leaderboard"]) == len(AGENTS)
        first = bundle["feed"]["signals"][0]
        assert first["proof_hash"] == "ab" * 32 and first["solana_tx_sig"] == "5" * 60
        assert first["canonical_payload_json"] == '{"a":1}'
        assert first["coingecko_sources"][0]["endpoint"] == "/coins/bitcoin/ohlc"
        assert first["markout_1h_r"] == 0.4
    assert set(snap["agents"]) == {a.slug for a in AGENTS}
    assert snap["agents"]["confluence-guarded"]["backtest"]["trades"]


def test_feed_is_capped_to_the_newest_signals(tmp_path):
    snap = build_snapshot(small_store(tmp_path), feed_cap=2, agent_trades_cap=1)
    times = [s["signal_time"] for s in snap["forward"]["feed"]["signals"]]
    assert times == ["2026-12-03T00:00:00Z", "2026-12-02T00:00:00Z"]
    assert len(snap["agents"]["confluence-guarded"]["forward"]["trades"]) == 1
    assert snap["forward"]["overview"]["total_signals"] == 3  # numbers use every row


def test_writes_both_files_identically(tmp_path):
    out = tmp_path / "out"
    assert main(["--db", str(tmp_path / "x.db"), "--out-dir", str(out)]) == 0
    a, b = (out / "arena-snapshot.json").read_text(), (out / "arena.json").read_text()
    assert a == b and json.loads(a)["snapshot_mode"] == "recorded_snapshot"


@pytest.mark.parametrize("bad", [
    "key CG-abcdefghijkl1234", "AIzaSyA1234567890abcdef", "sk-ant-api03-xyz",
    "https://abc.ngrok.io/x", "/Users/someone/project", "/home/bob/x", "C:\\Users\\bob",
    "mac.local",
])
def test_safety_pass_rejects_secrets_and_paths(tmp_path, bad):
    snap = build_snapshot(small_store(tmp_path))
    snap["forward"]["feed"]["signals"][0]["note"] = bad
    out = tmp_path / "out"
    with pytest.raises(UnsafeSnapshot) as error:
        write_snapshot(snap, out)
    assert bad not in str(error.value)  # the message never echoes the secret
    assert not out.exists()  # nothing written


def test_safety_pass_rejects_keypair_array(tmp_path):
    snap = build_snapshot(small_store(tmp_path))
    snap["extra"] = list(range(64))
    with pytest.raises(UnsafeSnapshot, match="keypair"):
        safety_check(snap)


def test_cli_fails_cleanly_on_unsafe_data(tmp_path, capsys):
    store = small_store(tmp_path)
    store.update_signal(1, ai_rationale="see /Users/me/notes")
    out = tmp_path / "out"
    assert main(["--db", str(store.path), "--out-dir", str(out)]) == 1
    assert "refusing to write" in capsys.readouterr().err and not out.exists()
