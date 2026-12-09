/** Offline unit tests for lib/arena.ts and web/fixtures/arena.json integrity. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  SMALL_SAMPLE_THRESHOLD,
  buildArenaTradeHref,
  buildSolanaDevnetTxUrl,
  canSendSignalToTrade,
  extractEquitySeries,
  extractFeedSignals,
  formatSignedPctPoints,
  formatUptimeHours,
  isSmallSample,
  normalizeArenaAgentDetail,
  normalizeArenaOverview,
  normalizeArenaSignal,
  normalizeCoinGeckoSources,
  normalizeGuardrailReasons,
  normalizePnlPct,
} from "./arena.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("isSmallSample flags n < 30 or explicit small_sample=true", () => {
  assert.equal(SMALL_SAMPLE_THRESHOLD, 30);
  assert.equal(isSmallSample(0), true);
  assert.equal(isSmallSample(29), true);
  assert.equal(isSmallSample(30), false);
  assert.equal(isSmallSample(45), false);
  assert.equal(isSmallSample(45, true), true);
  assert.equal(isSmallSample(null), true);
});

test("canSendSignalToTrade allows ONLY OPEN + guardrail_passed with positive entry & stop", () => {
  assert.equal(
    canSendSignalToTrade({
      status: "OPEN",
      guardrail_passed: true,
      entry_price: 200,
      stop_loss: 190,
    }),
    true
  );

  // Blocked or failed guardrail must NEVER be sendable to trade
  assert.equal(
    canSendSignalToTrade({
      status: "OPEN",
      guardrail_passed: false,
      entry_price: 200,
      stop_loss: 190,
    }),
    false
  );
  assert.equal(
    canSendSignalToTrade({
      status: "BLOCKED",
      guardrail_passed: false,
      entry_price: 200,
      stop_loss: 190,
    }),
    false
  );
  assert.equal(
    canSendSignalToTrade({
      status: "CLOSED_TP",
      guardrail_passed: true,
      entry_price: 200,
      stop_loss: 190,
    }),
    false
  );
  assert.equal(
    canSendSignalToTrade({
      status: "CLOSED_SL",
      guardrail_passed: true,
      entry_price: 200,
      stop_loss: 190,
    }),
    false
  );
  assert.equal(
    canSendSignalToTrade({
      status: "HOLD",
      guardrail_passed: true,
      entry_price: 200,
      stop_loss: 190,
    }),
    false
  );
  assert.equal(
    canSendSignalToTrade({
      status: "OPEN",
      guardrail_passed: true,
      entry_price: null,
      stop_loss: 190,
    }),
    false
  );
});

test("buildArenaTradeHref passes from=arena&historical=1 for carryOver re-anchoring", () => {
  const signal = normalizeArenaSignal({
    id: 101,
    agent_slug: "confluence-guarded",
    mode: "forward",
    symbol: "sol",
    side: "long",
    status: "OPEN",
    entry_price: 200,
    stop_loss: 190,
    targets: [210, 220, 230],
    leverage: 5,
    risk_pct: 0.01,
    guardrail_passed: true,
    opened_at: "2026-12-09T04:00:00Z",
  });

  const href = buildArenaTradeHref(signal);
  assert.ok(href);
  const url = new URL(href, "http://localhost");
  assert.equal(url.pathname, "/trade");
  assert.equal(url.searchParams.get("symbol"), "SOL");
  assert.equal(url.searchParams.get("side"), "long");
  assert.equal(url.searchParams.get("entry"), "200");
  assert.equal(url.searchParams.get("stop"), "190");
  assert.equal(url.searchParams.get("targets"), "210,220,230");
  assert.equal(url.searchParams.get("from"), "arena");
  assert.equal(url.searchParams.get("historical"), "1");
  assert.equal(url.searchParams.get("venue"), "pacifica");
  assert.equal(url.searchParams.get("risk_pct"), "1");

  // Returns null if guardrail failed
  const blockedHref = buildArenaTradeHref({
    ...signal,
    guardrail_passed: false,
  });
  assert.equal(blockedHref, null);
});

test("buildSolanaDevnetTxUrl always targets Solana Explorer devnet", () => {
  const url = buildSolanaDevnetTxUrl("5abc123Sig");
  assert.equal(
    url,
    "https://explorer.solana.com/tx/5abc123Sig?cluster=devnet"
  );
  assert.ok(url.includes("cluster=devnet"));
});

test("normalizeArenaSignal handles missing fields and JSON-stringified columns gracefully", () => {
  const signal = normalizeArenaSignal({
    id: 7,
    slug: "funding-longtail",
    symbol: "jup",
    side: "short",
    status: "blocked",
    entry_price: "1.25",
    stop_loss: "1.4",
    targets_json: "[1.1, 1.0]",
    guardrail_passed: 0,
    guardrail_reasons_json: JSON.stringify([
      { check_id: "funding_drag", hard: true, message: "Funding too high" },
    ]),
    coingecko_sources_json: JSON.stringify([
      { endpoint: "/api/v3/derivatives", fetched_at_utc: "2026-12-09T00:00:00Z" },
    ]),
  });

  assert.equal(signal.agent_slug, "funding-longtail");
  assert.equal(signal.symbol, "JUP");
  assert.equal(signal.side, "short");
  assert.equal(signal.status, "BLOCKED");
  assert.equal(signal.entry_price, 1.25);
  assert.deepEqual(signal.targets, [1.1, 1.0]);
  assert.equal(signal.guardrail_passed, false);
  assert.equal(signal.guardrail_reasons?.length, 1);
  assert.equal(signal.coingecko_sources?.length, 1);
  assert.equal(signal.coingecko_sources?.[0]?.endpoint, "/api/v3/derivatives");
});

test("normalizePnlPct handles both percentage points and decimal rates", () => {
  assert.equal(normalizePnlPct(5.0, 10500, 10000), 5.0);
  assert.equal(normalizePnlPct(0.05, 10500, 10000), 5.0);
  assert.equal(normalizePnlPct(-0.03, 9700, 10000), -3.0);
  assert.equal(normalizePnlPct(null, 10400, 10000), 4.0);
  assert.equal(formatSignedPctPoints(5.0), "+5.0%");
  assert.equal(formatSignedPctPoints(-3.2), "-3.2%");
});

test("defensive extractors handle partial/empty API payloads", () => {
  assert.deepEqual(normalizeGuardrailReasons(null), []);
  assert.deepEqual(normalizeCoinGeckoSources(undefined), []);
  assert.equal(formatUptimeHours(36), "1d 12h");
  assert.equal(formatUptimeHours(4.5), "4h 30m");
  assert.equal(formatUptimeHours(null), "—");

  const overview = normalizeArenaOverview({});
  assert.equal(overview.active_agents, 0);
  assert.deepEqual(overview.leaderboard, []);

  assert.equal(extractEquitySeries({ curves: [] }).length, 0);
  assert.equal(extractFeedSignals({ items: [] }).length, 0);

  const detail = normalizeArenaAgentDetail({}, "confluence-guarded");
  assert.equal(detail.agent.slug, "confluence-guarded");
  assert.deepEqual(detail.signals, []);
});

test("web/fixtures/arena.json canonical payloads match their SHA-256 proof hashes", () => {
  const fixturePath = join(__dirname, "..", "fixtures", "arena.json");
  const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    forward: { feed: { signals: unknown[] }; overview: unknown };
    backtest: { overview: unknown; equity_curves: unknown };
  };

  const forwardOverview = normalizeArenaOverview(raw.forward.overview, "forward");
  assert.equal(forwardOverview.leaderboard.length, 5);
  assert.equal(forwardOverview.small_sample, true);

  // Fixture must stay neutral (mixed winners & losers in both ON and OFF groups)
  for (const modeOverview of [
    forwardOverview,
    normalizeArenaOverview(raw.backtest.overview, "backtest"),
  ]) {
    const guarded = modeOverview.leaderboard.filter((r) => r.guardrail_enabled);
    const unguarded = modeOverview.leaderboard.filter((r) => !r.guardrail_enabled);
    assert.ok(
      guarded.some((r) => r.net_r > 0) && guarded.some((r) => r.net_r < 0),
      "Guardrail-ON fixture agents must include both winners and losers (neutral)"
    );
    assert.ok(
      unguarded.some((r) => r.net_r > 0) && unguarded.some((r) => r.net_r < 0),
      "Guardrail-OFF fixture agents must include both winners and losers (neutral)"
    );
  }

  const backtestCurves = extractEquitySeries(raw.backtest.equity_curves);
  assert.equal(backtestCurves.length, 5);
  assert.equal(
    backtestCurves.filter((s) => s.guardrail_enabled).length,
    3
  );
  assert.equal(
    backtestCurves.filter((s) => !s.guardrail_enabled).length,
    2
  );

  const signals = extractFeedSignals(raw.forward.feed);
  assert.ok(signals.length >= 6);
  for (const sig of signals) {
    if (sig.canonical_payload_json && sig.proof_hash) {
      const digest = createHash("sha256")
        .update(sig.canonical_payload_json)
        .digest("hex");
      assert.equal(
        digest,
        sig.proof_hash,
        `SHA-256 mismatch for fixture signal #${sig.id}`
      );
    }
    // Every signal in fixture carries CoinGecko citation sources
    assert.ok(
      (sig.coingecko_sources?.length ?? 0) > 0,
      `Missing coingecko_sources on fixture signal #${sig.id}`
    );
  }
});
