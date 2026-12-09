/** Offline cross-language parity tests for lib/proofOfCheck.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MAX_MEMO_BYTES,
  canonicalizeJson,
  sha256Hex,
  utf8ByteLength,
} from "./proofOfCheck.ts";

// Shared cross-language test vector — MUST match api/tests/test_arena_memo.py verbatim!
const CROSS_LANG_PAYLOAD = {
  v: 1,
  app: "perptail",
  kind: "risk",
  recorded_at: "2026-12-09T12:00:00Z",
  agent: "confluence-guarded",
  setup: {
    venue: "pacifica",
    symbol: "SOL",
    side: "long",
    entry: 182.5,
    stop: 175.25,
    targets: [188.5, 195.75, 204],
    account_usd: 10000,
    risk_pct: 0.01,
    leverage: 10,
    hold_hours: 72,
  },
  risk: {
    blocked: false,
    note: "CoinGecko × Pacifica — verified",
    checks: [
      { ok: true, id: "leverage", hard: true },
      { ok: true, id: "funding_drag", hard: true },
    ],
  },
  token_security: null,
};

const EXPECTED_CANONICAL =
  '{"agent":"confluence-guarded","app":"perptail","kind":"risk",' +
  '"recorded_at":"2026-12-09T12:00:00Z",' +
  '"risk":{"blocked":false,"checks":[' +
  '{"hard":true,"id":"leverage","ok":true},' +
  '{"hard":true,"id":"funding_drag","ok":true}],' +
  '"note":"CoinGecko × Pacifica — verified"},' +
  '"setup":{"account_usd":10000,"entry":182.5,"hold_hours":72,"leverage":10,' +
  '"risk_pct":0.01,"side":"long","stop":175.25,"symbol":"SOL",' +
  '"targets":[188.5,195.75,204],"venue":"pacifica"},' +
  '"token_security":null,"v":1}';

const EXPECTED_SHA256 =
  "10f67bb46513db6ec5ddc239cadcff5aae88405b83b5f9e0c318372e62cc0011";

test("cross-language vector: canonicalizeJson and sha256Hex match Python arena/memo.py", async () => {
  const canonical = canonicalizeJson(CROSS_LANG_PAYLOAD);
  assert.equal(canonical, EXPECTED_CANONICAL);

  const digest = await sha256Hex(canonical);
  assert.equal(digest, EXPECTED_SHA256);
});

test("RiskProofMemo shape produced by Python arena/memo.py fits <= 566 UTF-8 bytes", () => {
  const memoText = JSON.stringify({
    app: "perptail",
    v: 1,
    kind: "risk",
    sym: "SOL",
    side: "long",
    entry: 182.5,
    sl: 175.25,
    tp: [188.5, 195.75, 204],
    risk_pct: 0.01,
    verdict: "pass",
    checks: "hard 2/2 soft 0/0",
    agent: "confluence-guarded",
    sha256: EXPECTED_SHA256,
  });
  assert.ok(utf8ByteLength(memoText) <= MAX_MEMO_BYTES);
  const parsed = JSON.parse(memoText) as Record<string, unknown>;
  assert.equal(parsed.app, "perptail");
  assert.equal(parsed.kind, "risk");
  assert.equal(parsed.sha256, EXPECTED_SHA256);
});
