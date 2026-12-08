"use client";

import { useCallback, useEffect, useState } from "react";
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
} from "lucide-react";
import type { TradeSide } from "@/lib/types";
import { parseDecimal, sanitizeDecimalInput } from "@/lib/format";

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
  suggestedBaseSize: number;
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
}: DriftExecutionPanelProps) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, connected } = useWallet();

  const [status, setStatus] = useState<DriftStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [depositUsdc, setDepositUsdc] = useState("50");
  const [orderBaseSize, setOrderBaseSize] = useState("0.1");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<{
    signature: string;
    description: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (suggestedBaseSize > 0 && Number.isFinite(suggestedBaseSize)) {
      // Keep default devnet test order small (0.1 SOL cap unless user overrides)
      const clamped = Math.min(Math.max(suggestedBaseSize, 0.05), 0.5);
      setOrderBaseSize(clamped.toFixed(2));
    }
  }, [suggestedBaseSize]);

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

  const runUnsignedFlow = async (
    action: "faucet_usdc" | "init_and_deposit" | "place_order"
  ) => {
    if (!publicKey) {
      setError("Connect a Solana devnet wallet (Phantom, Solflare, or Backpack) first.");
      return;
    }
    if (action === "place_order" && blocked) {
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
          symbol: symbol.toUpperCase(),
          side,
          baseSize: parseDecimal(orderBaseSize) || 0.1,
        }),
      });
      const built = (await res.json()) as DriftTxBuildResponse;
      if (!res.ok || !built.transactionBase64) {
        throw new Error(built.error ?? "Failed to construct Drift devnet transaction");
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

  const blockedTooltip = blocked
    ? `Execution blocked by risk guardrails: ${blockedReasons.join(" ")}`
    : !connected
      ? "Connect a Solana devnet wallet in the top right to sign."
      : "Sign and send small market order on Drift devnet.";

  const effectiveSymbol = ["SOL", "BTC", "ETH"].includes(symbol.toUpperCase())
    ? symbol.toUpperCase()
    : "SOL";

  return (
    <section className="pt-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Execute on Drift Devnet
            </h2>
            <span className="rounded-full border border-[var(--solana-border)] bg-[var(--solana-bg)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--solana-text)]">
              SOLANA DEVNET
            </span>
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Unsigned transactions are built via{" "}
            <code className="font-mono">@drift-labs/sdk</code> and signed
            strictly inside your wallet.
          </p>
        </div>

        {connected && (
          <button
            type="button"
            onClick={() => void fetchStatus()}
            disabled={statusLoading}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${statusLoading ? "animate-spin" : ""}`}
            />
            <span>Sync devnet</span>
          </button>
        )}
      </div>

      {/* Devnet wallet & faucet readiness */}
      <div className="mt-4 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <Wallet className="h-3.5 w-3.5 text-[var(--solana-text)]" />
            Devnet Wallet Readiness
          </span>
          {!connected && (
            <span className="text-[var(--warn-text)]">Wallet not connected</span>
          )}
        </div>

        {connected && status ? (
          <div className="mt-2 grid grid-cols-3 gap-2 font-mono tabular-nums">
            <div className="rounded bg-[var(--bg-surface)] p-2">
              <div className="font-sans text-[10px] text-[var(--text-muted)]">
                Devnet SOL
              </div>
              <div className="mt-0.5 font-bold text-[var(--text-primary)]">
                {status.solBalance.toFixed(3)}
              </div>
            </div>
            <div className="rounded bg-[var(--bg-surface)] p-2">
              <div className="font-sans text-[10px] text-[var(--text-muted)]">
                Devnet USDC
              </div>
              <div className="mt-0.5 font-bold text-[var(--text-primary)]">
                ${status.usdcBalance.toFixed(2)}
              </div>
            </div>
            <div className="rounded bg-[var(--bg-surface)] p-2">
              <div className="font-sans text-[10px] text-[var(--text-muted)]">
                Drift Account
              </div>
              <div
                className={`mt-0.5 font-sans font-bold ${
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
          <p className="mt-1.5 text-[var(--text-secondary)]">
            Connect Phantom, Solflare, or Backpack (switched to Devnet) to check
            SOL / devnet USDC balances and sign Drift transactions.
          </p>
        )}

        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-muted)]">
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
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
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
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[var(--solana-border)] bg-[var(--solana-bg)] px-3 py-2 text-xs font-semibold text-[var(--solana-text)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>
              {busyAction === "init_and_deposit"
                ? "Depositing..."
                : status?.driftAccountInitialized
                  ? "2. Deposit USDC"
                  : "2. Init Drift + Deposit"}
            </span>
          </button>
        </div>
      </div>

      {/* Main Execute button guarded by risk checks */}
      <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-[var(--text-secondary)]">
            Devnet market order ({effectiveSymbol}-PERP {side.toUpperCase()}):
          </span>
          <label className="inline-flex items-center gap-1.5">
            <span className="text-[var(--text-muted)]">Order size:</span>
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              value={orderBaseSize}
              onChange={(e) =>
                setOrderBaseSize(sanitizeDecimalInput(e.target.value))
              }
              className="pt-input w-20 py-1 text-right font-mono text-xs tabular-nums"
            />
            <span className="font-mono text-[var(--text-primary)]">
              {effectiveSymbol}
            </span>
          </label>
        </div>

        <div title={blockedTooltip} className="w-full">
          <button
            type="button"
            onClick={() => void runUnsignedFlow("place_order")}
            disabled={blocked || !connected || busyAction !== null}
            aria-disabled={blocked || !connected}
            className={`inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-3 text-sm font-bold ${
              blocked
                ? "cursor-not-allowed border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                : !connected
                  ? "cursor-not-allowed border border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]"
                  : "bg-[var(--profit)] text-white hover:brightness-110"
            }`}
          >
            {blocked ? (
              <>
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Execute on Drift devnet — BLOCKED</span>
              </>
            ) : !connected ? (
              <>
                <Wallet className="h-4 w-4 shrink-0" />
                <span>
                  Connect devnet wallet to execute {side.toUpperCase()}{" "}
                  {orderBaseSize} {effectiveSymbol}-PERP
                </span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4 shrink-0" />
                <span>
                  {busyAction === "place_order"
                    ? "Waiting for wallet signature..."
                    : `Execute ${side.toUpperCase()} ${orderBaseSize} ${effectiveSymbol}-PERP on Drift devnet`}
                </span>
              </>
            )}
          </button>
        </div>

        {blocked && (
          <p
            role="status"
            className="mt-2 rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--warn-text)]"
          >
            <strong>Why it&apos;s blocked:</strong>{" "}
            {blockedReasons.join(" · ") || "One or more risk guardrails failed."}
          </p>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-md border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {lastTx && (
        <div className="mt-3 rounded-md border border-[var(--profit-border)] bg-[var(--profit-bg)] p-3 text-xs">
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
