"use client";

import { useEffect, useState } from "react";
import {
  X,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Copy,
  Check,
  ShieldCheck,
} from "lucide-react";
import type { ArenaSignalItem } from "@/lib/types";
import { buildSolanaDevnetTxUrl } from "@/lib/arena";
import { sha256Hex } from "@/lib/proofOfCheck";
import { ProofVerifyView } from "@/components/ProofVerifyView";

interface ArenaProofModalProps {
  signal: ArenaSignalItem | null;
  onClose: () => void;
}

/**
 * Opens an Arena signal's Solana Devnet proof: links directly to Solana Explorer
 * devnet, checks local canonical JSON -> SHA-256 parity, and embeds the existing
 * ProofVerifyView to re-fetch and verify the on-chain Memo transaction.
 */
export function ArenaProofModal({ signal, onClose }: ArenaProofModalProps) {
  const [localHash, setLocalHash] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!signal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [signal, onClose]);

  useEffect(() => {
    let active = true;
    if (!signal?.canonical_payload_json) {
      setLocalHash(null);
      return;
    }
    void sha256Hex(signal.canonical_payload_json).then((digest) => {
      if (active) setLocalHash(digest);
    });
    return () => {
      active = false;
    };
  }, [signal]);

  if (!signal) return null;

  const explorerUrl = signal.solana_tx_sig
    ? buildSolanaDevnetTxUrl(signal.solana_tx_sig)
    : null;
  const localMatches =
    Boolean(localHash && signal.proof_hash) &&
    localHash!.toLowerCase() === signal.proof_hash!.toLowerCase();

  const handleCopyPayload = async () => {
    if (!signal.canonical_payload_json) return;
    try {
      await navigator.clipboard.writeText(signal.canonical_payload_json);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="arena-proof-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        className="pt-card flex max-h-[90vh] w-full max-w-2xl flex-col border-[var(--border-strong)] bg-[var(--bg-surface)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="min-w-0">
            <span className="pt-stamp inline-flex items-center gap-1.5 text-[var(--accent)]">
              <ShieldCheck className="h-3.5 w-3.5" />
              [ SOLANA DEVNET PROOF-OF-CHECK ]
            </span>
            <h2
              id="arena-proof-title"
              className="mt-1.5 font-serif text-xl font-normal text-[var(--text-primary)]"
            >
              Verify Signal #{signal.id} ({signal.symbol}{" "}
              {signal.side.toUpperCase()})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close proof verification modal"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-[var(--border-strong)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="pt-scroll flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          {/* Explorer + Stored SHA-256 summary */}
          <div className="space-y-2 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Devnet Memo Transaction
              </span>
              {explorerUrl ? (
                <a
                  href={explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[var(--accent)] hover:underline"
                >
                  <span>Open on Solana Explorer (Devnet)</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : (
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  No devnet tx signature attached
                </span>
              )}
            </div>

            {signal.solana_tx_sig && (
              <div className="break-all font-mono text-[11px] text-[var(--text-primary)]">
                Tx: {signal.solana_tx_sig}
              </div>
            )}

            {signal.proof_hash && (
              <div className="break-all font-mono text-[11px] text-[var(--text-secondary)]">
                Stored SHA-256: {signal.proof_hash}
              </div>
            )}

            {localHash && signal.proof_hash && (
              <div
                className={`mt-2 flex items-center gap-2 border p-2.5 ${
                  localMatches
                    ? "border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]"
                    : "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                }`}
              >
                {localMatches ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      Local SHA-256 of canonical payload matches stored proof
                      hash.
                    </span>
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 shrink-0" />
                    <span>
                      Canonical payload hash ({localHash.slice(0, 12)}…) does
                      not match stored proof_hash.
                    </span>
                  </>
                )}
              </div>
            )}

            {signal.canonical_payload_json && (
              <div className="pt-1">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    Canonical Payload JSON
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyPayload()}
                    className="pt-btn-ghost px-2 py-1 text-[10px]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3 w-3 text-[var(--accent)]" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copy canonical JSON</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="pt-scroll max-h-28 overflow-x-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--text-body)]">
                  {signal.canonical_payload_json}
                </pre>
              </div>
            )}
          </div>

          {/* Existing on-chain ProofVerifyView */}
          <ProofVerifyView
            initialSignature={signal.solana_tx_sig}
            initialCanonicalPayload={signal.canonical_payload_json}
          />
        </div>
      </div>
    </div>
  );
}
