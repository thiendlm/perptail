"use client";

import { useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileCheck2,
  ShieldAlert,
  Terminal,
  Wallet,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type {
  AuditFees,
  AuditResponse,
  NormalizedTokenSecurity,
  RiskRequest,
  RiskResponse,
} from "@/lib/types";
import type { DriftSimulationErrorResponse } from "@/lib/driftSizing";
import {
  MAX_MEMO_BYTES,
  MEMO_PROGRAM_ID,
  buildAuditProof,
  buildDownloadableProofBundle,
  buildRiskProof,
  saveStoredProof,
  type ProofMemo,
  type StoredProofRecord,
} from "@/lib/proofOfCheck";
import { ProofVerifyView } from "@/components/ProofVerifyView";

interface ProofBuildApiResponse {
  cluster: "devnet";
  simulationPassed?: boolean;
  memoProgramId?: string;
  memoBytes?: number;
  description: string;
  transactionBase64: string;
  blockhash: string;
  lastValidBlockHeight: number;
  error?: string;
}

type RiskProofProps = {
  mode: "risk";
  setup: RiskRequest | null;
  risk: RiskResponse | null;
  tokenSecurity?: NormalizedTokenSecurity | null;
  blocked: boolean;
  blockedReasons: string[];
  onRecheckRisk?: () => Promise<RiskResponse | null>;
};

type AuditProofProps = {
  mode: "audit";
  signalText: string;
  fees: AuditFees;
  audit: AuditResponse | null;
};

type ProofOfCheckPanelProps = RiskProofProps | AuditProofProps;

function decodeBase64Transaction(base64: string): Transaction {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return Transaction.from(bytes);
}

function isSimError(payload: unknown): payload is DriftSimulationErrorResponse {
  return (
    Boolean(payload) &&
    typeof payload === "object" &&
    (payload as { simulationFailed?: unknown }).simulationFailed === true
  );
}

/**
 * Primary Solana devnet action: timestamps a Risk Check verdict (Trade) or
 * Claimed-vs-Real Audit summary (Audit) on Solana devnet via the official Memo
 * program, with pre-sign simulation, localStorage payload backup, JSON export,
 * and on-chain SHA-256 verification.
 */
export function ProofOfCheckPanel(props: ProofOfCheckPanelProps) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, connected } = useWallet();

  const [preview, setPreview] = useState<{
    memoText: string;
    memoBytes: number;
    sha256: string;
    memo: ProofMemo;
  } | null>(null);
  const [recordBlockedOptIn, setRecordBlockedOptIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [simFailure, setSimFailure] =
    useState<DriftSimulationErrorResponse | null>(null);
  const [lastRecord, setLastRecord] = useState<StoredProofRecord | null>(null);
  const [copied, setCopied] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [autoVerifyKey, setAutoVerifyKey] = useState(0);

  const isRiskMode = props.mode === "risk";
  const isBlocked = isRiskMode ? props.blocked : false;

  // Reset opt-in checkbox when risk unblocks
  useEffect(() => {
    if (!isBlocked) setRecordBlockedOptIn(false);
  }, [isBlocked]);

  // Build live deterministic preview of the compact memo JSON + SHA-256 hash
  useEffect(() => {
    let active = true;
    void (async () => {
      if (props.mode === "risk") {
        if (!props.setup || !props.risk) {
          if (active) setPreview(null);
          return;
        }
        const built = await buildRiskProof({
          setup: props.setup,
          risk: props.risk,
          tokenSecurity: props.tokenSecurity,
          recordedAt: "PREVIEW",
        });
        if (active) {
          setPreview({
            memoText: built.memoText,
            memoBytes: built.memoBytes,
            sha256: built.sha256,
            memo: built.memo,
          });
        }
      } else {
        if (!props.audit || props.audit.trades.length === 0) {
          if (active) setPreview(null);
          return;
        }
        const built = await buildAuditProof({
          signalText: props.signalText,
          fees: props.fees,
          audit: props.audit,
          recordedAt: "PREVIEW",
        });
        if (active) {
          setPreview({
            memoText: built.memoText,
            memoBytes: built.memoBytes,
            sha256: built.sha256,
            memo: built.memo,
          });
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [props]);

  const hasData =
    props.mode === "risk"
      ? Boolean(props.setup && props.risk)
      : Boolean(props.audit && props.audit.trades.length > 0);

  const canSign =
    connected &&
    hasData &&
    !busy &&
    (!isBlocked || recordBlockedOptIn);

  const handleSignProof = async () => {
    if (!publicKey) {
      setError("Connect a Solana devnet wallet first.");
      return;
    }
    if (!canSign) return;

    setBusy(true);
    setError(null);
    setSimFailure(null);

    try {
      let canonicalPayloadJson: string;
      let sha256: string;
      let memo: ProofMemo;
      let memoText: string;
      let label: string;
      const recordedAt = new Date().toISOString();

      if (props.mode === "risk") {
        let freshRisk = props.risk;
        if (props.onRecheckRisk) {
          setBusyLabel("Re-checking /api/risk...");
          freshRisk = await props.onRecheckRisk();
        }
        if (!freshRisk || !props.setup) {
          setError("Could not refresh risk verdict before signing.");
          return;
        }
        if (freshRisk.blocked && !recordBlockedOptIn) {
          setError(
            "Risk verdict is blocked. Check 'Record blocked setup' to explicitly record a blocked proof."
          );
          return;
        }
        const built = await buildRiskProof({
          setup: props.setup,
          risk: freshRisk,
          tokenSecurity: props.tokenSecurity,
          recordedAt,
        });
        canonicalPayloadJson = built.canonicalPayloadJson;
        sha256 = built.sha256;
        memo = built.memo;
        memoText = built.memoText;
        label = `${built.memo.sym} ${built.memo.side.toUpperCase()} (${built.memo.verdict})`;
      } else {
        if (!props.audit) {
          setError("Run an audit first before signing a Proof-of-Check.");
          return;
        }
        const built = await buildAuditProof({
          signalText: props.signalText,
          fees: props.fees,
          audit: props.audit,
          recordedAt,
        });
        canonicalPayloadJson = built.canonicalPayloadJson;
        sha256 = built.sha256;
        memo = built.memo;
        memoText = built.memoText;
        label = `Audit ${built.memo.n} sigs (${built.memo.real_r >= 0 ? "+" : ""}${built.memo.real_r}R)`;
      }

      setBusyLabel("Pre-simulating on Solana devnet...");
      const res = await fetch("/api/proof", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletPubkey: publicKey.toBase58(),
          memo: memoText,
        }),
      });
      const builtTx: unknown = await res.json();
      if (!res.ok) {
        if (res.status === 422 && isSimError(builtTx)) {
          setSimFailure(builtTx);
          return;
        }
        const errMsg =
          builtTx &&
          typeof builtTx === "object" &&
          typeof (builtTx as { error?: unknown }).error === "string"
            ? (builtTx as { error: string }).error
            : "Failed to build Proof-of-Check transaction.";
        setError(errMsg);
        return;
      }

      const okTx = builtTx as ProofBuildApiResponse;
      setBusyLabel("Waiting for wallet signature...");
      const tx = decodeBase64Transaction(okTx.transactionBase64);
      const signature = await sendTransaction(tx, connection);

      setBusyLabel("Confirming on Solana devnet...");
      await connection.confirmTransaction(
        {
          signature,
          blockhash: okTx.blockhash,
          lastValidBlockHeight: okTx.lastValidBlockHeight,
        },
        "confirmed"
      );

      const record: StoredProofRecord = {
        signature,
        cluster: "devnet",
        kind: props.mode,
        label,
        wallet: publicKey.toBase58(),
        recordedAt,
        sha256,
        memoText,
        memo,
        canonicalPayloadJson,
      };
      saveStoredProof(record);
      setLastRecord(record);
      setShowVerify(true);
      setAutoVerifyKey((k) => k + 1);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Transaction cancelled or failed."
      );
    } finally {
      setBusy(false);
      setBusyLabel("");
    }
  };

  const handleCopyJson = async () => {
    if (!lastRecord) return;
    try {
      await navigator.clipboard.writeText(
        buildDownloadableProofBundle(lastRecord)
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Clipboard copy failed. Use Download JSON instead.");
    }
  };

  const handleDownloadJson = () => {
    if (!lastRecord) return;
    const content = buildDownloadableProofBundle(lastRecord);
    const blob = new Blob([content], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug =
      lastRecord.memo.kind === "risk"
        ? `risk-${lastRecord.memo.sym.toLowerCase()}`
        : "audit";
    a.href = url;
    a.download = `perptail-proof-${slug}-${lastRecord.signature.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      id="proof-of-check"
      className="pt-card border-[var(--accent-border)] p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="pt-stamp">
              [ PROOF-OF-CHECK · SOLANA MEMO PROGRAM ]
            </span>
            <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
              On-Chain Proof
            </span>
          </div>
          <h2 className="mt-1.5 font-serif text-xl font-normal text-[var(--text-primary)]">
            {isRiskMode
              ? "Timestamp Pre-Trade Risk Verdict on Solana"
              : "Timestamp Signal Audit on Solana"}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
            {isRiskMode
              ? "Sign a verifiable Memo transaction on Solana devnet recording your setup, guardrail verdict, and a SHA-256 digest of the full risk + security payload."
              : "Timestamp this Claimed-vs-Real audit summary and a SHA-256 hash of the input signals and trade replay permanently on Solana devnet."}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowVerify((v) => !v)}
          className="pt-btn-ghost shrink-0 px-3 py-1.5 text-xs"
        >
          <span>Verify tx</span>
          {showVerify ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Compact on-chain Memo payload preview */}
      <div className="mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-mono text-[var(--text-secondary)]">
            Program:{" "}
            <span className="text-[var(--text-primary)]">
              {MEMO_PROGRAM_ID.slice(0, 10)}…{MEMO_PROGRAM_ID.slice(-6)}
            </span>
          </span>
          {preview && (
            <span
              className={`font-mono tabular-nums ${
                preview.memoBytes <= MAX_MEMO_BYTES
                  ? "text-[var(--profit-text)]"
                  : "text-[var(--loss-text)]"
              }`}
            >
              {preview.memoBytes} / {MAX_MEMO_BYTES} bytes
            </span>
          )}
        </div>

        {preview ? (
          <pre className="pt-scroll mt-2 max-h-36 overflow-x-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
            {preview.memoText}
          </pre>
        ) : (
          <div className="mt-2 border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[11px] text-[var(--text-muted)]">
            {isRiskMode
              ? "Waiting for risk check response to prepare Memo payload..."
              : "Run a signal audit above to prepare the Audit Memo payload..."}
          </div>
        )}
      </div>

      {/* Blocked opt-in gate on Trade */}
      {isRiskMode && isBlocked && (
        <div className="mt-3 border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-xs">
          <div className="flex items-start gap-2 text-[var(--warn-text)]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">
                Risk guardrails blocked this setup
              </div>
              <p className="mt-0.5 text-[var(--text-body)]">
                Proof-of-Check stays disabled by default while blocked. If you
                want an on-chain audit trail proving the setup was rejected,
                opt in below to record{" "}
                <code className="font-mono text-[11px]">
                  verdict: &quot;blocked&quot;
                </code>
                .
              </p>
            </div>
          </div>
          <label className="mt-2.5 flex cursor-pointer items-center gap-2 font-medium text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={recordBlockedOptIn}
              onChange={(e) => setRecordBlockedOptIn(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-strong)]"
            />
            <span>Record blocked setup</span>
          </label>
        </div>
      )}

      {/* Primary Sign Proof-of-Check CTA */}
      <div className="mt-4">
        <button
          type="button"
          onClick={() => void handleSignProof()}
          disabled={!canSign}
          aria-disabled={!canSign}
          className={
            isBlocked && !recordBlockedOptIn
              ? "inline-flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-[4px] border border-[var(--loss-border)] bg-[var(--loss-bg)] px-4 py-3 text-sm font-semibold text-[var(--loss-text)]"
              : !connected
                ? "pt-btn-outline w-full cursor-not-allowed px-4 py-3 text-xs opacity-75"
                : isBlocked && recordBlockedOptIn
                  ? "inline-flex w-full items-center justify-center gap-2 rounded-[4px] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-sm font-semibold text-[var(--warn-text)] transition-colors hover:brightness-110 disabled:opacity-50"
                  : "pt-btn-primary w-full px-4 py-3.5 text-sm"
          }
        >
          {!connected ? (
            <>
              <Wallet className="h-4 w-4 shrink-0" />
              <span>
                Connect devnet wallet to sign Proof-of-Check
              </span>
            </>
          ) : isBlocked && !recordBlockedOptIn ? (
            <>
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                Proof-of-Check disabled — setup blocked (opt in above to record)
              </span>
            </>
          ) : busy ? (
            <>
              <FileCheck2 className="h-4 w-4 shrink-0 animate-pulse" />
              <span>{busyLabel || "Signing Proof-of-Check..."}</span>
            </>
          ) : isBlocked && recordBlockedOptIn ? (
            <>
              <FileCheck2 className="h-4 w-4 shrink-0" />
              <span>Record Blocked Proof-of-Check on Solana Devnet</span>
            </>
          ) : (
            <>
              <FileCheck2 className="h-4 w-4 shrink-0" />
              <span>
                {isRiskMode
                  ? "Sign Proof-of-Check on Solana Devnet"
                  : "Sign Audit Proof-of-Check on Solana Devnet"}
              </span>
            </>
          )}
        </button>
      </div>

      {/* Simulation failure diagnostics (HTTP 422 — wallet NOT opened) */}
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
            <pre className="pt-scroll mt-2 max-h-40 overflow-x-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--text-secondary)]">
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

      {/* Confirmed Proof-of-Check receipt with Explorer + Copy/Download + Verify */}
      {lastRecord && (
        <div className="mt-4 border border-[var(--profit-border)] bg-[var(--profit-bg)] p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--profit-text)]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Proof-of-Check Confirmed on Solana Devnet</span>
            </span>
            <a
              href={`https://explorer.solana.com/tx/${lastRecord.signature}?cluster=devnet`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
            >
              <span>Solana Explorer</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>

          <div className="mt-2 space-y-1 font-mono text-[11px]">
            <div className="break-all text-[var(--text-primary)]">
              Tx: {lastRecord.signature}
            </div>
            <div className="break-all text-[var(--text-secondary)]">
              SHA-256: {lastRecord.sha256}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyJson()}
              className="pt-btn-ghost px-2.5 py-1.5 text-[11px]"
            >
              <Copy className="h-3 w-3" />
              <span>{copied ? "Copied JSON" : "Copy proof JSON"}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadJson}
              className="pt-btn-ghost px-2.5 py-1.5 text-[11px]"
            >
              <Download className="h-3 w-3" />
              <span>Download JSON</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowVerify(true);
                setAutoVerifyKey((k) => k + 1);
              }}
              className="pt-btn-outline px-2.5 py-1.5 text-[11px]"
            >
              <span>Verify on-chain</span>
            </button>
          </div>
        </div>
      )}

      {/* Verify View */}
      {showVerify && (
        <ProofVerifyView
          initialSignature={lastRecord?.signature ?? null}
          autoVerifyKey={autoVerifyKey}
        />
      )}
    </section>
  );
}
