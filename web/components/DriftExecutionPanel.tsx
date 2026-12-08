"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import {
  ShieldAlert,
  ExternalLink,
  RefreshCw,
  Droplets,
  Wallet,
  Send,
  CheckCircle2,
  AlertTriangle,
  Ban,
} from "lucide-react";
import type { RiskResponse, TradeSide } from "@/lib/types";
import { formatUsd, parseDecimal, sanitizeDecimalInput } from "@/lib/format";
import {
  computeDriftOrderSize,
  formatDriftSize,
  type DriftMarketInfo,
} from "@/lib/driftSizing";

interface DriftStatus {
  cluster: "devnet";
  wallet: string;
  solBalance: number;
  usdcBalance: number;
  usdcAta: string;
  driftUserPda: string;
  driftAccountInitialized: boolean;
}

interface DriftTxBuildResponse {
  cluster: "devnet";
  marketIndex?: number;
  marketSymbol?: string;
  side?: TradeSide;
  baseSize?: number;
  description: string;
  transactionBase64: string;
  blockhash: string;
  lastValidBlockHeight: number;
  error?: string;
}

interface DriftExecutionPanelProps {
  blocked: boolean;
  blockedReasons: string[];
  symbol: string;
  side: TradeSide;
  suggestedBaseSize: number | null;
  estimatedSizeUsd?: number | null;
  estimatedMarginUsd?: number | null;
  entryPrice?: number;
  leverage?: number;
  onRecheckRisk: () => Promise<RiskResponse | null>;
}

function decodeBase64Transaction(base64: string): Transaction {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return Transaction.from(bytes);
}

