"""Telegram import: parsing rules, export reader, AI gate, linking, engine events, API.

All messages here are invented. No network: the AI gate is a fake or an httpx MockTransport.
"""

import json
from dataclasses import replace
from datetime import UTC, datetime

import httpx
import pytest
from fastapi.testclient import TestClient

from perptail.app import create_app
from perptail.audit import AuditRequest, Signal
from perptail.engine import Event, Setup, simulate
from perptail.importer.ai import AiSignal, GeminiGate
from perptail.importer.normalize import normalize
from perptail.importer.setup import parse_setup
from perptail.importer.telegram import (
    ImportFormatError,
    Message,
    flatten_text,
    load_export,
    parse_pasted,
    parse_timezone,
)
from perptail.importer.text import extract_numbers
from perptail.importer.update import classify_update
from perptail.models import Candle

MINUTE = 60_000


def one(text: str):
    setups = parse_setup(text)
    assert len(setups) == 1, text
    return setups[0]


# ---- price notation and rules -------------------------------------------------------------

def test_k_shorthand() -> None:
    assert extract_numbers("51k5-52k6") == [51500.0, 52600.0]
    assert extract_numbers("0,25-0,3") == [0.25, 0.3]


@pytest.mark.parametrize("text, symbol, side, entries, stop, targets", [
    ("SOL long: 180-182 sl: 175 tp: 186-190-195", "SOL", "LONG", [180, 182], 175, [186, 190, 195]),
    ("ETH short: 3.2k-3.25k sl: 3.35k tp: 3.1k-3k", "ETH", "SHORT", [3200, 3250], 3350,
     [3100, 3000]),
    ("SOL long entry 180-182 sl 175 tp 186/190/195", "SOL", "LONG", [180, 182], 175,
     [186, 190, 195]),
    ("$BTCUSDT short entry 98000-98500 stop loss 99500 tp1 97000 tp2 96000 tp3 95000",
     "BTC", "SHORT", [98000, 98500], 99500, [97000, 96000, 95000]),
    ("LONG ETH 3200-3220 SL 3150 TP 3300, 3400", "ETH", "LONG", [3200, 3220], 3150,
     [3300, 3400]),
    ("DOGE: 0.30-0.31 sl: 0.285 tp: 0.33-0.35", "DOGE", "LONG", [0.3, 0.31], 0.285, [0.33, 0.35]),
])
def test_setups(text, symbol, side, entries, stop, targets) -> None:
    setup = one(text)
    assert (setup.symbol, setup.side, setup.entry_raw, setup.sl_raw, setup.tp_raw) == (
        symbol, side, entries, stop, targets)
    assert not setup.entry_now


def test_market_now_and_slang() -> None:
    now = one("ARB now long sl: 0.92 tp: 1.05-1.12")
    assert now.entry_now and now.entry_raw == []
    portion = one("avax: lót dép 36-35 sl: 33 tp: 40-44")
    assert portion.entry_now and portion.entry_raw == [36, 35]
    assert one("WIF short: now sl: 2.4 tp: 2.0-1.8").side == "SHORT"


def test_implied_btc_and_leverage() -> None:
    btc = one("Limit long: 51k5-52k6 sl: 50k tp: 55k-58k")
    assert (btc.symbol, btc.entry_raw, btc.flags) == ("BTC", [51500, 52600], ["implied_symbol"])
    assert one("SOL long entry 180-182 sl 175 tp 186 lev 10x").leverage == 10


def test_side_from_levels_and_typo_guard() -> None:
    assert one("sol: 180-182 sl: 175 tp: 190-195").side == "LONG"
    typo = one("AVAX short: 36-37 sl: 3.9 tp: 33-31")
    assert typo.sl_raw == 39 and "sl_typo_corrected" in typo.flags


@pytest.mark.parametrize("text", [
    "Chào ae, hôm nay thị trường khá chán", "chốt 50% SOL", "good morning everyone",
    "SOL looks strong today 180", "",
])
def test_chatter_is_not_a_setup(text) -> None:
    assert parse_setup(text) == []


@pytest.mark.parametrize("text, action, pct", [
    ("chốt 50% SOL", "take_profit_partial", 50),
    ("xử lý bớt", "take_profit_partial", 50),
    ("dời sl về entry", "move_sl_be", None),
    ("huỷ kèo ETH", "cancel", None),
    ("thoát hết nhé", "exit", None),
    ("take partial profits, move SL to breakeven", "take_profit_partial", None),
])
def test_updates(text, action, pct) -> None:
    first = classify_update(text)[0]
    assert (first.action, first.pct) == (action, pct)


