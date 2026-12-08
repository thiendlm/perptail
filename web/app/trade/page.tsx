"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  XCircle,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
} from "lucide-react";
import { postRisk, API_BASE_URL } from "@/lib/api";
import type { RiskResponse, TradeSide } from "@/lib/types";
import {
  formatPct,
  formatPrice,
  formatUsd,
  parseDecimal,
  sanitizeDecimalInput,
} from "@/lib/format";
import { TermTooltip } from "@/components/TermTooltip";
import { DriftExecutionPanel } from "@/components/DriftExecutionPanel";

function TradeContent() {
  const searchParams = useSearchParams();
  const sourceParam = searchParams.get("from");

  const [symbol, setSymbol] = useState(
    (searchParams.get("symbol") ?? "SOL").toUpperCase()
  );
  const [side, setSide] = useState<TradeSide>(
    searchParams.get("side") === "short" ? "short" : "long"
  );
  const [entry, setEntry] = useState(searchParams.get("entry") ?? "59.3");
  const [stop, setStop] = useState(searchParams.get("stop") ?? "57.5");
  const [targetsText, setTargetsText] = useState(
    searchParams.get("targets") ?? "61,63"
  );
  const [accountUsd, setAccountUsd] = useState("1000");
  const [riskPctDisplay, setRiskPctDisplay] = useState("1.0");
  const [leverage, setLeverage] = useState(
    searchParams.get("leverage") ?? "10"
  );
  const [holdHours, setHoldHours] = useState("72");
  const [venue, setVenue] = useState("drift");

  const [risk, setRisk] = useState<RiskResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync setup if user arrives with new query params from Audit or Analyzer
  useEffect(() => {
    const qSymbol = searchParams.get("symbol");
    const qSide = searchParams.get("side");
    const qEntry = searchParams.get("entry");
    const qStop = searchParams.get("stop");
    const qTargets = searchParams.get("targets");
    const qLev = searchParams.get("leverage");
    if (qSymbol) setSymbol(qSymbol.toUpperCase());
    if (qSide === "long" || qSide === "short") setSide(qSide);
    if (qEntry) setEntry(qEntry);
    if (qStop) setStop(qStop);
    if (qTargets !== null) setTargetsText(qTargets);
    if (qLev) setLeverage(qLev);
  }, [searchParams]);

  const parsedTargets = useMemo(
    () =>
      targetsText
        .split(/[,/]/)
        .map((s) => parseDecimal(s))
        .filter((n) => Number.isFinite(n) && n > 0),
    [targetsText]
  );

  const evaluateRisk = useCallback(async () => {
    const entryNum = parseDecimal(entry);
    const stopNum = parseDecimal(stop);
    const accountNum = parseDecimal(accountUsd);
    const riskPctNum = parseDecimal(riskPctDisplay);
    const levNum = parseDecimal(leverage);
    const holdNum = parseDecimal(holdHours);

    if (
      !Number.isFinite(entryNum) ||
      entryNum <= 0 ||
      !Number.isFinite(stopNum) ||
      stopNum <= 0 ||
      !Number.isFinite(accountNum) ||
      accountNum <= 0 ||
      !Number.isFinite(riskPctNum) ||
      riskPctNum <= 0 ||
      !Number.isFinite(levNum) ||
      levNum <= 0
    ) {
      setRisk(null);
      setError("Enter positive numbers for entry, stop, account, risk %, and leverage.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await postRisk({
        symbol: symbol.trim().toUpperCase() || "SOL",
        side,
        entry: entryNum,
        stop: stopNum,
        targets:
          parsedTargets.length > 0
            ? parsedTargets
            : [side === "long" ? entryNum * 1.05 : entryNum * 0.95],
        account_usd: accountNum,
        risk_pct: riskPctNum / 100,
        leverage: levNum,
        venue,
        hold_hours: Number.isFinite(holdNum) && holdNum >= 0 ? holdNum : 72,
      });
      setRisk(res);
    } catch (err) {
      setRisk(null);
      setError(
        err instanceof Error
          ? err.message
          : `Failed to reach PerpTail API at ${API_BASE_URL}`
      );
    } finally {
      setLoading(false);
    }
  }, [
    symbol,
    side,
    entry,
    stop,
    parsedTargets,
    accountUsd,
    riskPctDisplay,
    leverage,
    venue,
    holdHours,
  ]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void evaluateRisk();
    }, 220);
    return () => window.clearTimeout(handle);
  }, [evaluateRisk]);

  const failedHardChecks = (risk?.checks ?? []).filter(
    (c) => !c.ok && c.hard !== false
  );
  const failedSoftChecks = (risk?.checks ?? []).filter(
    (c) => !c.ok && c.hard === false
  );
  const blocked = !risk || risk.blocked || Boolean(error) || loading;
  const blockedReasons = error
    ? [error]
    : loading && !risk
      ? ["Waiting for live risk check…"]
      : failedHardChecks.map((c) => c.message);

  const attribution = risk?.attribution ?? {
    text: "Data provided by CoinGecko",
    url: "https://www.coingecko.com/en/api",
  };
  const stopNumeric = parseDecimal(stop);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
              04 · Risk Guardrail &amp; Devnet Execution
            </p>
            {sourceParam && (
              <span className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-bg)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[var(--accent)]">
                Setup carried from {sourceParam}
              </span>
            )}
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            Pre-Trade Risk Check &amp; Drift Devnet
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--text-secondary)]">
            Verify position sizing,{" "}
            <TermTooltip term="liquidation" label="liquidation distance" />, and{" "}
            <TermTooltip term="funding" label="funding drag" /> before signing.
            Execution stays locked while any hard guardrail fails.
          </p>
        </div>

        {/* Quick demo toggle presets to test blocked vs safe states */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSymbol("SOL");
              setSide("long");
              setEntry("59.3");
              setStop("57.5");
              setTargetsText("61,63");
              setAccountUsd("1000");
              setRiskPctDisplay("1.0");
              setLeverage("10");
              setHoldHours("72");
              setVenue("drift");
            }}
            className="rounded-md border border-[var(--profit-border)] bg-[var(--profit-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--profit-text)] hover:brightness-110"
          >
            Load safe setup
          </button>
          <button
            type="button"
            onClick={() => {
              setSymbol("SOL");
              setSide("long");
              setEntry("59.3");
              setStop("55");
              setTargetsText("61,63");
              setAccountUsd("1000");
              setRiskPctDisplay("3.0");
              setLeverage("25");
              setHoldHours("72");
              setVenue("drift");
            }}
            className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--warn-text)] hover:brightness-110"
          >
            Test blocked setup
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Risk Input Form */}
        <section className="pt-card p-4 sm:p-5 xl:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Trade Parameters
            </h2>
            <button
              type="button"
              onClick={() => void evaluateRisk()}
              disabled={loading}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
              <span>Recalculate</span>
            </button>
          </div>

          <div className="mt-4 space-y-3.5 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span>Symbol</span>
                <input
                  type="text"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  className="pt-input mt-1 w-full font-mono uppercase"
                />
              </label>

              <div>
                <span className="block text-[var(--text-secondary)]">Side</span>
                <div className="mt-1 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSide("long")}
                    className={`rounded-md border py-2 font-mono text-xs font-bold uppercase transition-colors ${
                      side === "long"
                        ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                    }`}
                  >
                    Long
                  </button>
                  <button
                    type="button"
                    onClick={() => setSide("short")}
                    className={`rounded-md border py-2 font-mono text-xs font-bold uppercase transition-colors ${
                      side === "short"
                        ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                    }`}
                  >
                    Short
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span>Account equity (USD)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={accountUsd}
                  onChange={(e) =>
                    setAccountUsd(sanitizeDecimalInput(e.target.value))
                  }
                  placeholder="1000"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>
                  Risk per trade (%) —{" "}
                  <TermTooltip term="r" label="1R" />
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={riskPctDisplay}
                  onChange={(e) =>
                    setRiskPctDisplay(sanitizeDecimalInput(e.target.value))
                  }
                  placeholder="1.0"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span>Leverage (×)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={leverage}
                  onChange={(e) =>
                    setLeverage(sanitizeDecimalInput(e.target.value))
                  }
                  placeholder="10"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>Expected hold (hours)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={holdHours}
                  onChange={(e) =>
                    setHoldHours(sanitizeDecimalInput(e.target.value))
                  }
                  placeholder="72"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span>Entry price ($)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={entry}
                  onChange={(e) =>
                    setEntry(sanitizeDecimalInput(e.target.value))
                  }
                  placeholder="59.3"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>Stop-loss ($)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  value={stop}
                  onChange={(e) =>
                    setStop(sanitizeDecimalInput(e.target.value))
                  }
                  placeholder="57.5"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[var(--text-secondary)]">
                <span>Targets (comma-separated $)</span>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={targetsText}
                  onChange={(e) => setTargetsText(e.target.value)}
                  placeholder="61, 63"
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>Venue</span>
                <select
                  value={venue}
                  onChange={(e) => setVenue(e.target.value)}
                  className="pt-input mt-1 w-full"
                >
                  <option value="drift">Drift (Solana devnet)</option>
                  <option value="pacifica">Pacifica (Solana)</option>
                  <option value="hyperliquid">Hyperliquid</option>
                </select>
              </label>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-md border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Right: Sizing Metrics + Guardrail Checks + Drift Devnet Execution */}
        <div className="space-y-4 xl:col-span-7">
          {/* Position Sizing & Risk Readout */}
          <section className="pt-card p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Position Sizing &amp; Guardrail Verdict
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {risk && (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${
                      risk.blocked
                        ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        : failedSoftChecks.length > 0
                          ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                          : "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                    }`}
                  >
                    {risk.blocked ? (
                      <>
                        <ShieldAlert className="h-3.5 w-3.5" />
                        <span>BLOCKED</span>
                      </>
                    ) : failedSoftChecks.length > 0 ? (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>PASS WITH WARNINGS</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>GUARDRAILS PASSED</span>
                      </>
                    )}
                  </span>
                )}
                <a
                  href={attribution.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
                >
                  <span>{attribution.text}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Position Size
                </div>
                <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                  {risk ? formatUsd(risk.size_usd) : "—"}
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {risk ? `${risk.size_base.toFixed(3)} ${symbol}` : "—"}
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Required Margin
                </div>
                <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                  {risk ? formatUsd(risk.margin_usd) : "—"}
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {leverage}× leverage
                  {risk?.risk_usd !== undefined
                    ? ` · 1R = ${formatUsd(risk.risk_usd)}`
                    : ""}
                </div>
              </div>

              <div
                className={`rounded-md border p-3 ${
                  risk?.stop_beyond_liq
                    ? "border-[var(--loss-border)] bg-[var(--loss-bg)]"
                    : risk?.liq_buffer !== undefined && risk.liq_buffer < 0.1
                      ? "border-[var(--warn-border)] bg-[var(--warn-bg)]"
                      : "border-transparent bg-[var(--bg-surface-2)]"
                }`}
              >
                <div className="text-[11px] text-[var(--text-muted)]">
                  <TermTooltip term="liquidation" label="Est. Liquidation" />
                </div>
                <div
                  className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                    risk?.stop_beyond_liq
                      ? "text-[var(--loss-text)]"
                      : "text-[var(--text-primary)]"
                  }`}
                >
                  {risk ? formatPrice(risk.liq_price) : "—"}
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {risk?.liq_price_with_fees !== undefined
                    ? `w/ fees: ${formatPrice(risk.liq_price_with_fees)}`
                    : `Stop: ${formatPrice(Number.isFinite(stopNumeric) ? stopNumeric : null)}`}
                  {risk?.liq_buffer !== undefined
                    ? ` · buf ${Math.round(risk.liq_buffer * 100)}%`
                    : ""}
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  <TermTooltip term="funding" label="Funding Drag" />
                </div>
                <div
                  className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                    risk?.funding_drag_r === null || risk?.funding_drag_r === undefined
                      ? "text-[var(--loss-text)]"
                      : risk.funding_drag_r > 0.25
                        ? "text-[var(--loss-text)]"
                        : risk.funding_drag_r > 0.1
                          ? "text-[var(--warn-text)]"
                          : "text-[var(--profit-text)]"
                  }`}
                >
                  {!risk
                    ? "—"
                    : risk.funding_drag_r === null
                      ? "Unavailable"
                      : `${(risk.funding_drag_r * 100).toFixed(1)}% of 1R`}
                </div>
                <div
                  title={risk?.funding_source}
                  className="truncate font-mono text-[11px] tabular-nums text-[var(--text-secondary)]"
                >
                  {!risk
                    ? "—"
                    : risk.funding_rate === null
                      ? risk.funding_source ?? "unavailable"
                      : `${formatPct(risk.funding_rate, 4, true)} / ${risk.funding_interval_h ?? 1}h`}
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Fee Drag
                </div>
                <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                  {risk ? `${risk.fee_r.toFixed(3)}R` : "—"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Entry + stop taker est.
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  <TermTooltip term="r" label="Target R-Multiples" />
                </div>
                <div className="mt-1 font-mono text-sm font-bold tabular-nums text-[var(--profit-text)]">
                  {risk && risk.r_multiple_targets.length > 0
                    ? risk.r_multiple_targets
                        .map((r) => `${r.toFixed(2)}R`)
                        .join(" · ")
                    : "—"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Before fees &amp; funding
                </div>
              </div>
            </div>

            {/* Checks list with hard vs soft badges */}
            <div className="mt-4 space-y-2 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Guardrail Checks (Hard blocks · Soft warns)
                </h3>
                {risk?.funding_source && (
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    Funding: {risk.funding_source}
                  </span>
                )}
              </div>
              <ul className="space-y-2">
                {(risk?.checks ?? []).map((check) => {
                  const isHard = check.hard !== false;
                  const rowTone = check.ok
                    ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--text-primary)]"
                    : isHard
                      ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                      : "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]";

                  return (
                    <li
                      key={check.id}
                      className={`flex items-start justify-between gap-2.5 rounded-md border px-3 py-2 text-xs ${rowTone}`}
                    >
                      <div className="flex items-start gap-2.5">
                        {check.ok ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--profit-text)]" />
                        ) : isHard ? (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--loss-text)]" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn-text)]" />
                        )}
                        <span>{check.message}</span>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          isHard
                            ? check.ok
                              ? "bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                              : "bg-[var(--loss-bg)] text-[var(--loss-text)] border border-[var(--loss-border)]"
                            : "bg-[var(--bg-surface)] text-[var(--warn-text)] border border-[var(--warn-border)]"
                        }`}
                      >
                        {isHard ? "Hard" : "Soft"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>

          {/* Drift Devnet Execution */}
          <DriftExecutionPanel
            blocked={blocked}
            blockedReasons={blockedReasons}
            symbol={symbol}
            side={side}
            suggestedBaseSize={risk?.size_base ?? 0.1}
          />
        </div>
      </div>
    </div>
  );
}

export default function TradePage() {
  return (
    <Suspense
      fallback={
        <div className="pt-card p-6 text-sm text-[var(--text-muted)]">
          Loading Risk Guardrail &amp; Drift Devnet Trade screen…
        </div>
      }
    >
      <TradeContent />
    </Suspense>
  );
}