export function DriftExecutionPanel({
  blocked,
  blockedReasons,
  symbol,
  side,
  suggestedBaseSize,
  estimatedSizeUsd = null,
  estimatedMarginUsd = null,
  entryPrice,
  leverage,
  onRecheckRisk,
}: DriftExecutionPanelProps) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, connected } = useWallet();

  const cleanSymbol = symbol.trim().toUpperCase();

  const [status, setStatus] = useState<DriftStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [marketInfo, setMarketInfo] = useState<DriftMarketInfo | null>(null);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [depositUsdc, setDepositUsdc] = useState("50");
  const [busyAction, setBusyAction] = useState<
    null | "faucet_usdc" | "init_and_deposit" | "rechecking_risk" | "place_order"
  >(null);
  const [lastTx, setLastTx] = useState<{
    signature: string;
    description: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Resolve Drift devnet market index, status, step size, and min order size for the form's symbol.
  useEffect(() => {
    if (!cleanSymbol) {
      setMarketInfo(null);
      setMarketError("Enter a symbol to check Drift devnet market support.");
      setMarketLoading(false);
      return;
    }

    let active = true;
    const handle = window.setTimeout(() => {
      setMarketLoading(true);
      setMarketError(null);
      void (async () => {
        try {
          const res = await fetch(
            `/api/drift?symbol=${encodeURIComponent(cleanSymbol)}`,
            { cache: "no-store" }
          );
          const json = (await res.json()) as DriftMarketInfo & {
            error?: string;
          };
          if (!res.ok) {
            throw new Error(
              json.error ?? "Failed to look up Drift devnet market."
            );
          }
          if (active) {
            setMarketInfo(json);
          }
        } catch (err) {
          if (active) {
            setMarketInfo(null);
            setMarketError(
              err instanceof Error
                ? err.message
                : "Failed to check Drift devnet market."
            );
          }
        } finally {
          if (active) setMarketLoading(false);
        }
      })();
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(handle);
    };
  }, [cleanSymbol]);

  const sizedOrder = useMemo(() => {
    if (
      !marketInfo ||
      !marketInfo.supported ||
      !marketInfo.marketSymbol ||
      !marketInfo.baseAssetSymbol ||
      marketInfo.orderStepSize === null ||
      marketInfo.minOrderSize === null
    ) {
      return null;
    }
    return computeDriftOrderSize({
      rawSizeBase: suggestedBaseSize,
      marketSymbol: marketInfo.marketSymbol,
      baseAssetSymbol: marketInfo.baseAssetSymbol,
      unitScale: marketInfo.unitScale,
      orderStepSize: marketInfo.orderStepSize,
      minOrderSize: marketInfo.minOrderSize,
    });
  }, [marketInfo, suggestedBaseSize]);

  const orderNotionalUsd = useMemo(() => {
    if (
      sizedOrder?.valid &&
      marketInfo &&
      entryPrice !== undefined &&
      Number.isFinite(entryPrice) &&
      entryPrice > 0
    ) {
      return sizedOrder.orderSize * marketInfo.unitScale * entryPrice;
    }
    return estimatedSizeUsd;
  }, [sizedOrder, marketInfo, entryPrice, estimatedSizeUsd]);

  const orderMarginUsd = useMemo(() => {
    if (
      orderNotionalUsd !== null &&
      leverage !== undefined &&
      Number.isFinite(leverage) &&
      leverage > 0
    ) {
      return orderNotionalUsd / leverage;
    }
    return estimatedMarginUsd;
  }, [orderNotionalUsd, leverage, estimatedMarginUsd]);

  const fetchStatus = useCallback(async () => {
    if (!publicKey) {
      setStatus(null);
      return;
    }
    setStatusLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/drift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "status",
          walletPubkey: publicKey.toBase58(),
        }),
      });
      const json = (await res.json()) as DriftStatus & { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to read Drift devnet status");
      }
      setStatus(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status lookup failed");
    } finally {
      setStatusLoading(false);
    }
  }, [publicKey]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const marketUnsupported =
    !marketLoading &&
    (Boolean(marketError) || (marketInfo !== null && !marketInfo.supported));
  const sizeInvalid =
    !marketLoading &&
    marketInfo?.supported === true &&
    sizedOrder !== null &&
    !sizedOrder.valid;

  const canBuildOrder =
    !blocked &&
    !marketLoading &&
    marketInfo?.supported === true &&
    sizedOrder?.valid === true;

  const disableReasons = useMemo(() => {
    const reasons: string[] = [];
    if (blocked) {
      reasons.push(
        ...(blockedReasons.length > 0
          ? blockedReasons
          : ["One or more hard risk guardrails failed."])
      );
    }
    if (marketError) {
      reasons.push(`Drift devnet market check failed: ${marketError}`);
    } else if (marketInfo && !marketInfo.supported && marketInfo.reason) {
      reasons.push(marketInfo.reason);
    }
    if (sizedOrder && !sizedOrder.valid && sizedOrder.reason) {
      reasons.push(sizedOrder.reason);
    }
    return reasons;
  }, [blocked, blockedReasons, marketError, marketInfo, sizedOrder]);

  const runUnsignedFlow = async (
    action: "faucet_usdc" | "init_and_deposit" | "place_order"
  ) => {
    if (!publicKey) {
      setError(
        "Connect a Solana devnet wallet (Phantom, Solflare, or Backpack) first."
      );
      return;
    }

    if (action === "place_order") {
      if (!canBuildOrder || !marketInfo || !marketInfo.supported) {
        return;
      }

      // Re-check live /api/risk right before building the transaction.
      setBusyAction("rechecking_risk");
      setError(null);
      try {
        const latestRisk = await onRecheckRisk();
        if (!latestRisk) {
          setError(
            "Pre-sign risk check failed. Transaction was not built."
          );
          return;
        }
        if (latestRisk.blocked) {
          const hardFailures = (latestRisk.checks ?? [])
            .filter((c) => !c.ok && c.hard !== false && !c.info)
            .map((c) => c.message);
          setError(
            `Blocked on pre-sign /api/risk re-check: ${
              hardFailures.join(" · ") || "One or more hard guardrails failed."
            }`
          );
          return;
        }

        const freshSized = computeDriftOrderSize({
          rawSizeBase: latestRisk.size_base,
          marketSymbol: marketInfo.marketSymbol!,
          baseAssetSymbol: marketInfo.baseAssetSymbol!,
          unitScale: marketInfo.unitScale,
          orderStepSize: marketInfo.orderStepSize!,
          minOrderSize: marketInfo.minOrderSize!,
        });

        if (!freshSized.valid) {
          setError(
            freshSized.reason ??
              "Order size from latest risk check is below market minimum."
          );
          return;
        }

        setBusyAction("place_order");
        const res = await fetch("/api/drift", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "place_order",
            walletPubkey: publicKey.toBase58(),
            symbol: cleanSymbol,
            side,
            baseSize: freshSized.orderSize,
          }),
        });
        const built = (await res.json()) as DriftTxBuildResponse;
        if (!res.ok || !built.transactionBase64) {
          throw new Error(
            built.error ?? "Failed to construct Drift devnet transaction"
          );
        }

        const tx = decodeBase64Transaction(built.transactionBase64);
        const signature = await sendTransaction(tx, connection);
        await connection.confirmTransaction(
          {
            signature,
            blockhash: built.blockhash,
            lastValidBlockHeight: built.lastValidBlockHeight,
          },
          "confirmed"
        );

        setLastTx({ signature, description: built.description });
        await fetchStatus();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Transaction cancelled or failed"
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }

    setBusyAction(action);
    setError(null);
    try {
      const res = await fetch("/api/drift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          walletPubkey: publicKey.toBase58(),
          amountUsdc: parseDecimal(depositUsdc) || 50,
        }),
      });
      const built = (await res.json()) as DriftTxBuildResponse;
      if (!res.ok || !built.transactionBase64) {
        throw new Error(
          built.error ?? "Failed to construct Drift devnet transaction"
        );
      }

      const tx = decodeBase64Transaction(built.transactionBase64);
      const signature = await sendTransaction(tx, connection);
      await connection.confirmTransaction(
        {
          signature,
          blockhash: built.blockhash,
          lastValidBlockHeight: built.lastValidBlockHeight,
        },
        "confirmed"
      );

      setLastTx({ signature, description: built.description });
      await fetchStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Transaction cancelled or failed"
      );
    } finally {
      setBusyAction(null);
    }
  };

  const blockedTooltip = !canBuildOrder
    ? disableReasons.join(" ") || "Execution unavailable."
    : !connected
      ? "Connect a Solana devnet wallet in the top right to sign."
      : `Re-verify risk and sign ${side.toUpperCase()} ${sizedOrder?.formattedSize} ${marketInfo?.marketSymbol} on Drift devnet.`;

  const displayMarket =
    marketInfo?.marketSymbol ?? (cleanSymbol ? `${cleanSymbol}-PERP` : "—");
  const displayBaseUnit = marketInfo?.baseAssetSymbol ?? (cleanSymbol || "—");

  return (
    <section className="pt-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              Execute on Drift Devnet
            </h2>
            <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
              [ Solana Devnet ]
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Unsigned transactions are built via{" "}
            <code className="font-mono text-[var(--text-body)]">
              @drift-labs/sdk
            </code>{" "}
            and signed strictly inside your wallet.
          </p>
        </div>

        {connected && (
          <button
            type="button"
            onClick={() => void fetchStatus()}
            disabled={statusLoading}
            className="pt-btn-ghost px-2.5 py-1.5 text-xs"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${statusLoading ? "animate-spin" : ""}`}
            />
            <span>Sync devnet</span>
          </button>
        )}
      </div>

      {/* Devnet wallet & faucet readiness */}
      <div className="mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-[0.12em] text-[var(--text-primary)]">
            <Wallet className="h-3.5 w-3.5 text-[var(--accent)]" />
            Devnet Wallet Readiness
          </span>
          {!connected && (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              Wallet not connected
            </span>
          )}
        </div>

        {connected && status ? (
          <div className="mt-3 grid grid-cols-3 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] font-mono tabular-nums">
            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Devnet SOL
              </div>
              <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {status.solBalance.toFixed(3)}
              </div>
            </div>
            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Devnet USDC
              </div>
              <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                ${status.usdcBalance.toFixed(2)}
              </div>
            </div>
            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Drift Account
              </div>
              <div
                className={`mt-0.5 font-sans font-semibold ${
                  status.driftAccountInitialized
                    ? "text-[var(--profit-text)]"
                    : "text-[var(--warn-text)]"
                }`}
              >
                {status.driftAccountInitialized ? "Ready" : "Not init"}
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-[var(--text-secondary)]">
            Connect Phantom, Solflare, or Backpack (switched to Devnet) to check
            SOL / devnet USDC balances and sign Drift transactions.
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)]">
          <span>
            Need devnet SOL?{" "}
            <a
              href="https://faucet.solana.com"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] hover:underline"
            >
              faucet.solana.com
              <ExternalLink className="h-3 w-3" />
            </a>
          </span>
          <span>·</span>
          <span>
            Devnet USDC mint:{" "}
            <code className="font-mono text-[var(--text-secondary)]">
              8zGu...PHe2
            </code>
          </span>
        </div>
      </div>

      {/* Setup steps: Faucet USDC + Init/Deposit */}
      <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => void runUnsignedFlow("faucet_usdc")}
          disabled={!connected || busyAction !== null}
          className="pt-btn-ghost px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Droplets className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>
            {busyAction === "faucet_usdc"
              ? "Minting..."
              : "1. Mint 100 Devnet USDC"}
          </span>
        </button>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={depositUsdc}
            onChange={(e) => setDepositUsdc(sanitizeDecimalInput(e.target.value))}
            aria-label="Deposit USDC amount"
            className="pt-input w-20 py-2 text-right font-mono text-xs tabular-nums"
          />
          <button
            type="button"
            onClick={() => void runUnsignedFlow("init_and_deposit")}
            disabled={!connected || busyAction !== null}
            className="pt-btn-outline flex-1 px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busyAction === "init_and_deposit"
              ? "Depositing..."
              : status?.driftAccountInitialized
                ? "2. Deposit USDC"
                : "2. Init Drift + Deposit"}
          </button>
        </div>
      </div>

      {/* Pre-sign Exact Order Summary + Guarded Execute Button */}
      <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
        <div className="mb-3 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
            <span className="pt-stamp">[ PRE-SIGN ORDER SUMMARY ]</span>
            {marketLoading ? (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
                <RefreshCw className="h-3 w-3 animate-spin" />
                Checking devnet market…
              </span>
            ) : marketInfo?.supported ? (
              <span className="rounded-[2px] border border-[var(--profit-border)] bg-[var(--profit-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--profit-text)]">
                Devnet #{marketInfo.marketIndex} · Active
              </span>
            ) : (
              <span className="rounded-[2px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--loss-text)]">
                {marketInfo?.marketStatus
                  ? `Devnet ${marketInfo.marketStatus}`
                  : "Not on devnet"}
              </span>
            )}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] sm:grid-cols-4">
            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Market
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                {marketInfo?.supported
                  ? marketInfo.marketSymbol
                  : cleanSymbol || "—"}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                {marketInfo?.supported
                  ? `Index #${marketInfo.marketIndex}`
                  : "No active devnet perp"}
              </div>
            </div>

            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Side · Type
              </div>
              <div
                className={`mt-0.5 font-mono text-xs font-semibold uppercase ${
                  side === "long"
                    ? "text-[var(--profit-text)]"
                    : "text-[var(--loss-text)]"
                }`}
              >
                {side}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                Market order
              </div>
            </div>

            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Order Size
              </div>
              <div
                className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                  sizeInvalid
                    ? "text-[var(--loss-text)]"
                    : "text-[var(--text-primary)]"
                }`}
              >
                {sizedOrder?.valid
                  ? `${sizedOrder.formattedSize} ${displayBaseUnit}`
                  : "—"}
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                {marketInfo?.supported &&
                marketInfo.orderStepSize !== null &&
                sizedOrder
                  ? `step ${formatDriftSize(marketInfo.orderStepSize, marketInfo.orderStepSize)} · min ${formatDriftSize(sizedOrder.effectiveMinOrderSize, marketInfo.orderStepSize)}`
                  : "Sized from risk API"}
              </div>
            </div>

            <div className="bg-[var(--bg-surface)] p-2.5">
              <div className="text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                Est. Notional
              </div>
              <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                {orderNotionalUsd !== null ? formatUsd(orderNotionalUsd) : "—"}
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                {orderMarginUsd !== null
                  ? `Margin ${formatUsd(orderMarginUsd)}`
                  : "—"}
              </div>
            </div>
          </div>

          {marketInfo?.supported &&
            sizedOrder?.valid &&
            suggestedBaseSize !== null && (
              <p className="mt-2.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                Exact order: {side.toUpperCase()} {sizedOrder.formattedSize}{" "}
                {displayMarket} (risk size{" "}
                {suggestedBaseSize.toFixed(4)} {cleanSymbol}
                {marketInfo.unitScale > 1
                  ? ` = ${sizedOrder.scaledRawSize.toFixed(3)} ${displayBaseUnit}`
                  : ""}
                , rounded to step, re-checked against /api/risk before signing).
              </p>
            )}
        </div>

        <div title={blockedTooltip} className="w-full">
          <button
            type="button"
            onClick={() => void runUnsignedFlow("place_order")}
            disabled={!canBuildOrder || !connected || busyAction !== null}
            aria-disabled={!canBuildOrder || !connected}
            className={
              blocked || marketUnsupported || sizeInvalid
                ? "inline-flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-[4px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-4 py-3 text-sm font-semibold text-[var(--loss-text)]"
                : !connected || marketLoading
                  ? "pt-btn-outline w-full cursor-not-allowed px-4 py-3 text-xs opacity-75"
                  : "pt-btn-primary w-full px-4 py-3.5 text-sm"
            }
          >
            {blocked ? (
              <>
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Execute on Drift devnet — BLOCKED</span>
              </>
            ) : marketLoading ? (
              <>
                <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
                <span>Checking Drift devnet market for {cleanSymbol}...</span>
              </>
            ) : marketUnsupported ? (
              <>
                <Ban className="h-4 w-4 shrink-0" />
                <span>
                  {cleanSymbol || "Symbol"} unavailable on Drift devnet
                </span>
              </>
            ) : sizeInvalid ? (
              <>
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>
                  Order size below {displayMarket} minimum
                </span>
              </>
            ) : !connected ? (
              <>
                <Wallet className="h-4 w-4 shrink-0" />
                <span>
                  Connect devnet wallet to execute {side.toUpperCase()}{" "}
                  {sizedOrder?.formattedSize} {displayMarket}
                </span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4 shrink-0" />
                <span>
                  {busyAction === "rechecking_risk"
                    ? "Re-checking /api/risk guardrails..."
                    : busyAction === "place_order"
                      ? "Waiting for wallet signature..."
                      : `Execute ${side.toUpperCase()} ${sizedOrder?.formattedSize} ${displayMarket} on Drift devnet`}
                </span>
              </>
            )}
          </button>
        </div>

        {!canBuildOrder && !marketLoading && disableReasons.length > 0 && (
          <div
            role="status"
            className="mt-2.5 border border-[var(--loss-border)] bg-[var(--loss-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--loss-text)]"
          >
            <strong>
              {blocked ? "Why it's blocked:" : "Why Execute is disabled:"}
            </strong>{" "}
            {disableReasons.join(" · ")}
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {lastTx && (
        <div className="mt-3 border border-[var(--profit-border)] bg-[var(--profit-bg)] p-3.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--profit-text)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>Confirmed on Solana Devnet: {lastTx.description}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
            <code className="break-all font-mono text-[11px] text-[var(--text-primary)]">
              {lastTx.signature}
            </code>
            <a
              href={`https://explorer.solana.com/tx/${lastTx.signature}?cluster=devnet`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
            >
              <span>Solana Explorer</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