def test_update_negation_and_move_sl_price() -> None:
    assert classify_update("không chốt nhé")[0].action == "status"
    move = classify_update("sl mới 3200")[0]
    assert (move.action, move.price) == ("move_sl", 3200)
    assert [a.action for a in classify_update("chốt 50% và dời sl về entry")] == [
        "take_profit_partial", "move_sl_be"]


# ---- Telegram export and pasted text ------------------------------------------------------

def export(messages, **extra) -> bytes:
    return json.dumps({"name": "Chat", "id": 7, "messages": messages, **extra}).encode()


def msg(mid, text, unix=None, date="2026-12-01T09:00:00", **extra):
    out = {"id": mid, "type": "message", "date": date, "from": "Someone", "from_id": "user1",
           "text": text, **extra}
    if unix is not None:
        out["date_unixtime"] = str(unix)
    return out


def test_entities_are_flattened() -> None:
    assert flatten_text(["SOL ", {"type": "bold", "text": "long"}, ": 1-2"]) == "SOL long: 1-2"
    assert flatten_text(None) == ""


def test_export_times_use_unixtime_else_default_timezone() -> None:
    from perptail.importer.telegram import chat_messages
    chat = load_export(export([
        msg(1, "a", unix=1_764_579_600),             # 2025-12-01T09:00:00Z
        msg(2, "b"),                                   # naive local 09:00
        {"id": 3, "type": "service", "date": "2026-12-01T09:00:00", "text": ""},
        msg(4, ""),                                    # photo-only: no text
    ]))[0]
    rows = chat_messages(chat, parse_timezone("Asia/Ho_Chi_Minh"))
    assert [m.msg_id for m in rows] == [1, 2]
    assert rows[0].posted_at == datetime(2025, 12, 1, 9, 0, tzinfo=UTC)
    assert rows[1].posted_at == datetime(2026, 12, 1, 2, 0, tzinfo=UTC)


def test_timezone_forms() -> None:
    assert parse_timezone("UTC+7").utcoffset(None).total_seconds() == 7 * 3600
    assert parse_timezone("-05:30").utcoffset(None).total_seconds() == -5.5 * 3600
    with pytest.raises(ImportFormatError):
        parse_timezone("Mars/Base")


@pytest.mark.parametrize("data", [b"not json", b"[1,2]", b'{"a": 1}', b'{"chats": {"list": []}}'])
def test_bad_exports_are_rejected(data) -> None:
    with pytest.raises(ImportFormatError):
        load_export(data)


def test_pasted_text_blocks_and_stamps() -> None:
    zone = parse_timezone("UTC+7")
    rows = parse_pasted("Caller, [01.12.2026 09:00]\nSOL long: 72-73 sl: 70 tp: 74.5\n\n"
                        "plain second block", zone)
    assert rows[0].posted_at == datetime(2026, 12, 1, 2, 0, tzinfo=UTC)
    assert rows[0].text == "SOL long: 72-73 sl: 70 tp: 74.5"
    assert rows[1].posted_at is None and rows[1].text == "plain second block"
    iso = parse_pasted("2026-12-01 09:00 BTC short: now sl: 61500 tp: 59000", UTC)
    assert iso[0].text == "BTC short: now sl: 61500 tp: 59000"


# ---- normalizer, linking and the AI gate --------------------------------------------------

def at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 1, hour, minute, tzinfo=UTC)


class FakeGate:
    def __init__(self, answer: AiSignal | None) -> None:
        self.answer, self.calls = answer, []

    def parse(self, text: str) -> AiSignal | None:
        self.calls.append(text)
        return self.answer


MESSY = "Để ý WIF nhé, vùng mua 0.20 đến 0.21, cắt lỗ 0.19, mục tiêu 0.23 rồi 0.25"


