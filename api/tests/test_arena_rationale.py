"""Offline tests for perptail.arena.rationale (Grounded AI Persona Gate)."""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
import pytest

import perptail.config as perptail_config
from perptail.arena.rationale import (
    ANTHROPIC_MESSAGES_URL,
    DEFAULT_MODEL,
    GEMINI_API_BASE,
    GEMINI_RESPONSE_SCHEMA,
    PERSONAS,
    CycleBudget,
    cycle_budget,
    end_cycle,
    evaluate,
    is_rationale_grounded,
    pick_gemini_flash_model,
    reset_model_cache,
)


@pytest.fixture(autouse=True)
def _isolate_gate_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep offline tests isolated from any local `.env`, cached model, or cycle state."""
    monkeypatch.setattr(perptail_config, "_loaded", True)
    for var in (
        "GEMINI_API_KEY",
        "ANTHROPIC_API_KEY",
        "ARENA_LLM_MODEL",
        "ARENA_LLM_MAX_CALLS_PER_CYCLE",
    ):
        monkeypatch.delenv(var, raising=False)
    reset_model_cache()
    end_cycle()
    yield
    reset_model_cache()
    end_cycle()

SAMPLE_CANDIDATE = {
    "symbol": "SOL",
    "side": "long",
    "entry": 999.99,  # trade-plan numbers reach the model only inside `proposed_trade`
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


def _gemini_models_ok(models: list[dict[str, Any]] | None = None) -> httpx.Response:
    default_models = [
        {
            "name": "models/gemini-1.5-flash",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.0-flash",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.5-pro",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.5-flash-preview-tts",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.5-flash-image-preview",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.5-flash-lite",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.5-flash-preview-05-20",
            "supportedGenerationMethods": ["generateContent"],
        },
        {
            "name": "models/gemini-2.5-flash",
            "supportedGenerationMethods": ["generateContent", "countTokens"],
        },
        {
            "name": "models/gemini-3.0-flash",
            "supportedGenerationMethods": ["embedContent"],  # no generateContent
        },
    ]
    return httpx.Response(200, json={"models": default_models if models is None else models})


def _gemini_ok(text: str, *, include_thought: bool = False) -> httpx.Response:
    parts: list[dict[str, Any]] = []
    if include_thought:
        parts.append({"text": "Internal reasoning mentioning 99999.", "thought": True})
    parts.append({"text": text})
    return httpx.Response(
        200,
        json={"candidates": [{"content": {"role": "model", "parts": parts}}]},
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
    # User message = the snapshot plus the trade being judged (side, entry, stop, targets),
    # and nothing else from the candidate (no symbol duplication, no notes).
    assert len(seen["body"]["messages"]) == 1
    sent = json.loads(seen["body"]["messages"][0]["content"])
    trade = sent.pop("proposed_trade")
    assert sent == SAMPLE_SNAPSHOT
    assert trade == {"side": "LONG", "entry": 999.99, "stop": 888.88, "targets": [1111.11]}
    assert "LONG or SHORT" in seen["body"]["system"]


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


def test_gemini_success_priority_schema_and_prompt_isolation(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret = "AIza-test-gemini-secret-do-not-leak"
    monkeypatch.setenv("GEMINI_API_KEY", secret)
    # Even when Anthropic is also set, Gemini takes priority.
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-should-not-be-used")
    caplog.set_level(logging.INFO)
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append({
            "method": request.method,
            "url": str(request.url),
            "headers": dict(request.headers),
            "body": json.loads(request.content.decode("utf-8")) if request.content else None,
        })
        if request.method == "GET" and request.url.path.endswith("/models"):
            return _gemini_models_ok()
        if request.method == "POST" and request.url.path.endswith(
            "/models/gemini-2.5-flash:generateContent"
        ):
            answer = json.dumps({
                "decision": "REDUCE_SIZE",
                "rationale": (
                    "Funding is +0.06% over 8h (52.6% APR) and RSI(14) sits at 74.2 on 15m. "
                    "Open interest is $45.2M with GT score 89.6, so trim size."
                ),
            })
            return _gemini_ok(answer, include_thought=True)
        return httpx.Response(404)

    res = evaluate(
        "funding-longtail",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
    )
    assert res["decision"] == "REDUCE_SIZE"
    assert res["model"] == "gemini-2.5-flash"
    assert "74.2" in res["rationale"]
    assert "99999" not in res["rationale"]
    assert "gemini-2.5-flash" in caplog.text

    assert len(calls) == 2
    list_call, gen_call = calls
    assert list_call["method"] == "GET"
    assert list_call["headers"]["x-goog-api-key"] == secret
    assert secret not in list_call["url"]

    assert gen_call["url"] == f"{GEMINI_API_BASE}/models/gemini-2.5-flash:generateContent"
    assert gen_call["headers"]["x-goog-api-key"] == secret
    assert secret not in gen_call["url"]
    assert secret not in caplog.text

    body = gen_call["body"]
    assert PERSONAS["funding-longtail"] in body["systemInstruction"]["parts"][0]["text"]
    assert body["generationConfig"]["responseMimeType"] == "application/json"
    assert body["generationConfig"]["responseSchema"] == GEMINI_RESPONSE_SCHEMA
    assert body["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 0}
    sent = json.loads(body["contents"][0]["parts"][0]["text"])
    assert sent.pop("proposed_trade")["side"] == "LONG"
    assert sent == SAMPLE_SNAPSHOT


def test_gemini_model_autopick_caches_and_honors_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _model(name: str) -> dict[str, Any]:
        return {"name": f"models/{name}", "supportedGenerationMethods": ["generateContent"]}

    assert (
        pick_gemini_flash_model([
            _model("gemini-2.0-flash-001"),
            _model("gemini-2.0-flash-002"),
            _model("gemini-2.0-flash-exp"),
            _model("gemini-2.0-flash-thinking-exp"),
        ])
        == "gemini-2.0-flash-002"
    )
    assert (
        pick_gemini_flash_model([
            _model("gemini-2.0-flash"),
            _model("gemini-2.5-flash-preview-04-17"),
            _model("gemini-2.5-flash-preview-05-20"),
        ])
        == "gemini-2.5-flash-preview-05-20"
    )

    monkeypatch.setenv("GEMINI_API_KEY", "AIza-cache-key")
    list_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal list_calls
        if request.method == "GET":
            list_calls += 1
            return _gemini_models_ok()
        return _gemini_ok(
            json.dumps({"decision": "APPROVE", "rationale": "Price is 182.46 with ADX 28.4."})
        )

    client = _mock_client(handler)
    r1 = evaluate("confluence-guarded", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)
    r2 = evaluate("funding-longtail", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)
    assert r1["model"] == "gemini-2.5-flash"
    assert r2["model"] == "gemini-2.5-flash"
    assert list_calls == 1  # cached after first ListModels call

    # Explicit ARENA_LLM_MODEL skips ListModels altogether and normalizes `models/` prefix.
    monkeypatch.setenv("ARENA_LLM_MODEL", "models/gemini-2.0-flash")
    seen_urls: list[str] = []

    def override_handler(request: httpx.Request) -> httpx.Response:
        seen_urls.append(str(request.url))
        return _gemini_ok(
            json.dumps({"decision": "APPROVE", "rationale": "Price is 182.46 with RSI 74.2."})
        )

    r3 = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(override_handler),
    )
    assert r3["model"] == "gemini-2.0-flash"
    assert seen_urls == [f"{GEMINI_API_BASE}/models/gemini-2.0-flash:generateContent"]


def test_gemini_ungrounded_number_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-test-key")
    monkeypatch.setenv("ARENA_LLM_MODEL", "gemini-2.5-flash")

    def handler(_: httpx.Request) -> httpx.Response:
        return _gemini_ok(
            json.dumps({
                "decision": "REJECT",
                "rationale": "Price jumped to 215.0, far above the snapshot.",
            })
        )

    res = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
    )
    assert res["decision"] == "APPROVE"
    assert res["model"] is None
    assert is_rationale_grounded(res["rationale"], SAMPLE_SNAPSHOT)


def test_gemini_429_falls_back_for_rest_of_cycle(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = "AIza-429-secret"
    monkeypatch.setenv("GEMINI_API_KEY", secret)
    monkeypatch.setenv("ARENA_LLM_MODEL", "gemini-2.5-flash")
    http_calls = 0

    def rate_limited_handler(_: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        return httpx.Response(429, json={"error": {"message": "RESOURCE_EXHAUSTED"}})

    with cycle_budget():
        r1 = evaluate(
            "confluence-guarded",
            SAMPLE_CANDIDATE,
            SAMPLE_SNAPSHOT,
            client=_mock_client(rate_limited_handler),
        )
        r2 = evaluate(
            "funding-longtail",
            SAMPLE_CANDIDATE,
            SAMPLE_SNAPSHOT,
            client=_mock_client(rate_limited_handler),
        )

    assert r1["decision"] == "APPROVE" and r1["model"] is None
    assert r2["decision"] == "APPROVE" and r2["model"] is None
    assert http_calls == 1  # second agent skipped HTTP after 429 tripped the cycle

    # A fresh cycle can call Gemini again.
    ok_calls = 0

    def ok_handler(_: httpx.Request) -> httpx.Response:
        nonlocal ok_calls
        ok_calls += 1
        return _gemini_ok(
            json.dumps({"decision": "APPROVE", "rationale": "SOL price 182.46, GT score 89.6."})
        )

    with cycle_budget():
        r3 = evaluate(
            "funding-longtail",
            SAMPLE_CANDIDATE,
            SAMPLE_SNAPSHOT,
            client=_mock_client(ok_handler),
        )
    assert r3["decision"] == "APPROVE" and r3["model"] == "gemini-2.5-flash"
    assert ok_calls == 1


def test_gemini_list_models_429_trips_cycle_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-list-429")
    calls = 0

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(429)

    budget = CycleBudget(max_calls=10)
    r1 = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
        budget=budget,
    )
    r2 = evaluate(
        "limit-pullback-regime",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(handler),
        budget=budget,
    )
    assert r1["model"] is None and r2["model"] is None
    assert budget.rate_limited is True
    assert calls == 1


def test_cycle_caps_per_agent_and_global_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-cap-test")
    monkeypatch.setenv("ARENA_LLM_MODEL", "gemini-2.5-flash")
    monkeypatch.setenv("ARENA_LLM_MAX_CALLS_PER_CYCLE", "2")
    http_calls = 0

    def ok_handler(_: httpx.Request) -> httpx.Response:
        nonlocal http_calls
        http_calls += 1
        return _gemini_ok(
            json.dumps({"decision": "APPROVE", "rationale": "SOL price 182.46, ADX 28.4."})
        )

    client = _mock_client(ok_handler)
    with cycle_budget():
        # Agent A first call succeeds; second call in same cycle hits per-agent cap (1).
        a1 = evaluate("confluence-guarded", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)
        a2 = evaluate("confluence-guarded", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)
        # Agent B succeeds (total calls = 2 == ARENA_LLM_MAX_CALLS_PER_CYCLE).
        b1 = evaluate("limit-pullback-regime", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)
        # Agent C hits global cap (2) and falls back without calling HTTP.
        c1 = evaluate("funding-longtail", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)

    assert a1["model"] == "gemini-2.5-flash"
    assert a2["model"] is None
    assert b1["model"] == "gemini-2.5-flash"
    assert c1["model"] is None
    assert http_calls == 2


def test_gemini_errors_never_leak_key(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret = "AIza-super-secret-value-98765"
    monkeypatch.setenv("GEMINI_API_KEY", secret)
    monkeypatch.setenv("ARENA_LLM_MODEL", "gemini-2.5-flash")
    caplog.set_level(logging.WARNING)

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout(f"timeout for {secret}", request=request)

    res = evaluate(
        "confluence-guarded",
        SAMPLE_CANDIDATE,
        SAMPLE_SNAPSHOT,
        client=_mock_client(timeout_handler),
    )
    assert res["decision"] == "APPROVE" and res["model"] is None
    assert secret not in res["rationale"]
    assert secret not in caplog.text


def test_gemini_autopick_evicts_unhealthy_model_and_sets_v3_thinking_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-evict-test")
    list_calls = 0
    seen_configs: dict[str, dict[str, Any]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal list_calls
        if request.method == "GET":
            list_calls += 1
            return _gemini_models_ok([
                {
                    "name": "models/gemini-3.8-flash",
                    "supportedGenerationMethods": ["generateContent"],
                },
                {
                    "name": "models/gemini-3-flash-preview",
                    "supportedGenerationMethods": ["generateContent"],
                },
            ])
        body = json.loads(request.content.decode("utf-8"))
        if "gemini-3.8-flash" in request.url.path:
            seen_configs["gemini-3.8-flash"] = body["generationConfig"]
            return httpx.Response(503)
        seen_configs["gemini-3-flash-preview"] = body["generationConfig"]
        return _gemini_ok(
            json.dumps({"decision": "APPROVE", "rationale": "SOL price 182.46, ADX 28.4."})
        )

    client = _mock_client(handler)
    r1 = evaluate("confluence-guarded", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)
    r2 = evaluate("funding-longtail", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT, client=client)

    assert r1["model"] is None  # 503 fell back cleanly
    assert r2["model"] == "gemini-3-flash-preview"  # stepped to next ranked Flash model
    assert list_calls == 1  # ListModels was NOT called a second time
    assert seen_configs["gemini-3.8-flash"]["thinkingConfig"] == {"thinkingLevel": "minimal"}
    assert seen_configs["gemini-3-flash-preview"]["thinkingConfig"] == {"thinkingLevel": "minimal"}


# ---- shared Gemini client: model, timeout, thinking, ai_fallback ---------------------------

GOOD_ANSWER = json.dumps({
    "decision": "APPROVE",
    "rationale": "Funding is +0.06% over 8h and the price is 182.456 on 15m.",
})


def test_gemini_gate_flags_fallback_and_logs_reason(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-secret")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3-flash-preview")
    seen: dict[str, Any] = {}

    def ok(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        seen["timeout"] = request.extensions.get("timeout")
        return _gemini_ok(GOOD_ANSWER, include_thought=True)

    real = evaluate("confluence-guarded", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT,
                    client=_mock_client(ok))
    assert real["fallback"] is False and real["model"] == "gemini-3-flash-preview"
    assert seen["body"]["generationConfig"]["thinkingConfig"] == {"thinkingLevel": "minimal"}
    assert seen["timeout"]["read"] == 30.0  # the old 15 s timeout cut real answers off

    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    with caplog.at_level(logging.WARNING):
        fallback = evaluate("confluence-guarded", SAMPLE_CANDIDATE, SAMPLE_SNAPSHOT,
                            client=_mock_client(slow))
    assert fallback["fallback"] is True and fallback["model"] is None
    assert "timeout" in caplog.text and "gemini-3-flash-preview" in caplog.text
    assert "AIza-secret" not in caplog.text


def test_arena_and_importer_resolve_the_same_model(monkeypatch: pytest.MonkeyPatch) -> None:
    from perptail.gemini import configured_model, explicit_model
    monkeypatch.setenv("ARENA_LLM_MODEL", "gemini-9-test")
    assert explicit_model() == "gemini-9-test" == configured_model()
    monkeypatch.setenv("GEMINI_MODEL", "models/gemini-8-test")
    assert configured_model() == "gemini-8-test"
    monkeypatch.delenv("GEMINI_MODEL")
    monkeypatch.setenv("ARENA_LLM_MODEL", "claude-haiku-5-5")
    assert explicit_model() is None and configured_model() == "gemini-3-flash-preview"


def test_short_side_reaches_model_and_trade_numbers_are_grounded(
        monkeypatch: pytest.MonkeyPatch) -> None:
    """Regression 2026-12-14: the gate never saw the side and judged shorts as longs."""
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test")
    monkeypatch.delenv("ARENA_LLM_MODEL", raising=False)
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content.decode("utf-8"))
        return _anthropic_ok(json.dumps({
            "decision": "APPROVE",
            "rationale": "Short from 999.99 with stop 888.88 fits the bearish 15m trend.",
        }))

    short = {**SAMPLE_CANDIDATE, "side": "short"}
    res = evaluate("confluence-guarded", short, SAMPLE_SNAPSHOT, client=_mock_client(handler))
    sent = json.loads(seen["body"]["messages"][0]["content"])
    assert sent["proposed_trade"]["side"] == "SHORT"
    # numbers quoted from proposed_trade pass the grounding check (not a fallback)
    assert res["model"] == DEFAULT_MODEL
    assert res["decision"] == "APPROVE"
