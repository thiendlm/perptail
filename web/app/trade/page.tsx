"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  XCircle,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Info,
  RefreshCw,
} from "lucide-react";
import { getTokenSecurity, postRisk, API_BASE_URL } from "@/lib/api";
import type {
  RiskRequest,
  RiskResponse,
  TokenSecurityResponse,
  TradeSide,
} from "@/lib/types";
import {
  formatInputNumber,
  formatPct,
  formatPrice,
  formatUsd,
  parseDecimal,
  sanitizeDecimalInput,
} from "@/lib/format";
import {
  COINGECKO_API_ATTRIBUTION,
  formatFundingSourceLabel,
  isBinanceSource,
  resolveAttributions,
} from "@/lib/attribution";
import {
  isTokenSecurityCheckId,
  normalizeTokenSecurity,
} from "@/lib/tokenSecurity";
import { AttributionBar } from "@/components/AttributionBar";
import { TermTooltip } from "@/components/TermTooltip";
import { TokenSecurityPanel } from "@/components/TokenSecurityPanel";
import { ExecutionVenueTabs } from "@/components/ExecutionVenueTabs";
import { ProofOfCheckPanel } from "@/components/ProofOfCheckPanel";
import { carryHistoricalSetup, type CarriedSetup } from "@/lib/carryOver";