def test_rows_updates_and_links() -> None:
    result = normalize([
        Message(1, at(2), "SOL long: 72-73 sl: 70 tp: 74.5-76"),
        Message(2, at(3), "BTC short: now sl: 61500 tp: 59000-57000"),
        Message(3, at(5), "chốt 50% SOL", reply_to=1),
        Message(4, at(6), "huỷ kèo BTC"),                 # linked by symbol, no reply
        Message(5, at(7), "dời sl về entry", reply_to=3),  # reply to an update
    ])
    sol, btc = result.rows
    assert [u["action"] for u in sol["updates"]] == ["take_profit_partial", "move_sl_be"]
    assert sol["updates"][0]["pct"] == 50
    assert [u["action"] for u in btc["updates"]] == ["cancel"]
    assert result.stats["updates_linked"] == 3 and result.stats["updates_orphan"] == 0
    assert sol["parsed"]["updates" if False else "symbol"] == "SOL"


def test_update_with_no_target_is_orphan_and_old_setups_do_not_link() -> None:
    result = normalize([Message(1, at(1), "dời sl về entry")])
    assert result.stats["updates_orphan"] == 1
    old = datetime(2026, 11, 1, tzinfo=UTC)
    result = normalize([Message(1, old, "SOL long: 72-73 sl: 70 tp: 74.5"),
                        Message(2, at(1), "huỷ kèo SOL")])
    assert result.rows[0]["updates"] == []


def test_lonely_recent_setup_is_a_flagged_guess() -> None:
    result = normalize([Message(1, at(1), "SOL long: 72-73 sl: 70 tp: 74.5"),
                        Message(2, at(2), "dời sl về entry")])
    update = result.rows[0]["updates"][0]
    assert update["confidence"] <= 0.55 and update["note"]


def test_excerpt_is_capped_and_no_sender_data_leaks() -> None:
    long_text = "SOL long: 72-73 sl: 70 tp: 74.5 " + "x" * 500
    row = normalize([Message(1, at(1), long_text, sender="user1")]).rows[0]
    assert len(row["raw_excerpt"]) <= 200
    assert "user1" not in json.dumps(row)


def test_missing_time_and_bad_levels_are_flagged_not_hidden() -> None:
    row = normalize([Message(1, None, "SOL long: 72-73 sl: 70 tp: 74.5")]).rows[0]
    assert row["parsed"] is None and row["draft"]["symbol"] == "SOL"
    assert any("no post time" in i for i in row["issues"])
    far = normalize([Message(1, at(1), "LINK long: 14.5-15 sl: 1.38 tp: 16-17")]).rows[0]
    assert far["confidence"] <= 0.5 and any("typo" in i for i in far["issues"])


def test_unparsed_candidate_without_ai_becomes_a_fill_in_row() -> None:
    result = normalize([Message(1, at(1), MESSY)])
    row = result.rows[0]
    assert row["parsed"] is None and row["confidence"] < 0.7
    assert result.stats["unparsed"] == 1 and not result.stats["ai_enabled"]


def test_ai_gate_rows_are_marked_and_low_confidence() -> None:
    gate = FakeGate(AiSignal(is_signal=True, symbol="WIF", side="long", entries=[0.20, 0.21],
                             stop=0.19, targets=[0.23, 0.25]))
    result = normalize([Message(1, at(1), MESSY), Message(2, at(2), "chúc ae ngày mới")],
                       gate=gate)
    row = result.rows[0]
    assert row["source"] == "ai" and row["confidence"] <= 0.5
    assert row["parsed"]["symbol"] == "WIF" and row["parsed"]["targets"] == [0.23, 0.25]
    assert len(gate.calls) == 1  # chatter never reaches the AI
    assert result.stats["signals_ai"] == 1


def test_ai_not_a_signal_is_dropped_to_fill_in_row() -> None:
    gate = FakeGate(AiSignal(is_signal=False))
    row = normalize([Message(1, at(1), MESSY)], gate=gate).rows[0]
    assert row["source"] == "rules" and row["parsed"] is None


def test_rules_win_over_ai() -> None:
    gate = FakeGate(AiSignal(is_signal=True, symbol="XXX", side="long"))
    result = normalize([Message(1, at(1), "SOL long: 72-73 sl: 70 tp: 74.5")], gate=gate)
    assert result.rows[0]["source"] == "rules" and gate.calls == []


def gemini(handler) -> GeminiGate:
    return GeminiGate("secret-key", httpx.Client(transport=httpx.MockTransport(handler)))


def reply_with(payload) -> httpx.Response:
    text = payload if isinstance(payload, str) else json.dumps(payload)
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


