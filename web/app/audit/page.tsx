"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import Link from "next/link";
import {
  Upload,
  Play,
  AlertTriangle,
  BookOpen,
  FileText,
  Scale,
  ArrowRight,
  ExternalLink,
} from "lucide-react";
import { getCaseStudies, postAudit, API_BASE_URL } from "@/lib/api";
import type {
  AuditResponse,
  AuditedTrade,
  CaseStudiesResponse,
  CaseStudy,
} from "@/lib/types";
import {
  formatHoldDuration,
  formatInputNumber,
  formatLosingBookGap,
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
import { EquityCurveChart } from "@/components/EquityCurveChart";
import { TermTooltip } from "@/components/TermTooltip";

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

function formatTradeOutcome(trade: AuditedTrade): string {
  const hits = trade.tp_hits ?? 0;
  const totalTps = trade.targets?.length ?? 0;
  switch (trade.status) {
    case "tp":
      return totalTps > 0 ? `TP (${hits}/${totalTps})` : "TP";
    case "sl":
      return hits > 0 ? `SL after TP${hits}` : "Stopped (SL)";
    case "forced":
      return "Forced (7d)";
    case "incomplete":
      return "Open";
    case "expired":
      return "Expired (unfilled)";
    case "invalid":
      return trade.error ? `Invalid: ${trade.error}` : "Invalid";
    case "no_data":
      return trade.error ? `No data: ${trade.error}` : "No data";
    case "not_started":
      return "Not started";
    case "missing_candles":
      return "Missing candles";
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
  });
  return `/trade?${params.toString()}`;
}

