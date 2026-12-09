"""Offline tests for perptail.arena.rationale (Grounded AI Persona Gate)."""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
import pytest

from perptail.arena.rationale import (
    ANTHROPIC_MESSAGES_URL,
    DEFAULT_MODEL,
    PERSONAS,
    evaluate,
    is_rationale_grounded,
)

SAMPLE_CANDIDATE = {
    "symbol": "SOL",
    "side": "long",
    "entry": 999.99,  # intentionally NOT in snapshot to verify prompt passes ONLY snapshot
    "stop": 888.88,
    "targets": [1111.11],
}

SAMPLE_SNAPSHOT = {
    "symbol": "SOL",
    "timeframe": "15m",
    "as_of": "2026-12-09T12:00:00Z",
    "price": 182.456,
    "funding_rate": 0.0006,
    "funding_apr": 0.5256,
    "funding_interval_h": 8,
    "volume_24h_usd": 125_000_000,
    "open_interest_usd": 45_230_000,
    "rsi_14": 74.23,
    "adx_14": 28.4,
    "gt_score": 89.6,
}


def _mock_client(
    handler: Any,
) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


def _anthropic_ok(text: str) -> httpx.Response:
    return httpx.Response(
        200,
        json={"id": "msg_test", "content": [{"type": "text", "text": text}]},
    )


def test_no_api_key_falls_back_deterministically(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    called = False

    def fail_if_called(request: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(500)

    res = evaluate(
        "funding-longtail",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(fail_if_called),
    )
    assert not called
    assert res["decision"] == "APPROVE"
    assert res["model"] is None
    assert "SOL" in res["rationale"]
    assert "182.456" in res["rationale"]
    assert is_rationale_grounded(res["rationale"], SAMPLE_SNAPSHOT)


def test_valid_grounded_response_and_prompt_isolation(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-secret-do-not-leak")
    monkeypatch.delenv("ARENA_LLM_MODEL", raising=False)
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["headers"] = dict(request.headers)
        seen["body"] = json.loads(request.content.decode("utf-8"))
        answer = json.dumps({
            "decision": "REDUCE_SIZE",
            "rationale": (
                "Funding is +0.06% over 8h (52.6% APR) and RSI(14) sits at 74.2 on 15m. "
                "Open interest is $45.2M with GT score 89.6, so trim size."
            ),
        })
        return _anthropic_ok(answer)

    res = evaluate(
        "funding-longtail",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
    )
    assert res["decision"] == "REDUCE_SIZE"
    assert res["model"] == DEFAULT_MODEL
    assert "74.2" in res["rationale"]

    assert seen["url"] == ANTHROPIC_MESSAGES_URL
    assert seen["headers"]["x-api-key"] == "sk-ant-test-secret-do-not-leak"
    assert seen["body"]["model"] == DEFAULT_MODEL
    assert PERSONAS["funding-longtail"] in seen["body"]["system"]
    # User message passes ONLY the canonical snapshot JSON — candidate-only numbers excluded.
    assert len(seen["body"]["messages"]) == 1
    user_content = seen["body"]["messages"][0]["content"]
    assert json.loads(user_content) == SAMPLE_SNAPSHOT
    assert "999.99" not in user_content
    assert "888.88" not in user_content


def test_custom_model_env_is_used(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test")
    monkeypatch.setenv("ARENA_LLM_MODEL", "claude-sonnet-4-5")

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        assert body["model"] == "claude-sonnet-4-5"
        return _anthropic_ok(json.dumps({
            "decision": "REJECT",
            "rationale": "Price is 182.46 while RSI(14) is 74.2.",
        }))

    res = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
    )
    assert res["decision"] == "REJECT"
    assert res["model"] == "claude-sonnet-4-5"


@pytest.mark.parametrize("bad_rationale", [
    "Price is 215.0 and looks overextended.",  # invented number
    "RSI(14) is 74.9, too high.",  # outside half-ULP rounding of 74.23
    "Funding is -0.06% over 8h.",  # wrong sign (snapshot is +0.0006)
    "Setup looks risky right now.",  # quotes zero numbers when snapshot has numbers
    "Price is 182.5. RSI is 74.2. ADX is 28.4. GT score is 89.6.",  # 4 sentences (> max 3)
])
def test_ungrounded_or_verbose_rationale_falls_back(
    monkeypatch: pytest.MonkeyPatch,
    bad_rationale: str,
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test")

    def handler(_: httpx.Request) -> httpx.Response:
        return _anthropic_ok(json.dumps({"decision": "REJECT", "rationale": bad_rationale}))

    res = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
    )
    assert res["decision"] == "APPROVE"
    assert res["model"] is None


@pytest.mark.parametrize("bad_text", [
    "not json at all",
    '```json\n{"decision":"REJECT","rationale":"Price 182.5."}\n```',
    '{"decision":"BUY","rationale":"Price 182.5."}',
    '{"decision":"REJECT","rationale":""}',
    '{"decision":"REJECT","rationale":"Price 182.5.","extra":1}',
])
def test_invalid_json_or_schema_falls_back(
    monkeypatch: pytest.MonkeyPatch,
    bad_text: str,
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test")

    def handler(_: httpx.Request) -> httpx.Response:
        return _anthropic_ok(bad_text)

    res = evaluate(
        "limit-pullback-regime",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
    )
    assert res["decision"] == "APPROVE"
    assert res["model"] is None


def test_timeout_and_http_error_fall_back_without_leaking_key(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret = "sk-ant-super-secret-value-12345"
    monkeypatch.setenv("ANTHROPIC_API_KEY", secret)
    caplog.set_level(logging.WARNING)

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    res1 = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(timeout_handler),
    )
    assert res1["decision"] == "APPROVE" and res1["model"] is None

    res2 = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(lambda _: httpx.Response(503, text="overloaded")),
    )
    assert res2["decision"] == "APPROVE" and res2["model"] is None
    assert secret not in res1["rationale"]
    assert secret not in res2["rationale"]
    assert secret not in caplog.text


def test_grounding_handles_negative_percent_and_empty_snapshot() -> None:
    neg_snap = {"symbol": "ETH", "funding_rate": -0.0003, "price": 3200}
    assert is_rationale_grounded("ETH price 3,200 with funding -0.03%.", neg_snap)
    assert not is_rationale_grounded("ETH price 3,200 with funding +0.03%.", neg_snap)
    # Empty snapshot never raises.
    res = evaluate("unknown-agent", {}, {})
    assert res["decision"] == "APPROVE" and res["model"] is None
    assert isinstance(res["rationale"], str) and res["rationale"].endswith(".")