function TradeContent() {
  const searchParams = useSearchParams();
  const sourceParam = searchParams.get("from");
  // Audit, Analyzer, and Arena setups are past signals: re-anchor them on the live price.
  const isHistoricalSetup =
    searchParams.get("historical") === "1" ||
    sourceParam === "audit" ||
    sourceParam === "analyzer" ||
    sourceParam === "arena";
  const [carried, setCarried] = useState<CarriedSetup | null>(null);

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
  const [riskPctDisplay, setRiskPctDisplay] = useState(
    searchParams.get("risk_pct") ?? "1.0"
  );
  const [leverage, setLeverage] = useState(
    searchParams.get("leverage") ?? "10"
  );
  const [holdHours, setHoldHours] = useState(
    searchParams.get("hold_hours") ?? "72"
  );
  // Risk venue = execution venue (kept in sync with the execution tab below).
  const [venue, setVenue] = useState(
    (searchParams.get("venue") ?? "pacifica").toLowerCase()
  );

  const [risk, setRisk] = useState<RiskResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [rawTokenSecurity, setRawTokenSecurity] =
    useState<TokenSecurityResponse | null>(null);
  const [secLoading, setSecLoading] = useState(false);
  const [secError, setSecError] = useState<string | null>(null);

  // Sync setup if user arrives with new query params from Arena, Audit, or Analyzer
  useEffect(() => {
    const qSymbol = searchParams.get("symbol");
    const qSide = searchParams.get("side");
    const qEntry = searchParams.get("entry");
    const qStop = searchParams.get("stop");
    const qTargets = searchParams.get("targets");
    const qLev = searchParams.get("leverage");
    const qRiskPct = searchParams.get("risk_pct");
    const qHold = searchParams.get("hold_hours");
    const qVenue = searchParams.get("venue");
    if (qSymbol) setSymbol(qSymbol.toUpperCase());
    if (qSide === "long" || qSide === "short") setSide(qSide);
    if (qEntry) setEntry(qEntry);
    if (qStop) setStop(qStop);
    if (qTargets !== null) setTargetsText(qTargets);
    if (qLev) setLeverage(qLev);
    if (qRiskPct) setRiskPctDisplay(qRiskPct);
    if (qHold) setHoldHours(qHold);
    if (qVenue) setVenue(qVenue.toLowerCase());
    setCarried(null);
  }, [searchParams]);

  const parsedTargets = useMemo(
    () =>
      targetsText
        .split(/[,/]/)
        .map((s) => parseDecimal(s))
        .filter((n) => Number.isFinite(n) && n > 0),
    [targetsText]
  );

  /**
   * Run /api/risk on the form. With `overrides.entry` (the actual order price, used right
   * before signing) it is a pure check: the result is returned, not shown in the form.
   */
  const evaluateRisk = useCallback(async (
    overrides?: { entry?: number }
  ): Promise<RiskResponse | null> => {
    const isOverride = overrides?.entry !== undefined;
    const entryNum = overrides?.entry ?? parseDecimal(entry);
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
      if (isOverride) return null;
      setRisk(null);
      setError(
        "Enter positive numbers for entry, stop, account, risk %, and leverage."
      );
      return null;
    }

    if (!isOverride) {
      setLoading(true);
      setError(null);
    }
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
      if (!isOverride) setRisk(res);
      return res;
    } catch (err) {
      if (isOverride) return null;
      setRisk(null);
      setError(
        err instanceof Error
          ? err.message
          : `Failed to reach PerpTail API at ${API_BASE_URL}`
      );
      return null;
    } finally {
      if (!isOverride) setLoading(false);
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

  // Historical setup: once /api/risk reports the live price, use it as the entry and keep
  // the stop / targets only where they are still on the correct side.
  useEffect(() => {
    if (!isHistoricalSetup || carried || !risk?.market_price) return;
    if (risk.symbol?.toUpperCase() !== symbol.trim().toUpperCase()) return;
    const next = carryHistoricalSetup({
      side,
      originalEntry: parseDecimal(entry),
      stop: parseDecimal(stop),
      targets: parsedTargets,
      marketPrice: Number(formatInputNumber(risk.market_price)),
    });
    setCarried(next);
    setEntry(formatInputNumber(next.entry));
    if (next.droppedTargets.length > 0) {
      setTargetsText(next.targets.map(formatInputNumber).join(","));
    }
  }, [isHistoricalSetup, carried, risk, symbol, side, entry, stop, parsedTargets]);

  const carryOverBlock =
    carried && carried.entry === parseDecimal(entry)
      ? !carried.stopOk
        ? `Historical stop ${stop} is on the wrong side of the live price ${formatInputNumber(carried.entry)}; set a new stop.`
        : parsedTargets.length === 0
          ? `Every historical target is on the wrong side of the live price ${formatInputNumber(carried.entry)}; set new targets.`
          : null
      : null;

  useEffect(() => {
    const cleanSymbol = symbol.trim().toUpperCase();
    if (!cleanSymbol) {
      setRawTokenSecurity(null);
      setSecError(null);
      return;
    }

    let active = true;
    const handle = window.setTimeout(() => {
      setSecLoading(true);
      setSecError(null);
      void (async () => {
        try {
          const res = await getTokenSecurity(cleanSymbol);
          if (active) setRawTokenSecurity(res);
        } catch (err) {
          if (active) {
            setRawTokenSecurity(null);
            setSecError(
              err instanceof Error ? err.message : "Unable to load token checks"
            );
          }
        } finally {
          if (active) setSecLoading(false);
        }
      })();
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [symbol]);

  const failedHardChecks = (risk?.checks ?? []).filter(
    (c) => !c.ok && c.hard !== false && !c.info
  );
  const failedSoftChecks = (risk?.checks ?? []).filter(
    (c) => !c.ok && c.hard === false && !c.info
  );
  const isRiskStale = Boolean(
    risk &&
      ((risk.symbol &&
        risk.symbol.toUpperCase() !== symbol.trim().toUpperCase()) ||
        (risk.side && risk.side !== side))
  );
  const blocked =
    !risk ||
    isRiskStale ||
    risk.blocked ||
    Boolean(error) ||
    loading ||
    Boolean(carryOverBlock);
  const blockedReasons = carryOverBlock
    ? [carryOverBlock]
    : error
    ? [error]
    : (loading || isRiskStale) && (!risk || isRiskStale)
      ? ["Waiting for live risk check…"]
      : failedHardChecks.map((c) => c.message);

  const fundingIsBinance = isBinanceSource(risk?.funding_source);
  const riskAttributions = resolveAttributions({
    attributions: risk?.attributions,
    attribution: fundingIsBinance ? undefined : risk?.attribution,
    fallback: fundingIsBinance
      ? [{ text: "Funding by Binance", url: "https://www.binance.com" }]
      : [COINGECKO_API_ATTRIBUTION],
    preferFallbackOverLegacy: true,
  });
  const tokenSecurity = useMemo(
    () =>
      normalizeTokenSecurity(
        symbol,
        rawTokenSecurity ?? risk?.token_security,
        risk?.checks
      ),
    [symbol, rawTokenSecurity, risk]
  );
  const positionRiskChecks = useMemo(
    () => (risk?.checks ?? []).filter((c) => !isTokenSecurityCheckId(c.id)),
    [risk]
  );
  const currentSetup = useMemo<RiskRequest | null>(() => {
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
      return null;
    }
    return {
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
    };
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
  const stopNumeric = parseDecimal(stop);

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="space-y-4">
        <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="pt-stamp">
              [ RISK GUARDRAIL &amp; DEVNET EXECUTION ]
            </span>
            {sourceParam && (
              <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
                Setup carried from {sourceParam}
              </span>
            )}
            {carried && (
              <span className="pt-pill border border-[var(--warn-border)] text-[var(--warn-text)]">
                Historical entry {formatInputNumber(carried.originalEntry)} replaced by live price{" "}
                {formatInputNumber(carried.entry)}
                {carried.droppedTargets.length > 0
                  ? ` · dropped targets ${carried.droppedTargets.map(formatInputNumber).join(", ")}`
                  : ""}
              </span>
            )}
          </div>
          <span className="pt-stamp">B 04</span>
        </div>

        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="pt-display text-[36px] leading-[1.04] sm:text-[48px]">
              Pre-Trade Risk &amp; <em className="pt-accent-word">Drift</em>{" "}
              Devnet
            </h1>
            <p className="mt-2.5 max-w-2xl text-sm text-[var(--text-secondary)]">
              Verify position sizing,{" "}
              <TermTooltip term="liquidation" label="liquidation distance" />,
              and <TermTooltip term="funding" label="funding drag" /> before
              signing. Execution stays locked while any hard guardrail fails.
            </p>
          </div>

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
              }}
              className="rounded-[4px] border border-[var(--profit-border)] bg-[var(--profit-bg)] px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-[var(--profit-text)] transition-colors duration-150 hover:brightness-110"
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
              }}
              className="rounded-[4px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.1em] text-[var(--loss-text)] transition-colors duration-150 hover:brightness-110"
            >
              Test blocked setup
            </button>
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start">
        {/* Left: Risk Input Form */}
        <section className="pt-card p-5 xl:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              Trade Parameters
            </h2>
            <button
              type="button"
              onClick={() => void evaluateRisk()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.12em] text-[var(--accent)] hover:underline"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>Recalculate</span>
            </button>
          </div>

          <div className="mt-5 space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">Symbol</span>
                <input
                  type="text"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  className="pt-input mt-1.5 w-full font-mono uppercase"
                />
              </label>

              <div>
                <span className="block uppercase tracking-[0.1em] text-[var(--text-secondary)]">
                  Side
                </span>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSide("long")}
                    className={`rounded-[4px] border py-2 font-mono text-xs font-semibold uppercase transition-colors duration-150 ${
                      side === "long"
                        ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                        : "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                    }`}
                  >
                    Long
                  </button>
                  <button
                    type="button"
                    onClick={() => setSide("short")}
                    className={`rounded-[4px] border py-2 font-mono text-xs font-semibold uppercase transition-colors duration-150 ${
                      side === "short"
                        ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        : "border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                    }`}
                  >
                    Short
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 items-end gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">
                  Account ($)
                </span>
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
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">
                  Risk (%) · <TermTooltip term="r" label="1R" />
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
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">Leverage (×)</span>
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
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">Hold (hours)</span>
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
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">Entry ($)</span>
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
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">
                  Stop-loss ($)
                </span>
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
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">
                  Targets (comma $)
                </span>
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={targetsText}
                  onChange={(e) => setTargetsText(e.target.value)}
                  placeholder="61, 63"
                  className="pt-input mt-1.5 w-full font-mono tabular-nums"
                />
              </label>

              <label className="block text-[var(--text-secondary)]">
                <span className="uppercase tracking-[0.1em]">Venue</span>
                <select
                  value={venue}
                  onChange={(e) => setVenue(e.target.value)}
                  className="pt-input mt-1.5 w-full"
                >
                  <option value="pacifica">Pacifica (Solana testnet)</option>
                  <option value="drift">Drift (Solana devnet)</option>
                  <option value="hyperliquid">Hyperliquid</option>
                </select>
              </label>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Right: Sizing Metrics + Guardrail Checks + Drift Devnet Execution */}
        <div className="space-y-6 xl:col-span-7">
          <section className="pt-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
                Position Sizing &amp; Guardrail Verdict
              </h2>
              <div className="flex flex-wrap items-center gap-3">
                {risk && (
                  <span
                    className={`pt-pill border ${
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
                        <span>Blocked</span>
                      </>
                    ) : failedSoftChecks.length > 0 ? (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5" />
                        <span>Pass with warnings</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>Guardrails passed</span>
                      </>
                    )}
                  </span>
                )}
                <AttributionBar items={riskAttributions} compact />
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-3">
              <div className="bg-[var(--bg-surface-2)] p-3.5">
                <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Position Size
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[var(--text-primary)]">
                  {risk ? formatUsd(risk.size_usd) : "—"}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {risk ? `${risk.size_base.toFixed(3)} ${symbol}` : "—"}
                </div>
              </div>

              <div className="bg-[var(--bg-surface-2)] p-3.5">
                <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Required Margin
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[var(--text-primary)]">
                  {risk ? formatUsd(risk.margin_usd) : "—"}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {leverage}× lev
                  {risk?.risk_usd !== undefined
                    ? ` · 1R = ${formatUsd(risk.risk_usd)}`
                    : ""}
                </div>
              </div>

              <div
                className={`p-3.5 ${
                  risk?.stop_beyond_liq
                    ? "bg-[var(--loss-bg)]"
                    : risk?.liq_buffer !== undefined && risk.liq_buffer < 0.1
                      ? "bg-[var(--warn-bg)]"
                      : "bg-[var(--bg-surface-2)]"
                }`}
              >
                <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  <TermTooltip term="liquidation" label="Est. Liquidation" />
                </div>
                <div
                  className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                    risk?.stop_beyond_liq
                      ? "text-[var(--loss-text)]"
                      : "text-[var(--text-primary)]"
                  }`}
                >
                  {risk ? formatPrice(risk.liq_price) : "—"}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  {risk?.liq_price_with_fees !== undefined
                    ? `w/ fees ${formatPrice(risk.liq_price_with_fees)}`
                    : `Stop ${formatPrice(Number.isFinite(stopNumeric) ? stopNumeric : null)}`}
                  {risk?.liq_buffer !== undefined
                    ? ` · buf ${Math.round(risk.liq_buffer * 100)}%`
                    : ""}
                </div>
              </div>

              <div className="bg-[var(--bg-surface-2)] p-3.5">
                <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  <TermTooltip term="funding" label="Funding Drag" />
                </div>
                <div
                  className={`mt-1 whitespace-nowrap font-mono text-lg font-semibold tabular-nums sm:text-xl ${
                    risk?.funding_drag_r === null ||
                    risk?.funding_drag_r === undefined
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
                  className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[var(--text-secondary)]"
                >
                  {!risk
                    ? "—"
                    : risk.funding_rate === null
                      ? formatFundingSourceLabel(risk.funding_source)
                      : `${formatPct(risk.funding_rate, 4, true)} / ${risk.funding_interval_h ?? 1}h`}
                </div>
              </div>

              <div className="bg-[var(--bg-surface-2)] p-3.5">
                <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Fee Drag
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[var(--text-primary)]">
                  {risk ? `${risk.fee_r.toFixed(3)}R` : "—"}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Entry + stop taker est.
                </div>
              </div>

              <div className="bg-[var(--bg-surface-2)] p-3.5">
                <div className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  <TermTooltip term="r" label="Target R-Multiples" />
                </div>
                <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[var(--profit-text)]">
                  {risk && risk.r_multiple_targets.length > 0
                    ? risk.r_multiple_targets
                        .map((r) => `${r.toFixed(2)}R`)
                        .join(" · ")
                    : "—"}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Before fees &amp; funding
                </div>
              </div>
            </div>

            {/* Checks list with HARD vs SOFT labels */}
            <div className="mt-5 space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="pt-stamp">
                  [ GUARDRAIL CHECKS · HARD BLOCKS · SOFT WARNS ]
                </h3>
                {risk?.funding_source && (
                  <span
                    title={risk.funding_source}
                    className={`font-mono text-[11px] ${
                      fundingIsBinance
                        ? "text-[var(--warn-text)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    Funding: {formatFundingSourceLabel(risk.funding_source)}
                  </span>
                )}
              </div>
              <ul className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)]">
                {positionRiskChecks.map((check) => {
                  const isInfo = check.info === true;
                  const isHard = check.hard !== false;
                  const rowTone = isInfo
                    ? "bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                    : check.ok
                      ? "bg-[var(--bg-surface-2)] text-[var(--text-body)]"
                      : isHard
                        ? "bg-[var(--loss-bg)] text-[var(--loss-text)]"
                        : "bg-[var(--warn-bg)] text-[var(--warn-text)]";

                  return (
                    <li
                      key={check.id}
                      className={`flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs ${rowTone}`}
                    >
                      <div className="flex items-start gap-2.5">
                        {isInfo ? (
                          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        ) : check.ok ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--profit-text)]" />
                        ) : isHard ? (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--loss-text)]" />
                        ) : (
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warn-text)]" />
                        )}
                        <span className="leading-relaxed">{check.message}</span>
                      </div>
                      <span
                        className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] ${
                          isInfo
                            ? "border-[var(--border-subtle)] text-[var(--text-muted)]"
                            : isHard
                              ? check.ok
                                ? "border-[var(--border-strong)] text-[var(--text-secondary)]"
                                : "border-[var(--loss-border)] text-[var(--loss-text)]"
                              : "border-[var(--warn-border)] text-[var(--warn-text)]"
                        }`}
                      >
                        {isInfo ? "Info" : isHard ? "Hard" : "Soft"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>

          {/* Token security (Solana) */}
          <TokenSecurityPanel
            symbol={symbol}
            security={tokenSecurity}
            loading={secLoading}
            error={secError}
          />

          {/* Execution venues: Pacifica testnet (default) + Drift devnet */}
          <ExecutionVenueTabs
            blocked={blocked}
            blockedReasons={blockedReasons}
            symbol={symbol}
            side={side}
            suggestedBaseSize={isRiskStale ? null : (risk?.size_base ?? null)}
            estimatedSizeUsd={isRiskStale ? null : (risk?.size_usd ?? null)}
            estimatedMarginUsd={isRiskStale ? null : (risk?.margin_usd ?? null)}
            entryPrice={parseDecimal(entry)}
            leverage={parseDecimal(leverage)}
            onRecheckRisk={evaluateRisk}
            riskVenue={venue}
            onVenueChange={setVenue}
          />

          {/* Proof-of-Check (Solana devnet Memo program) */}
          <ProofOfCheckPanel
            mode="risk"
            setup={currentSetup}
            risk={isRiskStale ? null : risk}
            tokenSecurity={tokenSecurity}
            blocked={blocked}
            blockedReasons={blockedReasons}
            onRecheckRisk={evaluateRisk}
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
