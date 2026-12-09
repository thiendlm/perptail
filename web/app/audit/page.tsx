"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { Upload, AlertTriangle } from "lucide-react";
import { getCaseStudies, postAudit, API_BASE_URL } from "@/lib/api";
import type {
  Attribution,
  AuditFees,
  AuditRequest,
  AuditResponse,
  Signal,
  AuditedTrade,
  CaseStudiesResponse,
  CaseStudy,
} from "@/lib/types";
import {
  formatHoldDuration,
  formatInputNumber,
  formatPct,
  formatPrice,
  formatR,
  formatShortDate,
  getRGapTotal,
  getTradeExitPrice,
  getTradeHoldHours,
  parseDecimal,
  sanitizeDecimalInput,
} from "@/lib/format";
import {
  BINANCE_ATTRIBUTION,
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
  formatCandleSourceLabel,
  isBinanceSource,
  isOnchainSource,
  resolveAttributions,
} from "@/lib/attribution";
import { AttributionBar } from "@/components/AttributionBar";
import { EquityCurveChart } from "@/components/EquityCurveChart";
import { ImportAudit } from "@/components/ImportAudit";
import { ProofOfCheckPanel } from "@/components/ProofOfCheckPanel";
import { TermTooltip } from "@/components/TermTooltip";
import { useI18n, type TFunction } from "@/lib/i18n";

const SIGNAL_PLACEHOLDER =
  "SOL long entry 180-182 sl 175 tp 186/190/195 @2026-12-01T08:00Z";

const SAMPLE_SIGNAL_TEXT = `# One signal per line: SYMBOL SIDE [now] [entry A[-B]] sl STOP tp T1/T2/T3 [split 50/25/25] [lev 10] @TIME
SOL long entry 72-73 sl 70 tp 74.5/76/78 @2026-12-01T12:00Z
BTC short now sl 61500 tp 59000/57000/55000 @2026-12-02T12:00Z
ETH long entry 1640-1650 sl 1600 tp 1700/1750 split 70/30 @2026-12-02T00:00Z
SOL short entry 60-61 sl 63.5 tp 57/55 @2026-12-06T00:00Z
JUP long now sl 0.15 tp 0.25 @2026-12-05T00:00Z`;

const LOSING_BOOK_TEXT = `# Losing-book sample (real R <= 0 → inflation_x is null, displays Claimed vs Real gap)
SOL long entry 72-73 sl 70 tp 74.5/76/78 @2026-12-01T12:00Z
ETH long entry 1640-1650 sl 1600 tp 1700/1750 split 70/30 @2026-12-02T00:00Z`;

function formatTradeOutcome(trade: AuditedTrade, tr: TFunction): string {
  const hits = trade.tp_hits ?? 0;
  const totalTps = trade.targets?.length ?? 0;
  switch (trade.status) {
    case "tp":
      return totalTps > 0 ? `TP (${hits}/${totalTps})` : "TP";
    case "sl":
      return hits > 0 ? tr("au.slAfter", { n: hits }) : tr("au.stopped");
    case "forced":
      return tr("au.forced");
    case "incomplete":
      return tr("au.open");
    case "expired":
      return tr("au.expired");
    case "invalid":
      return trade.error ? `${tr("au.invalid")}: ${trade.error}` : tr("au.invalid");
    case "no_data":
      return trade.error ? `${tr("au.noData")}: ${trade.error}` : tr("au.noData");
    case "not_started":
      return tr("au.notStarted");
    case "missing_candles":
      return tr("au.missingCandles");
    default:
      return trade.status;
  }
}

function buildTradeHref(trade: AuditedTrade): string | null {
  const entry =
    trade.planned_entry ?? trade.entry_avg ?? trade.entries?.[0] ?? null;
  if (
    entry === null ||
    trade.stop === undefined ||
    trade.status === "invalid"
  ) {
    return null;
  }
  const params = new URLSearchParams({
    symbol: trade.symbol,
    side: trade.side,
    entry: formatInputNumber(entry),
    stop: formatInputNumber(trade.stop),
    targets: (trade.targets ?? []).map(formatInputNumber).join(","),
    leverage: String(trade.leverage ?? 5),
    from: "audit",
    historical: "1",
  });
  return `/trade?${params.toString()}`;
}

