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
  describeBlockedCounterfactual,
  extractEquitySeries,
  extractFeedSignals,
  formatSignedPctPoints,
  formatUptimeHours,
  isSmallSample,
  isSolanaSpotCandleSignal,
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

  // Matches live backend /api/arena/agents/{slug} shape (kpis + trades)
  const liveDetail = normalizeArenaAgentDetail(
    {
      slug: "funding-longtail",
      name: "Funding & Long-Tail Native",
      guardrail_enabled: true,
      kpis: {
        backtest: { equity_usd: 9500, net_r: -5, trades_count: 61, blocked_count: 0 },
        forward: { equity_usd: 10000, net_r: 0, trades_count: 0, blocked_count: 0 },
      },
      trades: [
        {
          id: 99,
          agent_slug: "funding-longtail",
          symbol: "JUP",
          side: "long",
          status: "CLOSED_SL",
          entry_price: 0.2,
          stop_loss: 0.19,
          targets: [0.22],
          guardrail_passed: true,
          opened_at: "2026-12-08T12:30:00Z",
        },
      ],
    },
    "funding-longtail"
  );
  assert.equal(liveDetail.backtest?.trades_count, 61);
  assert.equal(liveDetail.forward?.trades_count, 0);
  assert.equal(liveDetail.signals.length, 1);
  assert.equal(liveDetail.signals[0]?.symbol, "JUP");
});

test("describeBlockedCounterfactual colors avoided losses green and missed gains amber with explicit caveat", () => {
  const avoided = describeBlockedCounterfactual({
    blocked_count: 12,
    blocked_summary: "The guardrail blocked 12 setups; taken, they would have lost -4.50R.",
    blocked_counterfactual_r: -4.5,
    blocked_counterfactual_n: 10,
    risk_at_stake_pct: 12.0,
    risk_at_stake_basis: "sum of 1% planned risk",
  });
  assert.equal(avoided.tone, "avoided_loss");
  assert.equal(avoided.counterfactualLabel, "-4.50R");
  assert.equal(avoided.caveat, null);
  assert.equal(avoided.riskAtStakePct, 12.0);

  const missedGain = describeBlockedCounterfactual({
    blocked_count: 33,
    blocked_summary: "The guardrail blocked 33 setups; taken, they would have made +1.08R (simulated for 30).",
    blocked_counterfactual_r: 1.078,
    blocked_counterfactual_n: 30,
    risk_at_stake_pct: 33.0,
    risk_at_stake_basis: "sum of 1% planned risk",
  });
  assert.equal(missedGain.tone, "missed_gain");
  assert.equal(missedGain.counterfactualLabel, "+1.08R");
  assert.equal(missedGain.caveat, "the blocked setups would have made money");
  assert.equal(missedGain.counterfactualN, 30);

  const forwardNull = describeBlockedCounterfactual({
    blocked_count: 5,
    blocked_summary: "The guardrail blocked 5 setups.",
    blocked_counterfactual_r: null,
    blocked_counterfactual_n: null,
    risk_at_stake_pct: 5.0,
    risk_at_stake_basis: "sum of 1% planned risk",
  });
  assert.equal(forwardNull.tone, "neutral");
  assert.equal(forwardNull.counterfactualLabel, null);
  assert.equal(forwardNull.caveat, null);
  assert.equal(forwardNull.riskAtStakePct, 5.0);
});

test("isSolanaSpotCandleSignal flags JUP, WIF, and GeckoTerminal pool OHLCV signals", () => {
  assert.equal(isSolanaSpotCandleSignal("JUP"), true);
  assert.equal(isSolanaSpotCandleSignal("wif"), true);
  assert.equal(isSolanaSpotCandleSignal("BTC"), false);
  assert.equal(
    isSolanaSpotCandleSignal("BONK", [
      { endpoint: "coingecko-onchain:solana:pool123" },
    ]),
    true
  );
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

  // Real recorded data: signs are whatever the store holds, so only check structure.
  const rootMeta = raw as unknown as { snapshot_mode?: string; provenance_note?: string };
  assert.equal(rootMeta.snapshot_mode, "recorded_snapshot");
  assert.ok(rootMeta.provenance_note && rootMeta.provenance_note.length > 0);
  for (const modeOverview of [
    forwardOverview,
    normalizeArenaOverview(raw.backtest.overview, "backtest"),
  ]) {
    assert.equal(modeOverview.leaderboard.length, 5);
    assert.ok(modeOverview.leaderboard.some((r) => r.guardrail_enabled));
    assert.ok(modeOverview.leaderboard.some((r) => !r.guardrail_enabled));
    for (const r of modeOverview.leaderboard) {
      assert.ok(Number.isFinite(r.net_r), `${r.slug} net_r must be finite`);
      assert.ok(Number.isFinite(r.equity_usd), `${r.slug} equity must be finite`);
    }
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
    // Every setup that was actually proofed cites its CoinGecko sources (HOLD rows have none)
    if (sig.proof_hash) {
      assert.ok(
        (sig.coingecko_sources?.length ?? 0) > 0,
        `Missing coingecko_sources on fixture signal #${sig.id}`
      );
    }
  }
});
