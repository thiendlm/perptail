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
} from "lucide-react";
import { postRisk, API_BASE_URL } from "@/lib/api";
import type { RiskResponse, TradeSide } from "@/lib/types";
import { formatPct, formatPrice } from "@/lib/format";
import { TermTooltip } from "@/components/TermTooltip";
import { DriftExecutionPanel } from "@/components/DriftExecutionPanel";

function TradeContent() {
  const searchParams = useSearchParams();

  const [symbol, setSymbol] = useState(
    (searchParams.get("symbol") ?? "SOL").toUpperCase()
  );
  const [side, setSide] = useState<TradeSide>(
    searchParams.get("side") === "short" ? "short" : "long"
  );
  const [entry, setEntry] = useState(searchParams.get("entry") ?? "200");
  const [stop, setStop] = useState(searchParams.get("stop") ?? "190");
  const [targetsText, setTargetsText] = useState(
    searchParams.get("targets") ?? "210,220,230"
  );
  const [accountUsd, setAccountUsd] = useState("10000");
  const [riskPctDisplay, setRiskPctDisplay] = useState("1.0");
  const [leverage, setLeverage] = useState(
    searchParams.get("leverage") ?? "5"
  );
  const [holdHours, setHoldHours] = useState("72");
  const [venue, setVenue] = useState("drift");

  const [risk, setRisk] = useState<RiskResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedTargets = useMemo(
    () =>
      targetsText
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    [targetsText]
  );

  const evaluateRisk = useCallback(async () => {
    const entryNum = Number(entry);
    const stopNum = Number(stop);
    const accountNum = Number(accountUsd);
    const riskPctDec = (Number(riskPctDisplay) || 0) / 100;
    const levNum = Number(leverage);
    const holdNum = Number(holdHours);

    if (
      !Number.isFinite(entryNum) ||
      entryNum <= 0 ||
      !Number.isFinite(stopNum) ||
      stopNum <= 0 ||
      !Number.isFinite(accountNum) ||
      accountNum <= 0 ||
      !Number.isFinite(levNum) ||
      levNum <= 0
    ) {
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
        targets: parsedTargets.length > 0 ? parsedTargets : [entryNum * 1.05],
        account_usd: accountNum,
        risk_pct: riskPctDec,
        leverage: levNum,
        venue,
        hold_hours: Number.isFinite(holdNum) && holdNum >= 0 ? holdNum : 72,
      });
      setRisk(res);
    } catch (err) {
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
    }, 150);
    return () => window.clearTimeout(handle);
  }, [evaluateRisk]);

  const failedChecks = (risk?.checks ?? []).filter((c) => !c.ok);
  const blocked = risk ? risk.blocked : true;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
            04 · Risk Guardrail &amp; Devnet Execution
          </p>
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
              setEntry("200");
              setStop("190");
              setTargetsText("210,220,230");
              setRiskPctDisplay("1.0");
              setLeverage("5");
              setHoldHours("72");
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
              setEntry("200");
              setStop("185");
              setTargetsText("210,220");
              setRiskPctDisplay("4.0");
              setLeverage("25");
              setHoldHours("168");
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
                  type="number"
                  min="10"
                  step="100"
                  value={accountUsd}
                  onChange={(e) => setAccountUsd(e.target.value)}
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>
                  Risk per trade (%) —{" "}
                  <TermTooltip term="r" label="1R" />
                </span>
                <input
                  type="number"
                  min="0.1"
                  max="100"
                  step="0.25"
                  value={riskPctDisplay}
                  onChange={(e) => setRiskPctDisplay(e.target.value)}
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span>Leverage (×)</span>
                <input
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  value={leverage}
                  onChange={(e) => setLeverage(e.target.value)}
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>Expected hold (hours)</span>
                <input
                  type="number"
                  min="1"
                  max="720"
                  step="8"
                  value={holdHours}
                  onChange={(e) => setHoldHours(e.target.value)}
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span>Entry price ($)</span>
                <input
                  type="number"
                  step="any"
                  value={entry}
                  onChange={(e) => setEntry(e.target.value)}
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span>Stop-loss ($)</span>
                <input
                  type="number"
                  step="any"
                  value={stop}
                  onChange={(e) => setStop(e.target.value)}
                  className="pt-input mt-1 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[var(--text-secondary)]">
                <span>Targets (comma-separated $)</span>
                <input
                  type="text"
                  value={targetsText}
                  onChange={(e) => setTargetsText(e.target.value)}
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
                  <option value="gmx">GMX V2 (Solana)</option>
                  <option value="binance">Binance Futures</option>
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
              {risk && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${
                    risk.blocked
                      ? "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                      : "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                  }`}
                >
                  {risk.blocked ? (
                    <>
                      <ShieldAlert className="h-3.5 w-3.5" />
                      <span>BLOCKED</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>GUARDRAILS PASSED</span>
                    </>
                  )}
                </span>
              )}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Position Size
                </div>
                <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                  {risk ? formatPrice(risk.size_usd) : "—"}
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
                  {risk ? formatPrice(risk.margin_usd) : "—"}
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {leverage}× leverage
                </div>
              </div>

              <div
                className={`rounded-md border p-3 ${
                  risk?.stop_beyond_liq
                    ? "border-[var(--loss-border)] bg-[var(--loss-bg)]"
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
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Stop: {formatPrice(Number(stop))}
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  <TermTooltip term="funding" label="Funding Drag" />
                </div>
                <div
                  className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                    (risk?.funding_drag_r ?? 0) > 0.25
                      ? "text-[var(--loss-text)]"
                      : (risk?.funding_drag_r ?? 0) > 0.1
                        ? "text-[var(--warn-text)]"
                        : "text-[var(--profit-text)]"
                  }`}
                >
                  {risk ? `${(risk.funding_drag_r * 100).toFixed(1)}% of 1R` : "—"}
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {risk
                    ? `${formatPct(risk.funding_rate, 3, true)} / 8h`
                    : "—"}
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  Fee Drag
                </div>
                <div className="mt-1 font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                  {risk ? `${risk.fee_r.toFixed(2)}R` : "—"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Round-trip taker est.
                </div>
              </div>

              <div className="rounded-md bg-[var(--bg-surface-2)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">
                  <TermTooltip term="r" label="Target R-Multiples" />
                </div>
                <div className="mt-1 font-mono text-sm font-bold tabular-nums text-[var(--profit-text)]">
                  {risk
                    ? risk.r_multiple_targets
                        .map((r) => `${r.toFixed(1)}R`)
                        .join(" · ")
                    : "—"}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Before fees &amp; funding
                </div>
              </div>
            </div>

            {/* Checks list with ✓ / ✗ */}
            <div className="mt-4 space-y-2 border-t border-[var(--border-subtle)] pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Guardrail Checks
              </h3>
              <ul className="space-y-2">
                {(risk?.checks ?? []).map((check) => (
                  <li
                    key={check.id}
                    className={`flex items-start gap-2.5 rounded-md border px-3 py-2 text-xs ${
                      check.ok
                        ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--text-primary)]"
                        : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                    }`}
                  >
                    {check.ok ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--profit-text)]" />
                    ) : (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--loss-text)]" />
                    )}
                    <span>{check.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {/* Drift Devnet Execution */}
          <DriftExecutionPanel
            blocked={blocked}
            blockedReasons={failedChecks.map((c) => c.message)}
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