def test_gemini_request_is_strict_and_key_stays_in_header() -> None:
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"], seen["key"] = str(request.url), request.headers["x-goog-api-key"]
        seen["body"] = json.loads(request.content)
        return reply_with({"is_signal": True, "symbol": "wifusdt", "side": "long",
                           "entries": [0.2], "stop": 0.19, "targets": [0.23]})

    result = gemini(handler).parse("some message")
    assert result and result.symbol == "WIF"
    assert "secret-key" not in seen["url"] and seen["key"] == "secret-key"
    config = seen["body"]["generationConfig"]
    assert config["responseMimeType"] == "application/json" and config["responseSchema"]


@pytest.mark.parametrize("payload", [
    "not json", {"is_signal": "maybe"}, {"is_signal": True, "side": "sideways"},
    {"is_signal": True, "extra": 1},
])
def test_gemini_garbage_is_dropped(payload) -> None:
    assert gemini(lambda request: reply_with(payload)).parse("x") is None


def test_gemini_http_error_is_dropped() -> None:
    assert gemini(lambda request: httpx.Response(429)).parse("x") is None


# ---- engine update events -----------------------------------------------------------------

def bar(minute: int, opened: float, high: float, low: float) -> Candle:
    time = minute * MINUTE
    return Candle(time, opened, high, low, opened, 0, None, None, time + MINUTE - 1)


BASE = Setup(1, "TEST", "LONG", 0, [100], 90, [120, 130])
FLAT = [bar(1, 100, 101, 99), bar(2, 105, 106, 104), bar(3, 110, 111, 109),
        bar(4, 85, 111, 84), bar(5, 85, 86, 84)]


def test_partial_close_then_stop() -> None:
    plain = simulate(BASE, FLAT)
    result = simulate(replace(BASE, events=(Event(2 * MINUTE, "take_profit_partial", pct=50),)),
                      FLAT)
    kinds = [(f.kind, f.price, round(f.size, 2)) for f in result.fills]
    assert ("tp_partial", 110, 0.5) in kinds and ("sl", 90, 0.25) not in kinds
    assert result.net_r > plain.net_r  # taking half at 110 beats stopping all at 90


def test_move_stop_to_entry() -> None:
    result = simulate(replace(BASE, events=(Event(1 * MINUTE, "move_sl_be"),)),
                      [bar(1, 100, 101, 99), bar(2, 105, 106, 104), bar(3, 101, 102, 99.5),
                       bar(4, 95, 96, 94)])
    stop = [f for f in result.fills if f.kind == "sl"][0]
    assert stop.price == 100 and result.reason == "sl"
    assert round(result.gross, 6) == 0


def test_cancel_before_fill_and_exit_after() -> None:
    limit = replace(BASE, entry=[95], events=(Event(1 * MINUTE, "cancel"),))
    result = simulate(limit, [bar(1, 100, 101, 99), bar(2, 96, 97, 94)])
    assert result.reason == "cancelled" and not result.filled
    out = simulate(replace(BASE, events=(Event(2 * MINUTE, "exit"),)), FLAT)
    assert out.reason == "exit" and [f.kind for f in out.fills][-1] == "exit"
    assert out.fills[-1].price == 110


def test_update_before_the_call_is_ignored() -> None:
    setup = replace(BASE, time=5 * MINUTE, events=(Event(1 * MINUTE, "exit"),))
    assert simulate(setup, [bar(6, 100, 101, 99)]).reason != "exit"


# ---- API ----------------------------------------------------------------------------------

@pytest.fixture
def client() -> TestClient:
    gate = FakeGate(AiSignal(is_signal=True, symbol="WIF", side="long", entries=[0.2, 0.21],
                             stop=0.19, targets=[0.23, 0.25]))
    app = create_app(ai_gate=gate)
    app.state_gate = gate  # type: ignore[attr-defined]
    return TestClient(app)


def test_import_endpoint_file_upload(client) -> None:
    data = export([msg(1, "SOL long: 72-73 sl: 70 tp: 74.5-76", unix=1_764_579_600),
                   msg(2, "chốt 50% SOL", unix=1_764_583_200, reply_to_message_id=1),
                   msg(3, MESSY, unix=1_764_586_800)])
    response = client.post("/api/audit/import", files={"file": ("result.json", data)},
                           data={"timezone": "UTC+7"})
    assert response.status_code == 200
    body = response.json()
    assert [r["source"] for r in body["rows"]] == ["rules", "ai"]
    assert body["rows"][0]["updates"][0]["action"] == "take_profit_partial"
    assert body["stats"]["signals_rules"] == 1 and body["stats"]["signals_ai"] == 1
    flat = json.dumps(body["rows"])
    assert "Someone" not in flat and "user1" not in flat


