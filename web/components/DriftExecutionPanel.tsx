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
  Terminal,
  ChevronDown,
} from "lucide-react";
import type { RiskResponse, TradeSide } from "@/lib/types";
import { formatUsd, parseDecimal, sanitizeDecimalInput } from "@/lib/format";
import {
  computeDriftOrderSize,
  formatDriftSize,
  type DriftMarketInfo,
  type DriftSimulationErrorResponse,
  type DriftStatusResponse,
} from "@/lib/driftSizing";

interface DriftTxBuildResponse {
  cluster: "devnet";
  simulationPassed?: boolean;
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
  /** Re-run /api/risk; `entry` overrides the form entry with the actual order price. */
  onRecheckRisk: (overrides?: { entry?: number }) => Promise<RiskResponse | null>;
}

function decodeBase64Transaction(base64: string): Transaction {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return Transaction.from(bytes);
}

function isSimulationErrorPayload(
  payload: unknown
): payload is DriftSimulationErrorResponse {
  return (
    Boolean(payload) &&
    typeof payload === "object" &&
    (payload as { simulationFailed?: unknown }).simulationFailed === true
  );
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

  const [status, setStatus] = useState<DriftStatusResponse | null>(null);
  /** When devnet oracles are stale the panel starts collapsed to the notice. */
  const [showStaleDetails, setShowStaleDetails] = useState(false);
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
  const [simFailure, setSimFailure] =
    useState<DriftSimulationErrorResponse | null>(null);

  // Resolve Drift devnet market index, status, oracle health, step size, and min order size.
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

  // Required initial margin is the higher of the risk form's margin and Drift's on-chain initial margin ratio.
  const requiredInitialMarginUsd = useMemo(() => {
    const driftOnchainMargin =
      orderNotionalUsd !== null &&
      marketInfo?.initialMarginRatio !== null &&
      marketInfo?.initialMarginRatio !== undefined
        ? orderNotionalUsd * marketInfo.initialMarginRatio
        : 0;
    if (orderMarginUsd !== null) {
      return Math.max(orderMarginUsd, driftOnchainMargin);
    }
    return driftOnchainMargin > 0 ? driftOnchainMargin : null;
  }, [orderMarginUsd, orderNotionalUsd, marketInfo]);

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
      const json = (await res.json()) as DriftStatusResponse & {
        error?: string;
      };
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
  const oracleStale =
    !marketLoading &&
    marketInfo?.supported === true &&
    marketInfo.oracleStale === true;
  const sizeInvalid =
    !marketLoading &&
    marketInfo?.supported === true &&
    sizedOrder !== null &&
    !sizedOrder.valid;

  // Step-by-step wallet readiness gates when connected
  const needsSolForFees = connected && status !== null && status.solBalance <= 0;
  const hasUsdc = status !== null && status.usdcBalance > 0;
  const hasDriftCollateral =
    status !== null &&
    status.driftAccountInitialized &&
    status.totalCollateralUsd > 0;
  const collateralInsufficient =
    connected &&
    status !== null &&
    (!status.driftAccountInitialized ||
      status.freeCollateralUsd <= 0 ||
      (requiredInitialMarginUsd !== null &&
        status.freeCollateralUsd + 1e-6 < requiredInitialMarginUsd));

  // Step 1: Mint only if no USDC
  const canMintUsdc =
    connected &&
    status !== null &&
    !statusLoading &&
    status.usdcBalance <= 0 &&
    busyAction === null;

  // Step 2: Init+Deposit only if user holds devnet USDC AND (no Drift user OR zero collateral OR free collateral < required margin)
  const canInitOrDeposit =
    connected &&
    status !== null &&
    !statusLoading &&
    status.usdcBalance > 0 &&
    (!status.driftAccountInitialized ||
      status.totalCollateralUsd <= 0 ||
      collateralInsufficient) &&
    busyAction === null;

  const marketTradable =
    !marketLoading &&
    marketInfo?.supported === true &&
    !marketInfo.marketPaused &&
    !marketInfo.oracleStale;

  const canExecuteOrder =
    !blocked &&
    marketTradable &&
    sizedOrder?.valid === true &&
    connected &&
    status !== null &&
    !statusLoading &&
    status.driftAccountInitialized &&
    !needsSolForFees &&
    !collateralInsufficient;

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
    } else if (marketInfo?.oracleStale) {
      reasons.push(
        `Drift devnet oracles are stale, so orders cannot fill on devnet. On mainnet this same flow places the order.${
          marketInfo.oracleReason ? ` (${marketInfo.oracleReason})` : ""
        }`
      );
    }
    if (sizedOrder && !sizedOrder.valid && sizedOrder.reason) {
      reasons.push(sizedOrder.reason);
    }
    if (connected && status) {
      if (needsSolForFees) {
        reasons.push(
          "Wallet has 0 devnet SOL for transaction fees. Request test SOL at faucet.solana.com."
        );
      }
      if (!status.driftAccountInitialized) {
        reasons.push(
          status.usdcBalance <= 0
            ? "Complete Step 1 (Mint Devnet USDC) and Step 2 (Init Drift + Deposit) before executing."
            : "Drift devnet user account is not initialized yet. Complete Step 2 (Init Drift + Deposit) first."
        );
      } else if (
        requiredInitialMarginUsd !== null &&
        status.freeCollateralUsd + 1e-6 < requiredInitialMarginUsd
      ) {
        reasons.push(
          `Required initial margin (${formatUsd(requiredInitialMarginUsd)}) exceeds your Drift devnet free collateral (${formatUsd(status.freeCollateralUsd)}). Deposit more devnet USDC or lower Account ($) / Risk (%) on the risk form.`
        );
      } else if (status.freeCollateralUsd <= 0) {
        reasons.push(
          "Drift devnet free collateral is $0.00. Deposit devnet USDC in Step 2 before executing."
        );
      }
    }
    return reasons;
  }, [
    blocked,
    blockedReasons,
    marketError,
    marketInfo,
    sizedOrder,
    connected,
    status,
    needsSolForFees,
    requiredInitialMarginUsd,
  ]);

  const handleTxResponseError = (statusCode: number, payload: unknown) => {
    if (statusCode === 422 && isSimulationErrorPayload(payload)) {
      setSimFailure(payload);
      setError(null);
      return;
    }
    const msg =
      payload &&
      typeof payload === "object" &&
      typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error
        : "Failed to construct Drift devnet transaction";
    setError(msg);
  };

  const runUnsignedFlow = async (
    action: "faucet_usdc" | "init_and_deposit" | "place_order"
  ) => {
    if (!publicKey) {
      setError(
        "Connect a Solana devnet wallet (Phantom, Solflare, or Backpack) first."
      );
      return;
    }

    setSimFailure(null);
    setError(null);

    if (action === "place_order") {
      if (!canExecuteOrder || !marketInfo || !marketInfo.supported) {
        return;
      }

      // Re-check live /api/risk right before building the transaction.
      setBusyAction("rechecking_risk");
      try {
        const latestRisk = await onRecheckRisk();
        if (!latestRisk) {
          setError("Pre-sign risk check failed. Transaction was not built.");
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

        // Re-verify fresh order's required initial margin fits actual Drift free collateral
        const freshNotional =
          entryPrice !== undefined &&
          Number.isFinite(entryPrice) &&
          entryPrice > 0
            ? freshSized.orderSize * marketInfo.unitScale * entryPrice
            : latestRisk.size_usd;
        const freshDriftMinMargin =
          marketInfo.initialMarginRatio !== null
            ? freshNotional * marketInfo.initialMarginRatio
            : 0;
        const freshRequiredMargin = Math.max(
          latestRisk.margin_usd,
          freshDriftMinMargin
        );
        if (status && status.freeCollateralUsd + 1e-6 < freshRequiredMargin) {
          setError(
            `Aborted before signing: required initial margin (${formatUsd(freshRequiredMargin)}) exceeds Drift devnet free collateral (${formatUsd(status.freeCollateralUsd)}).`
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
        const built: unknown = await res.json();
        if (!res.ok) {
          handleTxResponseError(res.status, built);
          return;
        }
        const okBuilt = built as DriftTxBuildResponse;
        if (!okBuilt.transactionBase64) {
          setError("Drift route returned no serialized transaction.");
          return;
        }

        const tx = decodeBase64Transaction(okBuilt.transactionBase64);
        const signature = await sendTransaction(tx, connection);
        await connection.confirmTransaction(
          {
            signature,
            blockhash: okBuilt.blockhash,
            lastValidBlockHeight: okBuilt.lastValidBlockHeight,
          },
          "confirmed"
        );

        setLastTx({ signature, description: okBuilt.description });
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
      const built: unknown = await res.json();
      if (!res.ok) {
        handleTxResponseError(res.status, built);
        return;
      }
      const okBuilt = built as DriftTxBuildResponse;
      if (!okBuilt.transactionBase64) {
        setError("Drift route returned no serialized transaction.");
        return;
      }

      const tx = decodeBase64Transaction(okBuilt.transactionBase64);
      const signature = await sendTransaction(tx, connection);
      await connection.confirmTransaction(
        {
          signature,
          blockhash: okBuilt.blockhash,
          lastValidBlockHeight: okBuilt.lastValidBlockHeight,
        },
        "confirmed"
      );

      setLastTx({ signature, description: okBuilt.description });
      await fetchStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Transaction cancelled or failed"
      );
    } finally {
      setBusyAction(null);
    }
  };

  const blockedTooltip = !canExecuteOrder
    ? disableReasons.join(" ") ||
      (!connected
        ? "Connect a Solana devnet wallet in the top right to sign."
        : "Execution unavailable.")
    : `Re-verify risk, simulate on devnet, and sign ${side.toUpperCase()} ${sizedOrder?.formattedSize} ${marketInfo?.marketSymbol}.`;

  const displayMarket =
    marketInfo?.marketSymbol ?? (cleanSymbol ? `${cleanSymbol}-PERP` : "—");
  const displayBaseUnit = marketInfo?.baseAssetSymbol ?? (cleanSymbol || "—");

  const isHardDisabledVisual =
    blocked ||
    marketUnsupported ||
    oracleStale ||
    sizeInvalid ||
    (connected && status !== null && (collateralInsufficient || needsSolForFees));

  // Stale devnet oracles: show only the honest notice (no failing steps, no errors).
  if (oracleStale && !showStaleDetails) {
    return (
      <section className="pt-card p-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
            Execute on Drift Devnet
          </h2>
          <span className="pt-pill border border-[var(--warn-border)] text-[var(--warn-text)]">
            [ Paused · devnet oracles stale ]
          </span>
        </div>
        <div className="mt-3 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-3 text-xs leading-relaxed text-[var(--warn-text)]">
          <strong>Devnet oracle notice:</strong> Drift devnet oracles for {displayMarket} are
          stale, so orders cannot fill on devnet. On mainnet this same flow places the order.
          Use the <strong>Pacifica testnet</strong> tab to execute a real test order now.
          {marketInfo?.oracleReason ? (
            <span className="mt-1 block font-mono text-[11px] text-[var(--text-secondary)]">
              {marketInfo.oracleReason}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setShowStaleDetails(true)}
          className="pt-btn-ghost mt-3 px-2.5 py-1.5 text-xs"
        >
          <ChevronDown className="h-3.5 w-3.5" />
          <span>Show Drift devnet steps anyway</span>
        </button>
      </section>
    );
  }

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
            </code>
            , simulated on devnet first, and signed strictly inside your wallet.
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

      {/* Devnet wallet & Drift collateral readiness */}
      <div className="mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium uppercase tracking-[0.12em] text-[var(--text-primary)]">
            <Wallet className="h-3.5 w-3.5 text-[var(--accent)]" />
            Devnet Wallet Readiness
          </span>
          {!connected ? (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              Wallet not connected
            </span>
          ) : statusLoading && !status ? (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              Reading devnet state…
            </span>
          ) : null}
        </div>

        {connected && status ? (
          <>
            <div className="mt-3 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] font-mono tabular-nums sm:grid-cols-5">
              <div className="bg-[var(--bg-surface)] p-2.5">
                <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Devnet SOL
                </div>
                <div
                  className={`mt-0.5 font-semibold ${
                    status.solBalance <= 0
                      ? "text-[var(--loss-text)]"
                      : "text-[var(--text-primary)]"
                  }`}
                >
                  {status.solBalance.toFixed(3)}
                </div>
              </div>
              <div className="bg-[var(--bg-surface)] p-2.5">
                <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Devnet USDC
                </div>
                <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                  {formatUsd(status.usdcBalance)}
                </div>
              </div>
              <div className="bg-[var(--bg-surface)] p-2.5">
                <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Drift User
                </div>
                <div
                  className={`mt-0.5 font-sans font-semibold ${
                    status.driftAccountInitialized
                      ? "text-[var(--profit-text)]"
                      : "text-[var(--warn-text)]"
                  }`}
                >
                  {status.driftAccountInitialized ? "Active" : "Not init"}
                </div>
              </div>
              <div className="bg-[var(--bg-surface)] p-2.5">
                <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Total Collat.
                </div>
                <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                  {formatUsd(status.totalCollateralUsd)}
                </div>
              </div>
              <div className="col-span-2 bg-[var(--bg-surface)] p-2.5 sm:col-span-1">
                <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Free Collat.
                </div>
                <div
                  className={`mt-0.5 font-semibold ${
                    requiredInitialMarginUsd !== null &&
                    status.freeCollateralUsd + 1e-6 < requiredInitialMarginUsd
                      ? "text-[var(--loss-text)]"
                      : status.freeCollateralUsd > 0
                        ? "text-[var(--profit-text)]"
                        : "text-[var(--text-muted)]"
                  }`}
                >
                  {formatUsd(status.freeCollateralUsd)}
                </div>
              </div>
            </div>

            {/* Open perp positions */}
            <div className="mt-2.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Open Perp Positions ({status.openPerpPositions.length})
                </span>
                {status.openPerpPositions.length === 0 && (
                  <span className="font-mono text-[var(--text-muted)]">
                    None
                  </span>
                )}
              </div>
              {status.openPerpPositions.length > 0 && (
                <ul className="mt-1.5 divide-y divide-[var(--border-subtle)] font-mono text-[11px] tabular-nums">
                  {status.openPerpPositions.map((pos) => (
                    <li
                      key={pos.marketIndex}
                      className="flex flex-wrap items-center justify-between gap-2 py-1"
                    >
                      <span className="flex items-center gap-2">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {pos.marketSymbol}
                        </span>
                        <span
                          className={`uppercase ${
                            pos.side === "long"
                              ? "text-[var(--profit-text)]"
                              : "text-[var(--loss-text)]"
                          }`}
                        >
                          {pos.side} {pos.baseSize.toFixed(4)}
                        </span>
                      </span>
                      <span className="text-[var(--text-secondary)]">
                        {pos.notionalUsd !== null
                          ? formatUsd(pos.notionalUsd)
                          : "—"}
                        {pos.unrealizedPnlUsd !== null && (
                          <span
                            className={`ml-2 ${
                              pos.unrealizedPnlUsd >= 0
                                ? "text-[var(--profit-text)]"
                                : "text-[var(--loss-text)]"
                            }`}
                          >
                            ({pos.unrealizedPnlUsd >= 0 ? "+" : ""}
                            {formatUsd(pos.unrealizedPnlUsd)})
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <p className="mt-2 text-[var(--text-secondary)]">
            Connect Phantom, Solflare, or Backpack (switched to Devnet) to read
            SOL, devnet USDC, Drift collateral, and open perp positions.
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

      {/* Step-by-step setup buttons: Step 1 Mint (only if no USDC) -> Step 2 Init+Deposit (only if no user or zero/insufficient collateral) */}
      <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => void runUnsignedFlow("faucet_usdc")}
          disabled={!canMintUsdc}
          title={
            !connected
              ? "Connect a devnet wallet first."
              : hasUsdc
                ? `Wallet already holds ${formatUsd(status?.usdcBalance ?? 0)} devnet USDC. Proceed to Step 2.`
                : "Mint 100 devnet USDC from Drift TokenFaucet."
          }
          className="pt-btn-ghost px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
        >
          {hasUsdc ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--profit-text)]" />
          ) : (
            <Droplets className="h-3.5 w-3.5 text-[var(--accent)]" />
          )}
          <span>
            {busyAction === "faucet_usdc"
              ? "Simulating & minting..."
              : hasUsdc
                ? `1. USDC Ready (${formatUsd(status?.usdcBalance ?? 0)})`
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
            disabled={!canInitOrDeposit}
            className="pt-input w-20 py-2 text-right font-mono text-xs tabular-nums disabled:opacity-45"
          />
          <button
            type="button"
            onClick={() => void runUnsignedFlow("init_and_deposit")}
            disabled={!canInitOrDeposit}
            title={
              !connected
                ? "Connect a devnet wallet first."
                : !hasUsdc
                  ? "Mint devnet USDC in Step 1 first."
                  : hasDriftCollateral && !collateralInsufficient
                    ? `Drift free collateral (${formatUsd(status?.freeCollateralUsd ?? 0)}) already covers this order.`
                    : "Initialize Drift devnet user account and deposit USDC collateral."
            }
            className="pt-btn-outline flex-1 px-3 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busyAction === "init_and_deposit"
              ? "Simulating & depositing..."
              : hasDriftCollateral && !collateralInsufficient
                ? `2. Funded (${formatUsd(status?.freeCollateralUsd ?? 0)})`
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
                Checking devnet market &amp; oracle…
              </span>
            ) : marketInfo?.supported && !marketInfo.oracleStale ? (
              <span className="rounded-[2px] border border-[var(--profit-border)] bg-[var(--profit-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--profit-text)]">
                Devnet #{marketInfo.marketIndex} · Active
              </span>
            ) : marketInfo?.oracleStale ? (
              <span className="rounded-[2px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--loss-text)]">
                Devnet #{marketInfo.marketIndex} · Oracle Stale
              </span>
            ) : (
              <span className="rounded-[2px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-[var(--loss-text)]">
                {marketInfo?.marketPaused
                  ? "Market Paused"
                  : marketInfo?.marketStatus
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
                Init. Margin Req.
              </div>
              <div
                className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                  collateralInsufficient && connected && status
                    ? "text-[var(--loss-text)]"
                    : "text-[var(--text-primary)]"
                }`}
              >
                {requiredInitialMarginUsd !== null
                  ? formatUsd(requiredInitialMarginUsd)
                  : "—"}
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                {orderNotionalUsd !== null
                  ? `Notional ${formatUsd(orderNotionalUsd)}`
                  : "—"}
              </div>
            </div>
          </div>

          {marketInfo?.oracleStale && (
            <div className="mt-3 border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--warn-text)]">
              <strong>Devnet oracle notice:</strong> Drift devnet oracles are
              stale, so orders cannot fill on devnet. On mainnet this same flow
              places the order.
              {marketInfo.oracleReason ? (
                <span className="mt-1 block font-mono text-[11px] text-[var(--text-secondary)]">
                  {marketInfo.oracleReason}
                </span>
              ) : null}
            </div>
          )}

          {marketInfo?.supported &&
            sizedOrder?.valid &&
            suggestedBaseSize !== null && (
              <p className="mt-2.5 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                Exact order: {side.toUpperCase()} {sizedOrder.formattedSize}{" "}
                {displayMarket} (risk size {suggestedBaseSize.toFixed(4)}{" "}
                {cleanSymbol}
                {marketInfo.unitScale > 1
                  ? ` = ${sizedOrder.scaledRawSize.toFixed(3)} ${displayBaseUnit}`
                  : ""}
                ; re-checked against /api/risk &amp; simulated on devnet before
                opening wallet).
              </p>
            )}
        </div>

        <div title={blockedTooltip} className="w-full">
          <button
            type="button"
            onClick={() => void runUnsignedFlow("place_order")}
            disabled={!canExecuteOrder || busyAction !== null}
            aria-disabled={!canExecuteOrder}
            className={
              isHardDisabledVisual
                ? "inline-flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-[4px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-4 py-3 text-sm font-semibold text-[var(--loss-text)]"
                : !connected || marketLoading || statusLoading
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
            ) : oracleStale ? (
              <>
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {displayMarket} devnet oracle stale — Execute disabled
                </span>
              </>
            ) : sizeInvalid ? (
              <>
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Order size below {displayMarket} minimum</span>
              </>
            ) : !connected ? (
              <>
                <Wallet className="h-4 w-4 shrink-0" />
                <span>
                  Connect devnet wallet to execute {side.toUpperCase()}{" "}
                  {sizedOrder?.formattedSize} {displayMarket}
                </span>
              </>
            ) : collateralInsufficient ? (
              <>
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>
                  {!status?.driftAccountInitialized
                    ? "Complete Step 2 (Init Drift + Deposit) to execute"
                    : `Insufficient Drift free collateral (${formatUsd(status?.freeCollateralUsd ?? 0)})`}
                </span>
              </>
            ) : needsSolForFees ? (
              <>
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Need devnet SOL for transaction fees</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4 shrink-0" />
                <span>
                  {busyAction === "rechecking_risk"
                    ? "Re-checking /api/risk guardrails..."
                    : busyAction === "place_order"
                      ? "Simulating & awaiting wallet signature..."
                      : `3. Execute ${side.toUpperCase()} ${sizedOrder?.formattedSize} ${displayMarket} on Drift devnet`}
                </span>
              </>
            )}
          </button>
        </div>

        {!canExecuteOrder && !marketLoading && disableReasons.length > 0 && (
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

      {/* Pre-sign Simulation Failure Diagnostics (HTTP 422 — wallet was NOT opened) */}
      {simFailure && (
        <div
          role="alert"
          className="mt-3 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--loss-text)]">
              <Terminal className="h-3.5 w-3.5 shrink-0" />
              [ Pre-Sign Simulation Failed — Wallet Not Opened ]
            </span>
            <span className="rounded-[2px] border border-[var(--loss-border)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--loss-text)]">
              {simFailure.errorName}
              {simFailure.errorCode !== null ? ` (${simFailure.errorCode})` : ""}
            </span>
          </div>
          <p className="mt-2 leading-relaxed text-[var(--text-body)]">
            {simFailure.errorMessage ?? simFailure.error}
          </p>
          {simFailure.logs.length > 0 && (
            <pre className="pt-scroll mt-2.5 max-h-48 overflow-x-auto overflow-y-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--text-secondary)]">
              {simFailure.logs.join("\n")}
            </pre>
          )}
        </div>
      )}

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
