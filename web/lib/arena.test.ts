/** Offline unit tests for lib/arena.ts and web/fixtures/arena.json integrity. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  DEFAULT_LEADERBOARD_SORT,
  SMALL_SAMPLE_THRESHOLD,
  buildArenaTradeHref,
  buildSolanaDevnetTxUrl,
  buildSolscanDevnetTxUrl,
  canSendSignalToTrade,
  defaultSortDirectionFor,
  describeAiGateSource,
  describeArenaDataSource,
  describeBlockedCounterfactual,
  extractEquitySeries,
  extractFeedSignals,
  formatAdverseSelectionSummary,
  formatFallbackReason,
  formatMarkoutR,
  formatSignedPctPoints,
  formatUptimeHours,
  formatUtcHourMinute,
  getMarkoutTone,
  isAiFallbackSignal,
  isSmallSample,
  isSolanaSpotCandleSignal,
  nextLeaderboardSort,
  normalizeArenaAgentDetail,
  normalizeArenaOverview,
  normalizeArenaSignal,
  normalizeCoinGeckoSources,
  normalizeGuardrailReasons,
  normalizeLeaderboardRow,
  normalizePnlPct,
  orderSeriesByLeaderboard,
  sortAgentSignalsChronologically,
  sortLeaderboard,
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

test("markout formatting, tone classification, and adverse selection summary", () => {
  assert.equal(formatMarkoutR(0.123, 2), "+0.12R");
  assert.equal(formatMarkoutR(-0.087, 2), "-0.09R");
  assert.equal(formatMarkoutR(0, 2), "0.00R");
  assert.equal(formatMarkoutR(null, 2), "—");
  assert.equal(formatMarkoutR(undefined, 2), "—");

  assert.equal(getMarkoutTone(0.05), "positive");
  assert.equal(getMarkoutTone(-0.01), "negative");
  assert.equal(getMarkoutTone(0), "neutral");
  assert.equal(getMarkoutTone(null), "missing");

  const highAdv = formatAdverseSelectionSummary(0.612);
  assert.equal(highAdv.pctLabel, "61%");
  assert.equal(
    highAdv.caption,
    "61% of fills moved against the trade within the first hour"
  );
  assert.equal(highAdv.elevated, true);

  const lowAdv = formatAdverseSelectionSummary(0.42);
  assert.equal(lowAdv.pctLabel, "42%");
  assert.equal(lowAdv.elevated, false);

  const missingAdv = formatAdverseSelectionSummary(null);
  assert.equal(missingAdv.pctLabel, "—");
  assert.equal(missingAdv.caption, null);
});

test("describeArenaDataSource resolves live pill, recorded snapshot badge, and demo fixture fallback", () => {
  assert.equal(formatUtcHourMinute("2026-12-09T14:35:59Z"), "14:35 UTC");
  assert.equal(formatUtcHourMinute(null), null);

  const live = describeArenaDataSource({
    liveReachable: true,
    lastRunAt: "2026-12-09T14:35:59Z",
    fixtureMeta: { snapshot_mode: "recorded_snapshot" },
  });
  assert.equal(live.kind, "live");
  assert.equal(live.label, "LIVE SHADOW-MODE · Last sync 14:35 UTC");

  const snapshot = describeArenaDataSource({
    liveReachable: false,
    lastRunAt: null,
    fixtureMeta: {
      snapshot_mode: "recorded_snapshot",
      snapshot_generated_at_utc: "2026-12-09T14:00:00Z",
      provenance_note: "Exported from live Arena SQLite DB on 2026-12-09.",
    },
  });
  assert.equal(snapshot.kind, "recorded_snapshot");
  assert.equal(
    snapshot.label,
    "RECORDED SNAPSHOT · Captured 2026-12-09 14:00 UTC"
  );
  assert.equal(
    snapshot.tooltip,
    "Exported from live Arena SQLite DB on 2026-12-09."
  );

  const demo = describeArenaDataSource({
    liveReachable: false,
    lastRunAt: null,
    fixtureMeta: { note: "DEMO FIXTURE" },
  });
  assert.equal(demo.kind, "demo_fixture");
  assert.equal(demo.label, "[ DEMO FIXTURE ]");
});

test("normalizers preserve markout, adverse selection, and solscan devnet fields", () => {
  const sig = normalizeArenaSignal({
    id: 42,
    agent_slug: "confluence-raw",
    symbol: "SOL",
    side: "long",
    status: "CLOSED_TP",
    guardrail_passed: false,
    unfiltered: true,
    markout_15m_r: 0.15,
    markout_1h_r: -0.25,
    markout_4h_r: null,
    solana_tx_sig: "26fqMdVb697MMrfPwQMYg",
    solscan_url: "https://solscan.io/tx/26fqMdVb697MMrfPwQMYg?cluster=devnet",
    opened_at: "2026-12-09T10:00:00Z",
  });
  assert.equal(sig.markout_15m_r, 0.15);
  assert.equal(sig.markout_1h_r, -0.25);
  assert.equal(sig.markout_4h_r, null);
  assert.equal(sig.unfiltered, true);
  assert.equal(
    buildSolscanDevnetTxUrl(sig.solana_tx_sig!, sig.solscan_url),
    "https://solscan.io/tx/26fqMdVb697MMrfPwQMYg?cluster=devnet"
  );
  // Ignores non-devnet URLs and enforces cluster=devnet
  assert.equal(
    buildSolscanDevnetTxUrl("abc123", "https://solscan.io/tx/abc123"),
    "https://solscan.io/tx/abc123?cluster=devnet"
  );

  const ov = normalizeArenaOverview({
    leaderboard: [
      {
        slug: "confluence-guarded",
        name: "Confluence HTF + AI",
        guardrail_enabled: true,
        equity_usd: 10000,
        net_r: 0,
        pnl_pct: 0,
        trades_count: 35,
        blocked_count: 2,
        avg_markout_15m_r: 0.05,
        avg_markout_1h_r: -0.02,
        avg_markout_4h_r: 0.18,
        adverse_selection_rate_1h: 0.54,
      },
    ],
  });
  assert.equal(ov.leaderboard[0]?.avg_markout_15m_r, 0.05);
  assert.equal(ov.leaderboard[0]?.avg_markout_1h_r, -0.02);
  assert.equal(ov.leaderboard[0]?.avg_markout_4h_r, 0.18);
  assert.equal(ov.leaderboard[0]?.adverse_selection_rate_1h, 0.54);
});

test("describeAiGateSource and sortAgentSignalsChronologically handle replay ordering", () => {
  assert.deepEqual(
    describeAiGateSource({
      ai_decision: "APPROVE",
      ai_model: "gemini-2.5-flash",
      ai_fallback: false,
    }),
    { label: "AI model · gemini-2.5-flash", tone: "ai", reasonLabel: null }
  );
  assert.deepEqual(
    describeAiGateSource({
      ai_decision: "APPROVE",
      ai_model: null,
      ai_fallback: true,
    }),
    { label: "Rule fallback", tone: "fallback", reasonLabel: null }
  );
  assert.deepEqual(
    describeAiGateSource({
      ai_decision: "APPROVE",
      ai_model: null,
      ai_fallback: true,
      ai_fallback_reason: "http_503",
    }),
    { label: "Rule fallback (LLM 503)", tone: "fallback", reasonLabel: "LLM 503" }
  );
  assert.deepEqual(
    describeAiGateSource({
      ai_decision: "APPROVE",
      ai_model: null,
      ai_fallback: true,
      ai_fallback_reason: "agent_cap",
    }),
    { label: "Rule fallback (LLM cap)", tone: "fallback", reasonLabel: "LLM cap" }
  );
  assert.deepEqual(
    describeAiGateSource({
      ai_decision: "BYPASSED",
      ai_model: null,
      ai_fallback: true, // legacy control row must still be bypassed, never fallback
    }),
    { label: "Control — no AI gate", tone: "bypassed", reasonLabel: null }
  );
  assert.equal(
    isAiFallbackSignal({ ai_decision: "BYPASSED", ai_model: null, ai_fallback: true }),
    false
  );
  assert.equal(formatFallbackReason("http_429"), "LLM 429");
  assert.equal(formatFallbackReason(null), null);

  const s1 = normalizeArenaSignal({
    id: 3,
    agent_slug: "a",
    symbol: "SOL",
    side: "long",
    status: "OPEN",
    opened_at: "2026-12-09T12:00:00Z",
  });
  const s2 = normalizeArenaSignal({
    id: 1,
    agent_slug: "a",
    symbol: "BTC",
    side: "short",
    status: "CLOSED_TP",
    opened_at: "2026-12-09T08:00:00Z",
  });
  const s3 = normalizeArenaSignal({
    id: 2,
    agent_slug: "a",
    symbol: "ETH",
    side: "long",
    status: "BLOCKED",
    opened_at: "2026-12-09T10:00:00Z",
  });

  const sorted = sortAgentSignalsChronologically([s1, s2, s3]);
  assert.deepEqual(
    sorted.map((s) => s.id),
    [1, 2, 3]
  );
});

test("real recorded snapshot in web/fixtures/arena.json resolves RECORDED SNAPSHOT badge and agent details", () => {
  const fixturePath = join(__dirname, "..", "fixtures", "arena.json");
  const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    snapshot_mode?: string;
    snapshot_generated_at_utc?: string;
    provenance_note?: string;
    agents?: Record<string, Record<string, unknown>>;
  };

  const badge = describeArenaDataSource({
    liveReachable: false,
    lastRunAt: null,
    fixtureMeta: {
      snapshot_mode: raw.snapshot_mode ?? null,
      snapshot_generated_at_utc: raw.snapshot_generated_at_utc ?? null,
      provenance_note: raw.provenance_note ?? null,
    },
  });
  assert.equal(badge.kind, "recorded_snapshot");
  assert.ok(badge.label.startsWith("RECORDED SNAPSHOT · Captured "));
  assert.equal(badge.tooltip, raw.provenance_note);

  assert.ok(raw.agents && Object.keys(raw.agents).length === 5);
  for (const [slug, perMode] of Object.entries(raw.agents)) {
    for (const mode of ["forward", "backtest"]) {
      const detail = normalizeArenaAgentDetail(perMode[mode], slug);
      assert.equal(detail.agent.slug, slug);
      assert.ok(detail.signals.length > 0, `${slug} (${mode}) has recorded trades`);
      const ordered = sortAgentSignalsChronologically(detail.signals);
      assert.equal(ordered.length, detail.signals.length);
    }
  }
});

test("sortLeaderboard defaults to Net R desc with equity and trades tie-breakers", () => {
  const rows = [
    normalizeLeaderboardRow({
      slug: "funding-longtail",
      name: "Funding & Long-Tail Native",
      guardrail_enabled: true,
      net_r: -23.68,
      equity_usd: 7632,
      trades_count: 61,
      win_rate_net: 0.35,
      max_drawdown_r: 25.4,
      avg_markout_1h_r: null,
      avg_markout_4h_r: null,
      blocked_count: 4,
    }),
    normalizeLeaderboardRow({
      slug: "limit-pullback-regime",
      name: "Limit-Zone + Regime",
      guardrail_enabled: true,
      net_r: 13.91,
      equity_usd: 11391,
      trades_count: 145,
      win_rate_net: 0.56,
      max_drawdown_r: 6.2,
      avg_markout_1h_r: 0.14,
      avg_markout_4h_r: 0.28,
      blocked_count: 12,
    }),
    normalizeLeaderboardRow({
      slug: "tie-low-trades",
      name: "Tie Low Trades",
      guardrail_enabled: true,
      net_r: 0,
      equity_usd: 10000,
      trades_count: 2,
      win_rate_net: 0.5,
      max_drawdown_r: 1.5,
      avg_markout_1h_r: -0.2,
      avg_markout_4h_r: null,
      blocked_count: 1,
    }),
    normalizeLeaderboardRow({
      slug: "tie-high-trades",
      name: "Tie High Trades",
      guardrail_enabled: false,
      net_r: 0,
      equity_usd: 10000,
      trades_count: 18,
      win_rate_net: 0.4,
      max_drawdown_r: 4.1,
      avg_markout_1h_r: 0.02,
      avg_markout_4h_r: -0.05,
      blocked_count: 0,
    }),
    normalizeLeaderboardRow({
      slug: "tie-higher-equity",
      name: "Tie Higher Equity",
      guardrail_enabled: false,
      net_r: 0,
      equity_usd: 10120,
      trades_count: 1,
      win_rate_net: 1.0,
      max_drawdown_r: 0,
      avg_markout_1h_r: null,
      avg_markout_4h_r: 0.1,
      blocked_count: 0,
    }),
  ];

  // Default: Net R desc -> equity desc -> trades desc (n<30 rows still ranked)
  const byDefault = sortLeaderboard(rows);
  assert.deepEqual(
    byDefault.map((r) => r.slug),
    [
      "limit-pullback-regime",
      "tie-higher-equity",
      "tie-high-trades",
      "tie-low-trades",
      "funding-longtail",
    ]
  );

  // Max DD defaults to ascending (lower drawdown is better)
  assert.equal(defaultSortDirectionFor("max_drawdown_r"), "asc");
  assert.equal(defaultSortDirectionFor("net_r"), "desc");
  const ddSort = nextLeaderboardSort(DEFAULT_LEADERBOARD_SORT, "max_drawdown_r");
  assert.deepEqual(ddSort, { key: "max_drawdown_r", direction: "asc" });
  const byDdAsc = sortLeaderboard(rows, ddSort);
  assert.deepEqual(
    byDdAsc.map((r) => r.slug),
    [
      "tie-higher-equity",
      "tie-low-trades",
      "tie-high-trades",
      "limit-pullback-regime",
      "funding-longtail",
    ]
  );
  const ddToggle = nextLeaderboardSort(ddSort, "max_drawdown_r");
  assert.deepEqual(ddToggle, { key: "max_drawdown_r", direction: "desc" });

  // Null markouts ALWAYS sort last in both desc and asc
  const mk1Desc = sortLeaderboard(rows, { key: "avg_markout_1h_r", direction: "desc" });
  assert.deepEqual(
    mk1Desc.map((r) => r.slug),
    [
      "limit-pullback-regime",
      "tie-high-trades",
      "tie-low-trades",
      "tie-higher-equity",
      "funding-longtail",
    ]
  );
  const mk1Asc = sortLeaderboard(rows, { key: "avg_markout_1h_r", direction: "asc" });
  assert.deepEqual(
    mk1Asc.map((r) => r.slug),
    [
      "tie-low-trades",
      "tie-high-trades",
      "limit-pullback-regime",
      "tie-higher-equity",
      "funding-longtail",
    ]
  );

  // 4h markout: null rows last in both directions
  const mk4Asc = sortLeaderboard(rows, { key: "avg_markout_4h_r", direction: "asc" });
  assert.deepEqual(
    mk4Asc.map((r) => r.slug),
    [
      "tie-high-trades",
      "tie-higher-equity",
      "limit-pullback-regime",
      "tie-low-trades",
      "funding-longtail",
    ]
  );

  // Blocked count desc (includes AI-gate rejections in total blocked)
  const byBlocked = sortLeaderboard(rows, { key: "blocked_count", direction: "desc" });
  assert.equal(byBlocked[0]?.slug, "limit-pullback-regime");
  assert.equal(byBlocked[1]?.slug, "funding-longtail");

  const withAiBlocks = [
    normalizeLeaderboardRow({ slug: "a", name: "A", guardrail_enabled: true, net_r: 0, equity_usd: 10000, pnl_pct: 0, trades_count: 1, blocked_count: 1, ai_rejected_count: 0 }),
    normalizeLeaderboardRow({ slug: "b", name: "B", guardrail_enabled: true, net_r: 0, equity_usd: 10000, pnl_pct: 0, trades_count: 1, blocked_count: 0, ai_rejected_count: 4 }),
  ];
  assert.equal(
    sortLeaderboard(withAiBlocks, { key: "blocked_count", direction: "desc" })[0]?.slug,
    "b"
  );

  // Equity legend ordering matches ranked leaderboard order
  const series = [
    { slug: "funding-longtail", name: "Funding", guardrail_enabled: true, points: [] },
    { slug: "extra-unknown", name: "Extra", guardrail_enabled: false, points: [] },
    { slug: "limit-pullback-regime", name: "Regime", guardrail_enabled: true, points: [] },
  ];
  const orderedSeries = orderSeriesByLeaderboard(series, byDefault);
  assert.deepEqual(
    orderedSeries.map((s) => s.slug),
    ["limit-pullback-regime", "funding-longtail", "extra-unknown"]
  );
});