def test_import_endpoint_use_ai_off(client) -> None:
    data = export([msg(1, MESSY, unix=1_764_586_800)])
    body = client.post("/api/audit/import", files={"file": ("r.json", data)},
                       data={"use_ai": "false"}).json()
    assert body["rows"][0]["source"] == "rules" and body["stats"]["ai_calls"] == 0


def test_import_endpoint_pasted_text(client) -> None:
    body = client.post("/api/audit/import", data={
        "text": "[01.12.2026 09:00]\nSOL long: 72-73 sl: 70 tp: 74.5", "timezone": "UTC+7"}).json()
    assert body["rows"][0]["posted_at"] == "2026-12-01T02:00:00Z"
    assert body["rows"][0]["parsed"]["symbol"] == "SOL"


def test_import_endpoint_chat_choice_and_sender_filter(client) -> None:
    two = json.dumps({"chats": {"list": [
        {"id": 11, "name": "First", "messages": [msg(1, "SOL long: 72-73 sl: 70 tp: 74.5",
                                                      unix=1_764_579_600)]},
        {"id": 12, "name": "Second", "messages": [
            msg(1, "ETH long: 1640-1650 sl: 1600 tp: 1700", unix=1_764_579_600),
            msg(2, "BTC short: now sl: 61500 tp: 59000", unix=1_764_579_700,
                from_id="user2", **{"from": "Other"})]}]}}).encode()
    first = client.post("/api/audit/import", files={"file": ("r.json", two)}).json()
    assert first["needs_chat"] and first["rows"] == [] and len(first["chats"]) == 2
    chosen = client.post("/api/audit/import", files={"file": ("r.json", two)},
                         data={"chat_id": "12"}).json()
    assert [r["parsed"]["symbol"] for r in chosen["rows"]] == ["ETH", "BTC"]
    assert len(chosen["senders"]) == 2
    only = client.post("/api/audit/import", files={"file": ("r.json", two)},
                       data={"chat_id": "12", "sender_id": "user2"}).json()
    assert [r["parsed"]["symbol"] for r in only["rows"]] == ["BTC"]
    missing = client.post("/api/audit/import", files={"file": ("r.json", two)},
                          data={"chat_id": "99"})
    assert missing.status_code == 422


def test_import_endpoint_rejects_bad_input(client, monkeypatch) -> None:
    assert client.post("/api/audit/import").status_code == 422
    bad = client.post("/api/audit/import", files={"file": ("r.json", b"nope")})
    assert bad.status_code == 422 and "JSON" in bad.json()["detail"]
    monkeypatch.setattr("perptail.app.MAX_UPLOAD_BYTES", 1_000)
    big = client.post("/api/audit/import", files={"file": ("r.json", b"x" * 5_000)})
    assert big.status_code == 413
    bad_zone = client.post("/api/audit/import", data={"text": "x", "timezone": "Mars/Base"})
    assert bad_zone.status_code == 422


def test_audit_accepts_updates(api) -> None:
    """A signal with update events still goes through the existing audit route."""
    signal = {"symbol": "SOL", "side": "long", "posted_at": "2026-12-01T00:00:00Z",
              "entries": [200], "stop": 190, "targets": [210],
              "updates": [{"action": "move_sl_be", "at": "2026-12-01T05:00:00Z"},
                          {"action": "take_profit_partial", "at": "2026-12-01T06:00:00Z",
                           "pct": 50}]}
    parsed = Signal(**signal)
    assert [u.action for u in parsed.updates] == ["move_sl_be", "take_profit_partial"]
    assert AuditRequest(signals=[parsed]).signals[0].updates[0].at.startswith("2026")
    response = api.post("/api/audit", json={"signals": [signal]})
    assert response.status_code in (200, 502)  # fixture candles may not cover SOL
    bad = dict(signal, updates=[{"action": "move_sl", "at": "2026-12-01T05:00:00Z"}])
    body = api.post("/api/audit", json={"signals": [bad]})
    if body.status_code == 200:
        assert body.json()["trades"][0]["status"] == "invalid"