export default function AuditPage() {
  const { t: tr } = useI18n();
  const [signalText, setSignalText] = useState(SAMPLE_SIGNAL_TEXT);
  const [makerPct, setMakerPct] = useState("0.02");
  const [takerPct, setTakerPct] = useState("0.05");
  const [auditResult, setAuditResult] = useState<AuditResponse | null>(null);
  const [caseStudies, setCaseStudies] = useState<CaseStudiesResponse | null>(
    null
  );
  const [activeCaseStudy, setActiveCaseStudy] = useState<CaseStudy | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadedName, setUploadedName] = useState<string | null>(null);
  const [tab, setTab] = useState<"import" | "advanced">("import");

  const readFees = (): AuditFees => {
    const parsedMaker = parseDecimal(makerPct);
    const parsedTaker = parseDecimal(takerPct);
    return {
      maker:
        (Number.isFinite(parsedMaker) && parsedMaker >= 0 ? parsedMaker : 0.02) /
        100,
      taker:
        (Number.isFinite(parsedTaker) && parsedTaker >= 0 ? parsedTaker : 0.05) /
        100,
    };
  };

  const runRequest = async (body: AuditRequest) => {
    setLoading(true);
    setError(null);
    try {
      setAuditResult(await postAudit(body));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tr("au.errApi", { url: API_BASE_URL })
      );
    } finally {
      setLoading(false);
    }
  };

  const runAudit = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setError(tr("au.errEmpty"));
      return;
    }
    // Always send raw text to the API parser (single source of truth; no browser parsing)
    await runRequest({ text: trimmed, fees: readFees() });
  };

  /** Confirmed rows from the Import tab: structured signals, including update events. */
  const runConfirmed = async (signals: Signal[]) => {
    await runRequest({ signals, fees: readFees() });
  };

  useEffect(() => {
    void (async () => {
      try {
        const studies = await getCaseStudies();
        setCaseStudies(studies);
        setActiveCaseStudy(studies.studies[1] ?? studies.studies[0] ?? null);
      } catch {
        // Case study presets remain hidden if API is offline
      }
    })();
    void runAudit(SAMPLE_SIGNAL_TEXT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setUploadedName(file.name);
    setSignalText(text);
    void runAudit(text);
  };

  const summary = auditResult?.summary;
  const auditFallbackAttributions: Attribution[] = (() => {
    const trades = auditResult?.trades ?? [];
    const hasOnchain = trades.some((t) =>
      isOnchainSource(t.candle_source, t.candle_detail)
    );
    const hasBinance = trades.some((t) =>
      isBinanceSource(t.candle_source, t.candle_detail)
    );
    const hasCoinGecko =
      trades.length === 0 ||
      trades.some(
        (t) =>
          !isBinanceSource(t.candle_source, t.candle_detail) ||
          (t.funding_source ?? "").toLowerCase().includes("coingecko")
      );
    const items: Attribution[] = [];
    if (hasCoinGecko) items.push(COINGECKO_API_ATTRIBUTION);
    if (hasOnchain) items.push(GECKOTERMINAL_ATTRIBUTION);
    if (hasBinance) items.push(BINANCE_ATTRIBUTION);
    return items.length > 0 ? items : [COINGECKO_API_ATTRIBUTION];
  })();
  const attributions = resolveAttributions({
    attributions: auditResult?.attributions,
    attribution: auditResult?.attribution,
    fallback: auditFallbackAttributions,
    preferFallbackOverLegacy: true,
  });
  const currentFees = readFees();
  const hasInflationRatio =
    summary !== undefined &&
    summary.inflation_x !== null &&
    Number.isFinite(summary.inflation_x);

  const feeFields = (
    <div className="mt-3 grid grid-cols-2 gap-3">
      <label className="block text-xs text-[var(--text-secondary)]">
        <span className="uppercase tracking-[0.1em]">{tr("au.maker")}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={makerPct}
          onChange={(e) =>
            setMakerPct(sanitizeDecimalInput(e.target.value))
          }
          placeholder="0.02"
          className="pt-input mt-1 w-full font-mono tabular-nums"
        />
      </label>
      <label className="block text-xs text-[var(--text-secondary)]">
        <span className="uppercase tracking-[0.1em]">{tr("au.taker")}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={takerPct}
          onChange={(e) =>
            setTakerPct(sanitizeDecimalInput(e.target.value))
          }
          placeholder="0.05"
          className="pt-input mt-1 w-full font-mono tabular-nums"
        />
      </label>
    </div>
  );

  const errorBox = error ? (
    <div
      role="alert"
      className="mt-3 flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{error}</span>
    </div>
  ) : null;

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="pt-display text-[32px] leading-[1.05] sm:text-[44px]">
            {tr("au.h1a")} <em className="pt-accent-word">{tr("au.h1b")}</em> {tr("au.h1c")}
          </h1>
          <p className="mt-2 max-w-[65ch] text-sm text-[var(--text-secondary)]">
            {tr("au.subA")}{" "}
            <TermTooltip term="r" label={tr("au.realR")} /> {tr("au.subB")}
          </p>
        </div>

        {/* Case study preset switcher */}
        {caseStudies && caseStudies.studies.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-medium text-[var(--text-muted)]">{tr("au.caseStudies")}</span>
            {caseStudies.studies.map((study) => {
              const selected = activeCaseStudy?.id === study.id;
              return (
                <button
                  key={study.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setActiveCaseStudy(study)}
                  className={`rounded-[4px] border px-3 py-1.5 font-sans text-xs font-medium transition-colors duration-150 ${
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-bg)] text-[var(--accent)]"
                      : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {study.id === "caller-a" ? tr("au.callerA") : tr("au.paidB")}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* Aggregated Anonymised Case Study Panel (from /api/case-studies) */}
      {activeCaseStudy && (
        <section className="pt-card p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2.5 text-xs text-[var(--text-muted)]">
                <span>{tr("au.caseStamp")}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{activeCaseStudy.period}</span>
              </div>
              <h2 className="mt-1.5 font-serif text-2xl font-normal text-[var(--text-primary)]">
                {activeCaseStudy.id === "caller-a"
                  ? tr("cs.callerA.name")
                  : activeCaseStudy.id === "indicator-b"
                    ? tr("cs.indicatorB.name")
                    : activeCaseStudy.name}
              </h2>
            </div>
            {activeCaseStudy.real.inflation_x !== undefined && (
              <span className="pt-pill self-start border border-[var(--warn-border)] text-[var(--warn-text)]">
                {tr("au.inflatedX", { x: activeCaseStudy.real.inflation_x.toFixed(1) })}
              </span>
            )}
          </div>

          <div className="mt-5 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-4">
            <div className="bg-[var(--bg-surface-2)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">
                {tr("au.claimed")}
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                {activeCaseStudy.claimed.r_total !== undefined
                  ? formatR(activeCaseStudy.claimed.r_total)
                  : activeCaseStudy.claimed.win_rate !== undefined
                    ? tr("au.wr", { v: formatPct(activeCaseStudy.claimed.win_rate, 0) })
                    : "—"}
              </div>
              <div className="mt-1 text-xs text-[var(--text-secondary)]">
                {activeCaseStudy.id === "caller-a"
                  ? tr("cs.callerA.how")
                  : activeCaseStudy.id === "indicator-b"
                    ? tr("cs.indicatorB.how")
                    : activeCaseStudy.claimed.how}
              </div>
            </div>

            <div className="bg-[var(--bg-surface-2)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">
                {tr("au.realTotal")}
              </div>
              <div
                className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums ${
                  activeCaseStudy.real.r_total >= 0
                    ? "text-[var(--profit-text)]"
                    : "text-[var(--loss-text)]"
                }`}
              >
                {formatR(activeCaseStudy.real.r_total)}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                {formatR(activeCaseStudy.real.r_per_trade, 3)} {tr("au.perTrade")}
              </div>
            </div>

            <div className="bg-[var(--bg-surface-2)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">
                {tr("au.tp1Net")}
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                {formatPct(
                  activeCaseStudy.real.tp1_hit_rate ??
                    activeCaseStudy.real.tp1_before_sl_rate ??
                    0,
                  1
                )}{" "}
                <span className="text-xs text-[var(--text-muted)]">/</span>{" "}
                {formatPct(activeCaseStudy.real.win_rate_net, 1)}
              </div>
              <div className="mt-1 text-xs text-[var(--text-secondary)]">
                {activeCaseStudy.real.setups
                  ? tr("au.filledOfSetups", {
                      n: activeCaseStudy.real.trades ?? activeCaseStudy.real.filled ?? 0,
                      s: activeCaseStudy.real.setups,
                    })
                  : tr("au.filledTrades", {
                      n: activeCaseStudy.real.trades ?? activeCaseStudy.real.filled ?? 0,
                    })}
              </div>
            </div>

            <div className="bg-[var(--bg-surface-2)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">
                {activeCaseStudy.market_scan ? tr("au.scan20") : tr("au.context")}
              </div>
              {activeCaseStudy.market_scan ? (
                <>
                  <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[var(--loss-text)]">
                    {formatR(activeCaseStudy.market_scan.r_total, 1)}
                  </div>
                  <div className="mt-1 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    {tr("au.nTrades", { n: activeCaseStudy.market_scan.trades })} · DD{" "}
                    {activeCaseStudy.market_scan.max_drawdown_r.toFixed(1)}R
                  </div>
                </>
              ) : (
                <div className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {activeCaseStudy.id === "caller-a"
                    ? tr("cs.callerA.note")
                    : activeCaseStudy.notes?.[0] ?? tr("au.noNotes")}
                </div>
              )}
            </div>
          </div>

          {caseStudies?.note && (
            <p className="mt-3 max-w-md text-xs text-[var(--text-muted)]">
              {tr("au.provenance")} {tr("h.anonNote")}
            </p>
          )}
        </section>
      )}

      {/* Main workspace: Signal Input left, Claimed vs Real Hero + Equity Curve right */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Signal input form */}
        <section
          data-testid="signal-input"
          className={`pt-card flex flex-col p-5 ${
            tab === "import" ? "xl:col-span-12" : "xl:col-span-5"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              {tr("au.ledger")}
            </h2>
          </div>
          <div
            role="tablist"
            aria-label={tr("au.modeAria")}
            className="mt-3 flex gap-1 border-b border-[var(--border-subtle)]"
          >
            {(
              [
                ["import", tr("au.tabImport")],
                ["advanced", tr("au.tabAdvanced")],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`-mb-px border-b-2 px-3 py-2 text-xs font-medium uppercase tracking-[0.1em] ${
                  tab === id
                    ? "border-[var(--accent)] text-[var(--accent)]"
                    : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "import" && (
            <div className="mt-4">
              <ImportAudit onRun={(signals) => void runConfirmed(signals)} running={loading} />
              {feeFields}
              {errorBox}
            </div>
          )}

          {tab === "advanced" && (
          <>
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSignalText(SAMPLE_SIGNAL_TEXT);
                  setUploadedName(null);
                  void runAudit(SAMPLE_SIGNAL_TEXT);
                }}
                className="pt-btn-ghost px-2.5 py-1 text-[11px] uppercase tracking-[0.08em]"
              >
                {tr("au.sample")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignalText(LOSING_BOOK_TEXT);
                  setUploadedName(null);
                  void runAudit(LOSING_BOOK_TEXT);
                }}
                className="pt-btn-ghost px-2.5 py-1 text-[11px] uppercase tracking-[0.08em]"
              >
                {tr("au.losing")}
              </button>
              <label className="pt-btn-ghost cursor-pointer px-2.5 py-1 text-[11px] uppercase tracking-[0.08em]">
                <Upload className="h-3 w-3" />
                <span>{tr("au.upload")}</span>
                <input
                  type="file"
                  accept=".txt,.csv"
                  onChange={(e) => void handleFileUpload(e)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          <div className="mt-3 border border-[var(--border-subtle)] bg-[var(--bg-void)] p-3 text-xs leading-relaxed text-[var(--text-secondary)]">
            <div>
              <span className="font-semibold text-[var(--text-primary)]">
                {tr("au.format")}{" "}
              </span>
              <code className="font-mono text-[11px] text-[var(--accent)]">
                SYMBOL SIDE [now] [entry A[-B]] sl STOP tp T1/T2/T3 [split
                50/25/25] [lev 10] @TIME
              </code>
            </div>
            <div className="mt-1">
              <span className="font-semibold text-[var(--text-primary)]">
                {tr("au.example")}{" "}
              </span>
              <code className="font-mono text-[11px] text-[var(--text-body)]">
                {SIGNAL_PLACEHOLDER}
              </code>
            </div>
            {uploadedName && (
              <div className="mt-1 font-mono text-[11px] text-[var(--accent)]">
                {tr("au.loadedFile")} {uploadedName}
              </div>
            )}
          </div>

          <textarea
            value={signalText}
            onChange={(e) => setSignalText(e.target.value)}
            placeholder={SIGNAL_PLACEHOLDER}
            rows={8}
            aria-label={tr("au.signalsAria")}
            className="pt-input mt-3 w-full flex-1 font-mono text-xs leading-relaxed"
          />

          {feeFields}

          {errorBox}

          <button
            type="button"
            onClick={() => void runAudit(signalText)}
            disabled={loading}
            className="pt-btn-primary mt-4 w-full px-4 py-3 text-sm"
          >
            {loading ? tr("au.running") : tr("au.run")}
          </button>
          </>
          )}
        </section>

        {/* Hero metrics + Equity curve */}
        <section
          className={`space-y-6 ${
            tab === "import" ? "xl:col-span-12" : "xl:col-span-7"
          }`}
        >
          {/* Claimed vs Real Hero */}
          <div className="pt-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                {tr("au.perf")}
              </h2>
              <span className="font-mono text-xs text-[var(--text-muted)]">
                {summary
                  ? `${tr("au.closedN", { n: summary.closed ?? summary.filled })}${
                      summary.open ? ` · ${tr("au.openN", { n: summary.open })}` : ""
                    } / ${tr("au.signalsN", { n: summary.n })}`
                  : loading
                    ? tr("au.simulating")
                    : tr("au.runPrompt")}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-4">
              <div className="bg-[var(--bg-surface-2)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">
                  {tr("au.claimedR")}
                </div>
                <div className="mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums text-[var(--text-body)]">
                  {summary ? formatR(summary.claimed_r_total) : "—"}
                </div>
                <div className="mt-1.5 text-xs text-[var(--text-muted)]">
                  {tr("au.highestTp")}
                </div>
              </div>

              <div
                className={`p-4 ${
                  (summary?.real_r_total ?? 0) >= 0
                    ? "bg-[var(--profit-bg)]"
                    : "bg-[var(--loss-bg)]"
                }`}
              >
                <div className="text-xs text-[var(--text-secondary)]">
                  <TermTooltip term="r" label={tr("au.realR")} />
                </div>
                <div
                  className={`mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums ${
                    (summary?.real_r_total ?? 0) >= 0
                      ? "text-[var(--profit-text)]"
                      : "text-[var(--loss-text)]"
                  }`}
                >
                  {summary ? formatR(summary.real_r_total) : "—"}
                </div>
                <div className="mt-1.5 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  {summary ? `${formatR(summary.real_r_per_trade)} ${tr("au.perTrade")}` : "—"}
                </div>
              </div>

              <div className="bg-[var(--bg-surface-2)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">
                  <TermTooltip
                    term="inflation"
                    label={
                      summary && !hasInflationRatio
                        ? tr("au.realityGap")
                        : tr("au.inflation")
                    }
                  />
                </div>
                {summary ? (
                  hasInflationRatio ? (
                    <>
                      <div className="mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums text-[var(--warn-text)]">
                        {summary.inflation_x!.toFixed(1)}×
                      </div>
                      <div className="mt-1.5 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                        {tr("au.gap")} {getRGapTotal(summary).toFixed(2)} R
                      </div>
                    </>
                  ) : (
                    <div className="mt-1.5 font-mono text-xs font-semibold leading-snug tabular-nums text-[var(--loss-text)]">
                      {tr("an.losingGap", {
                        c: formatR(summary.claimed_r_total),
                        r: formatR(summary.real_r_total),
                        g: getRGapTotal(summary).toFixed(2),
                      })}
                    </div>
                  )
                ) : (
                  <div className="mt-1.5 font-mono text-[26px] font-semibold leading-none text-[var(--text-muted)]">
                    —
                  </div>
                )}
              </div>

              <div className="bg-[var(--bg-surface-2)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">
                  {tr("au.tp1Net")}
                </div>
                <div className="mt-1.5 font-mono text-2xl font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                  {summary ? formatPct(summary.tp1_hit_rate, 0) : "—"}
                  <span className="mx-1 text-xs text-[var(--text-muted)]">
                    /
                  </span>
                  {summary ? formatPct(summary.win_rate_net, 0) : "—"}
                </div>
                <div className="mt-1.5 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                  {tr("au.maxDD")}{" "}
                  {summary ? `${summary.max_drawdown_r.toFixed(2)}R` : "—"}
                </div>
              </div>
            </div>

            {summary && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                <div className="flex flex-wrap gap-x-5 gap-y-1">
                  <span>
                    {tr("au.avgFees")}{" "}
                    <strong className="text-[var(--loss-text)]">
                      -{summary.fees_r_per_trade.toFixed(3)}R
                    </strong>
                  </span>
                  <span>
                    {tr("au.avgFunding")}{" "}
                    <strong
                      className={
                        summary.funding_r_per_trade >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--warn-text)]"
                      }
                    >
                      {formatR(summary.funding_r_per_trade, 3)}
                    </strong>
                  </span>
                  {summary.r_gap_per_trade !== undefined && (
                    <span>
                      {tr("au.avgRGap")}{" "}
                      <strong className="text-[var(--text-primary)]">
                        {summary.r_gap_per_trade.toFixed(2)}R
                      </strong>
                    </span>
                  )}
                </div>
                <AttributionBar items={attributions} />
              </div>
            )}
          </div>

          {/* Equity Curve */}
          <div className="pt-card p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                {tr("au.curve")}
              </h2>
              <AttributionBar items={attributions} compact />
            </div>
            <EquityCurveChart trades={auditResult?.trades ?? []} />
          </div>
        </section>
      </div>

      {/* Trade-by-trade table */}
      <section className="pt-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              {tr("au.trades")}
            </h2>
            <span className="font-mono text-xs text-[var(--text-muted)]">
              {tr("au.rows", { n: auditResult?.trades.length ?? 0 })}
            </span>
          </div>
          <AttributionBar items={attributions} compact />
        </div>

        <div className="pt-scroll overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[11px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                <th className="px-5 py-3 font-medium">{tr("au.thPosted")}</th>
                <th className="px-3 py-3 font-medium">{tr("au.thPair")}</th>
                <th className="px-3 py-3 text-right font-medium">{tr("au.thEntry")}</th>
                <th className="px-3 py-3 text-right font-medium">{tr("au.thExit")}</th>
                <th className="px-3 py-3 font-medium">{tr("au.thOutcome")}</th>
                <th className="px-3 py-3 text-right font-medium">{tr("au.claimedR")}</th>
                <th className="px-3 py-3 text-right font-medium">{tr("au.realR")}</th>
                <th className="px-3 py-3 text-right font-medium">
                  {tr("au.thCosts")}
                </th>
                <th className="px-3 py-3 text-right font-medium">{tr("au.thHold")}</th>
                <th className="px-5 py-3 text-right font-medium">{tr("au.thRisk")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
              {(auditResult?.trades ?? []).map((t, idx) => {
                const entryPrice =
                  t.entry_avg ?? t.planned_entry ?? t.entries?.[0] ?? null;
                const exitPrice = getTradeExitPrice(t);
                const holdHours = getTradeHoldHours(t);
                const hasCosts =
                  t.filled &&
                  t.fees_r !== null &&
                  t.fees_r !== undefined &&
                  t.funding_r !== null &&
                  t.funding_r !== undefined;
                const netCostImpact = hasCosts
                  ? (t.funding_r ?? 0) - (t.fees_r ?? 0)
                  : null;
                const tradeHref = buildTradeHref(t);

                return (
                  <tr
                    key={`${t.symbol}-${t.posted_at}-${t.id ?? idx}`}
                    className={!t.filled ? "bg-[var(--bg-surface-2)]/45" : ""}
                  >
                    <td className="px-5 py-3 text-[var(--text-secondary)]">
                      {formatShortDate(t.posted_at)}
                    </td>
                    <td className="px-3 py-3">
                      <span className={t.filled ? "font-semibold text-[var(--text-primary)]" : "font-semibold text-[var(--text-secondary)]"}>
                        {t.symbol}
                      </span>
                      <span
                        className={`ml-2 rounded-[2px] border px-1.5 py-0.5 text-[11px] font-semibold uppercase ${
                          t.side === "long"
                            ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                            : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        }`}
                      >
                        {t.side}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right text-[var(--text-primary)]">
                      {formatPrice(entryPrice)}
                    </td>
                    <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                      {formatPrice(exitPrice)}
                    </td>
                    <td className="px-3 py-3 font-sans text-[var(--text-body)]">
                      <span>{formatTradeOutcome(t, tr)}</span>
                      {t.candle_source && (
                        <span
                          title={
                            isBinanceSource(t.candle_source, t.candle_detail)
                              ? tr("au.binanceKlines", { src: t.candle_detail ?? t.candle_source ?? "" })
                              : t.candle_detail ?? t.candle_source
                          }
                          className={`ml-2 border px-1.5 py-0.5 font-mono text-[11px] ${
                            isBinanceSource(t.candle_source, t.candle_detail)
                              ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {formatCandleSourceLabel(
                            t.candle_source,
                            t.candle_detail
                          )}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                      {t.claimed_r !== null ? formatR(t.claimed_r) : "—"}
                    </td>
                    <td
                      className={`px-3 py-3 text-right font-semibold ${
                        t.real_r === null
                          ? "text-[var(--text-secondary)]"
                          : t.real_r >= 0
                            ? "text-[var(--profit-text)]"
                            : "text-[var(--loss-text)]"
                      }`}
                    >
                      {t.real_r !== null
                        ? formatR(t.real_r)
                        : t.filled
                          ? tr("au.open")
                          : tr("au.unfilled")}
                    </td>
                    <td
                      title={
                        hasCosts
                          ? `${tr("au.fees")}: -${(t.fees_r ?? 0).toFixed(3)}R · ${tr("au.funding")}: ${formatR(t.funding_r, 3)}`
                          : undefined
                      }
                      className="px-3 py-3 text-right text-[var(--text-muted)]"
                    >
                      {netCostImpact !== null
                        ? formatR(netCostImpact, 3)
                        : "—"}
                    </td>
                    <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                      {formatHoldDuration(holdHours)}
                    </td>
                    <td className="px-5 py-3 text-right font-sans">
                      {tradeHref ? (
                        <Link
                          href={tradeHref}
                          className="pt-btn-ghost px-2.5 py-1 text-[11px] uppercase tracking-[0.08em]"
                        >
                          {tr("au.checkRisk")}
                        </Link>
                      ) : (
                        <span className="text-[var(--text-muted)]">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}

              {!loading && (auditResult?.trades.length ?? 0) === 0 && (
                <tr>
                  <td
                    colSpan={10}
                    className="px-5 py-10 text-center font-sans text-sm text-[var(--text-muted)]"
                  >
                    {tr("au.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {auditResult?.assumptions && auditResult.assumptions.length > 0 && (
          <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-5 py-3 text-xs text-[var(--text-muted)]">
            <strong className="text-[var(--text-secondary)]">
              {tr("au.assumptions")}{" "}
            </strong>
            {auditResult.assumptions.join(" ")}
          </div>
        )}
      </section>

      {/* Proof-of-Check: Timestamp this Claimed vs Real Audit on Solana Devnet */}
      <ProofOfCheckPanel
        mode="audit"
        signalText={signalText}
        fees={currentFees}
        audit={auditResult}
      />
    </div>
  );
}