export default function AuditPage() {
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

  const runAudit = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setError("Paste signal lines or upload a signal file first.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const parsedMaker = parseDecimal(makerPct);
      const parsedTaker = parseDecimal(takerPct);
      const fees = {
        maker: (Number.isFinite(parsedMaker) && parsedMaker >= 0 ? parsedMaker : 0.02) / 100,
        taker: (Number.isFinite(parsedTaker) && parsedTaker >= 0 ? parsedTaker : 0.05) / 100,
      };

      // Always send raw text to the API parser (single source of truth; no browser parsing)
      const res = await postAudit({ text: trimmed, fees });
      setAuditResult(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to reach PerpTail API at ${API_BASE_URL}`
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void (async () => {
      try {
        const studies = await getCaseStudies();
        setCaseStudies(studies);
        setActiveCaseStudy(studies.studies[1] ?? studies.studies[0] ?? null);
      } catch {
        // Case study presets will remain hidden if API is offline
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
  const attribution = auditResult?.attribution ?? {
    text: "Data provided by CoinGecko",
    url: "https://www.coingecko.com/en/api",
  };
  const hasInflationRatio =
    summary !== undefined &&
    summary.inflation_x !== null &&
    Number.isFinite(summary.inflation_x);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
            02 · Signal Reality Audit
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            Claimed vs Real Signal Audit
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Compare channel-style &ldquo;claimed R&rdquo; (highest TP touched on
            100% size, zero fees) against realistic{" "}
            <TermTooltip term="r" label="Real R" /> with partial exits, trading
            fees, funding drag, and worst-case same-candle ordering.
          </p>
        </div>

        {/* Case study preset buttons */}
        {caseStudies && caseStudies.studies.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              Anonymised case studies:
            </span>
            {caseStudies.studies.map((study) => {
              const selected = activeCaseStudy?.id === study.id;
              return (
                <button
                  key={study.id}
                  type="button"
                  onClick={() => setActiveCaseStudy(study)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    selected
                      ? "border-[var(--accent-border)] bg-[var(--accent-bg)] text-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>
                    {study.id === "caller-a" ? "Caller A" : "Paid indicator B"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Aggregated Anonymised Case Study Panel (from /api/case-studies) */}
      {activeCaseStudy && (
        <section className="pt-card border-[var(--accent-border)] p-4 sm:p-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-[var(--accent-bg)] px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[var(--accent)]">
                  Aggregated Case Study · Anonymised
                </span>
                <span className="font-mono text-xs text-[var(--text-muted)]">
                  {activeCaseStudy.period}
                </span>
              </div>
              <h2 className="mt-1.5 text-base font-bold text-[var(--text-primary)]">
                {activeCaseStudy.name}
              </h2>
            </div>
            {activeCaseStudy.real.inflation_x !== undefined && (
              <div className="inline-flex items-center gap-1.5 self-start rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 py-1 font-mono text-xs font-bold tabular-nums text-[var(--warn-text)]">
                <Scale className="h-3.5 w-3.5" />
                <span>{activeCaseStudy.real.inflation_x.toFixed(1)}× inflated</span>
              </div>
            )}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
              <div className="text-[11px] text-[var(--text-muted)]">Claimed</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--warn-text)]">
                {activeCaseStudy.claimed.r_total !== undefined
                  ? formatR(activeCaseStudy.claimed.r_total)
                  : activeCaseStudy.claimed.win_rate !== undefined
                    ? `${formatPct(activeCaseStudy.claimed.win_rate, 0)} WR`
                    : "—"}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                {activeCaseStudy.claimed.how}
              </div>
            </div>

            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
              <div className="text-[11px] text-[var(--text-muted)]">
                Real Total R
              </div>
              <div
                className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                  activeCaseStudy.real.r_total >= 0
                    ? "text-[var(--profit-text)]"
                    : "text-[var(--loss-text)]"
                }`}
              >
                {formatR(activeCaseStudy.real.r_total)}
              </div>
              <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                {formatR(activeCaseStudy.real.r_per_trade, 3)} / trade
              </div>
            </div>

            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
              <div className="text-[11px] text-[var(--text-muted)]">
                TP1 Hit vs Net Win Rate
              </div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                {formatPct(
                  activeCaseStudy.real.tp1_hit_rate ??
                    activeCaseStudy.real.tp1_before_sl_rate ??
                    0,
                  1
                )}{" "}
                <span className="text-xs text-[var(--text-muted)]">/</span>{" "}
                {formatPct(activeCaseStudy.real.win_rate_net, 1)}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                {activeCaseStudy.real.trades ?? activeCaseStudy.real.filled} filled
                {activeCaseStudy.real.setups
                  ? ` of ${activeCaseStudy.real.setups} setups`
                  : " trades"}
              </div>
            </div>

            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
              <div className="text-[11px] text-[var(--text-muted)]">
                {activeCaseStudy.market_scan ? "20-Coin Market Scan" : "Context"}
              </div>
              {activeCaseStudy.market_scan ? (
                <>
                  <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--loss-text)]">
                    {formatR(activeCaseStudy.market_scan.r_total, 1)}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                    {activeCaseStudy.market_scan.trades} trades · DD{" "}
                    {activeCaseStudy.market_scan.max_drawdown_r.toFixed(1)}R
                  </div>
                </>
              ) : (
                <div className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {activeCaseStudy.notes?.[0] ?? "No additional notes."}
                </div>
              )}
            </div>
          </div>

          {caseStudies?.note && (
            <p className="mt-3 text-[11px] text-[var(--text-muted)]">
              Provenance: {caseStudies.note}
            </p>
          )}
        </section>
      )}

      {/* Main workspace: Input left, Claimed vs Real Hero + Equity Curve right */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Signal input form */}
        <section className="pt-card flex flex-col p-4 xl:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
              <FileText className="h-4 w-4 text-[var(--accent)]" />
              <span>Audit Your Signal List</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSignalText(SAMPLE_SIGNAL_TEXT);
                  setUploadedName(null);
                  void runAudit(SAMPLE_SIGNAL_TEXT);
                }}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Sample
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignalText(LOSING_BOOK_TEXT);
                  setUploadedName(null);
                  void runAudit(LOSING_BOOK_TEXT);
                }}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Losing book
              </button>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)]">
                <Upload className="h-3.5 w-3.5" />
                <span>Upload</span>
                <input
                  type="file"
                  accept=".txt,.csv"
                  onChange={(e) => void handleFileUpload(e)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          <div className="mt-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <div>
              <strong className="text-[var(--text-primary)]">Format:</strong>{" "}
              <code className="font-mono text-[var(--accent)]">
                SYMBOL SIDE [now] [entry A[-B]] sl STOP tp T1/T2/T3 [split
                50/25/25] [lev 10] @TIME
              </code>
            </div>
            <div className="mt-1">
              <strong className="text-[var(--text-primary)]">Example:</strong>{" "}
              <code className="font-mono">{SIGNAL_PLACEHOLDER}</code>
            </div>
            {uploadedName && (
              <div className="mt-1 text-[var(--accent)]">
                Loaded file: {uploadedName}
              </div>
            )}
          </div>

          <textarea
            value={signalText}
            onChange={(e) => setSignalText(e.target.value)}
            placeholder={SIGNAL_PLACEHOLDER}
            rows={8}
            aria-label="Signals to audit"
            className="pt-input mt-3 w-full flex-1 font-mono text-xs leading-relaxed"
          />

          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="block text-xs text-[var(--text-secondary)]">
              <span>Maker fee (%)</span>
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
              <span>Taker fee (%)</span>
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

          {error && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-md border border-[var(--loss-border)] bg-[var(--loss-bg)] p-2.5 text-xs text-[var(--loss-text)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void runAudit(signalText)}
            disabled={loading}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md bg-[var(--accent-strong)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:brightness-110 disabled:opacity-50"
          >
            <Play className="h-4 w-4" />
            <span>{loading ? "Running Audit..." : "Run Signal Audit"}</span>
          </button>
        </section>

        {/* Hero metrics + Equity curve */}
        <section className="space-y-4 xl:col-span-7">
          {/* Claimed vs Real Hero */}
          <div className="pt-card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Claimed vs Real Performance
              </h2>
              <span className="font-mono text-xs text-[var(--text-muted)]">
                {summary
                  ? `${summary.closed ?? summary.filled} closed${
                      summary.open ? ` · ${summary.open} open` : ""
                    } / ${summary.n} signals`
                  : loading
                    ? "Simulating 1m candles…"
                    : "Run an audit"}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3">
                <div className="text-xs text-[var(--text-secondary)]">
                  Claimed R
                </div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--warn-text)]">
                  {summary ? formatR(summary.claimed_r_total) : "—"}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  Highest TP, 0 fees
                </div>
              </div>

              <div
                className={`rounded-md border p-3 ${
                  (summary?.real_r_total ?? 0) >= 0
                    ? "border-[var(--profit-border)] bg-[var(--profit-bg)]"
                    : "border-[var(--loss-border)] bg-[var(--loss-bg)]"
                }`}
              >
                <div className="text-xs text-[var(--text-secondary)]">
                  <TermTooltip term="r" label="Real R" />
                </div>
                <div
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    (summary?.real_r_total ?? 0) >= 0
                      ? "text-[var(--profit-text)]"
                      : "text-[var(--loss-text)]"
                  }`}
                >
                  {summary ? formatR(summary.real_r_total) : "—"}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {summary ? `${formatR(summary.real_r_per_trade)} / trade` : "—"}
                </div>
              </div>

              <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
                <div className="text-xs text-[var(--text-secondary)]">
                  <TermTooltip
                    term="inflation"
                    label={
                      summary && !hasInflationRatio
                        ? "Reality Gap"
                        : "Inflation"
                    }
                  />
                </div>
                {summary ? (
                  hasInflationRatio ? (
                    <>
                      <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-[var(--warn-text)]">
                        {summary.inflation_x!.toFixed(1)}×
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        Claimed ÷ Real (gap {getRGapTotal(summary).toFixed(2)} R)
                      </div>
                    </>
                  ) : (
                    <div className="mt-1 font-mono text-xs font-bold leading-snug tabular-nums text-[var(--loss-text)]">
                      {formatLosingBookGap(summary)}
                    </div>
                  )
                ) : (
                  <div className="mt-1 font-mono text-2xl font-bold text-[var(--text-muted)]">
                    —
                  </div>
                )}
              </div>

              <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
                <div className="text-xs text-[var(--text-secondary)]">
                  TP1 vs Net WR
                </div>
                <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[var(--text-primary)]">
                  {summary ? formatPct(summary.tp1_hit_rate, 0) : "—"}
                  <span className="mx-1 text-xs text-[var(--text-muted)]">
                    vs
                  </span>
                  {summary ? formatPct(summary.win_rate_net, 0) : "—"}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  Max DD:{" "}
                  {summary ? `${summary.max_drawdown_r.toFixed(2)}R` : "—"}
                </div>
              </div>
            </div>

            {summary && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                <div className="flex flex-wrap gap-4">
                  <span>
                    Avg fees:{" "}
                    <strong className="text-[var(--loss-text)]">
                      -{summary.fees_r_per_trade.toFixed(3)}R
                    </strong>
                    /trade
                  </span>
                  <span>
                    Avg funding:{" "}
                    <strong
                      className={
                        summary.funding_r_per_trade >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--warn-text)]"
                      }
                    >
                      {formatR(summary.funding_r_per_trade, 3)}
                    </strong>
                    /trade
                  </span>
                  {summary.r_gap_per_trade !== undefined && (
                    <span>
                      Avg R gap:{" "}
                      <strong className="text-[var(--warn-text)]">
                        {summary.r_gap_per_trade.toFixed(2)}R
                      </strong>
                      /trade
                    </span>
                  )}
                </div>
                <a
                  href={attribution.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-sans text-[11px] font-medium text-[var(--accent)] hover:underline"
                >
                  <span>{attribution.text}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </div>

          {/* Equity Curve */}
          <div className="pt-card p-4 sm:p-5">
            <h2 className="mb-3 text-sm font-semibold text-[var(--text-primary)]">
              Cumulative Equity Curve (R)
            </h2>
            <EquityCurveChart trades={auditResult?.trades ?? []} />
          </div>
        </section>
      </div>

      {/* Trade-by-trade table */}
      <section className="pt-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Audited Trades
          </h2>
          <span className="font-mono text-xs text-[var(--text-muted)]">
            {auditResult?.trades.length ?? 0} rows
          </span>
        </div>

        <div className="pt-scroll overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]">
                <th className="px-4 py-2.5 font-semibold">Posted (UTC)</th>
                <th className="px-3 py-2.5 font-semibold">Pair / Side</th>
                <th className="px-3 py-2.5 text-right font-semibold">Entry</th>
                <th className="px-3 py-2.5 text-right font-semibold">Exit</th>
                <th className="px-3 py-2.5 font-semibold">Outcome</th>
                <th className="px-3 py-2.5 text-right font-semibold">
                  Claimed R
                </th>
                <th className="px-3 py-2.5 text-right font-semibold">Real R</th>
                <th className="px-3 py-2.5 text-right font-semibold">
                  Fees + Fund
                </th>
                <th className="px-3 py-2.5 text-right font-semibold">Hold</th>
                <th className="px-4 py-2.5 text-right font-semibold">Trade</th>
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
                    className={!t.filled ? "opacity-65" : ""}
                  >
                    <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                      {formatShortDate(t.posted_at)}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-bold text-[var(--text-primary)]">
                        {t.symbol}
                      </span>
                      <span
                        className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          t.side === "long"
                            ? "bg-[var(--profit-bg)] text-[var(--profit-text)]"
                            : "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        }`}
                      >
                        {t.side}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--text-primary)]">
                      {formatPrice(entryPrice)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">
                      {formatPrice(exitPrice)}
                    </td>
                    <td className="px-3 py-2.5 font-sans text-[var(--text-secondary)]">
                      <span>{formatTradeOutcome(t)}</span>
                      {t.candle_source && (
                        <span className="ml-1.5 rounded bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {t.candle_source}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--warn-text)]">
                      {t.claimed_r !== null ? formatR(t.claimed_r) : "—"}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-bold ${
                        t.real_r === null
                          ? "text-[var(--text-muted)]"
                          : t.real_r >= 0
                            ? "text-[var(--profit-text)]"
                            : "text-[var(--loss-text)]"
                      }`}
                    >
                      {t.real_r !== null
                        ? formatR(t.real_r)
                        : t.filled
                          ? "Open"
                          : "Unfilled"}
                    </td>
                    <td
                      title={
                        hasCosts
                          ? `Fees: -${(t.fees_r ?? 0).toFixed(3)}R · Funding: ${formatR(t.funding_r, 3)}`
                          : undefined
                      }
                      className="px-3 py-2.5 text-right text-[var(--text-muted)]"
                    >
                      {netCostImpact !== null
                        ? formatR(netCostImpact, 3)
                        : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right text-[var(--text-secondary)]">
                      {formatHoldDuration(holdHours)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-sans">
                      {tradeHref ? (
                        <Link
                          href={tradeHref}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                          <span>Check risk</span>
                          <ArrowRight className="h-3 w-3" />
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
                    className="px-4 py-8 text-center font-sans text-sm text-[var(--text-muted)]"
                  >
                    Paste signals above and click Run Signal Audit.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {auditResult?.assumptions && auditResult.assumptions.length > 0 && (
          <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2.5 text-[11px] text-[var(--text-muted)]">
            <strong className="text-[var(--text-secondary)]">
              Audit assumptions:
            </strong>{" "}
            {auditResult.assumptions.join(" ")}
          </div>
        )}
      </section>
    </div>
  );
}