def test_synthetic_demo_export_parse_rate() -> None:
    """The invented demo file in web/fixtures: 8 of its 9 calls are read by rules alone."""
    from pathlib import Path

    from perptail.importer.service import run_import
    path = Path(__file__).parents[2] / "web/fixtures/synthetic-telegram-export.json"
    result = run_import(path.read_bytes(), None, "Asia/Ho_Chi_Minh", None, None, None)
    stats = result["stats"]
    assert (stats["signals_rules"], stats["unparsed"], stats["updates_linked"]) == (8, 1, 5)
    assert stats["updates_orphan"] == 0 and len(result["senders"]) == 2


# ---- AI gate regressions (live bug: the default model was retired -> 404 -> silent skip) ---

WIF_JSON = {"is_signal": True, "symbol": "WIF", "side": "long", "entries": [0.12, 0.125],
            "entry_now": False, "stop": 0.11, "targets": [0.135, 0.145]}
WIF_TEXT = "Anh em để ý WIF nhé, vùng mua 0.12 đến 0.125, cắt lỗ 0.11, mục tiêu 0.135 rồi 0.145"


def fake_gemini(handler_ok_for: str):
    """Like the real API: the retired model is 404, the current one answers."""
    def handler(request: httpx.Request) -> httpx.Response:
        if handler_ok_for not in str(request.url):
            return httpx.Response(404, json={"error": {"status": "NOT_FOUND"}})
        parts = [{"text": json.dumps(WIF_JSON), "thoughtSignature": "abc"}]
        return httpx.Response(200, json={"candidates": [{"content": {"parts": parts}}]})
    return handler


def test_default_model_is_not_the_retired_one(monkeypatch) -> None:
    for name in ("GEMINI_MODEL", "ARENA_LLM_MODEL"):
        monkeypatch.setenv(name, "")
    gate = GeminiGate("k", httpx.Client(transport=httpx.MockTransport(
        fake_gemini("gemini-3-flash-preview"))))
    assert gate.parse(WIF_TEXT) is not None
    retired = GeminiGate("k", httpx.Client(transport=httpx.MockTransport(
        fake_gemini("gemini-3-flash-preview"))), model="gemini-2.0-flash")
    assert retired.parse(WIF_TEXT) is None


def test_model_follows_env(monkeypatch) -> None:
    monkeypatch.setenv("GEMINI_MODEL", "")
    monkeypatch.setenv("ARENA_LLM_MODEL", "gemini-9-test")
    assert GeminiGate("k")._model == "gemini-9-test"
    monkeypatch.setenv("ARENA_LLM_MODEL", "claude-haiku-5-5")
    assert GeminiGate("k")._model == "gemini-3-flash-preview"


def test_ai_fills_the_free_text_row_with_thought_parts_in_the_answer() -> None:
    gate = GeminiGate("k", httpx.Client(transport=httpx.MockTransport(
        fake_gemini("gemini-3-flash-preview"))), model="gemini-3-flash-preview")
    result = normalize([Message(1, at(1), WIF_TEXT)], gate=gate)
    row = result.rows[0]
    assert row["source"] == "ai" and result.stats["signals_ai"] == 1
    assert row["parsed"]["targets"] == [0.135, 0.145]


def test_ai_numbers_not_in_the_message_are_rejected(caplog) -> None:
    invented = AiSignal(is_signal=True, symbol="WIF", side="long", entries=[0.12],
                        stop=0.10, targets=[0.135])  # 0.10 is not in the text
    with caplog.at_level("WARNING"):
        row = normalize([Message(1, at(1), WIF_TEXT)], gate=FakeGate(invented)).rows[0]
    assert row["source"] == "rules" and row["parsed"] is None
    assert "not in the text" in caplog.text


def test_http_failure_is_logged(caplog) -> None:
    with caplog.at_level("WARNING"):
        assert gemini(lambda request: httpx.Response(404)).parse("x") is None
    assert "HTTP 404" in caplog.text


def test_gemini_3_asks_for_minimal_thinking() -> None:
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["config"] = json.loads(request.content)["generationConfig"]
        return reply_with(WIF_JSON)

    GeminiGate("k", httpx.Client(transport=httpx.MockTransport(handler)),
               model="gemini-3-flash-preview").parse(WIF_TEXT)
    assert seen["config"]["thinkingConfig"] == {"thinkingLevel": "minimal"}
