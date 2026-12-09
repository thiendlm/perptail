"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  CheckCircle2,
  XCircle,
  ExternalLink,
  RefreshCw,
  Search,
  AlertTriangle,
  FileJson,
} from "lucide-react";
import {
  canonicalizeJson,
  findStoredProof,
  listStoredProofs,
  sha256Hex,
  type StoredProofRecord,
} from "@/lib/proofOfCheck";

interface OnchainProofResponse {
  cluster: "devnet";
  found: boolean;
  confirmed: boolean;
  txError: unknown;
  signature: string;
  slot: number;
  blockTimeUtc: string | null;
  signers: string[];
  memoProgramId: string | null;
  memoText: string | null;
  memoJson: Record<string, unknown> | null;
  logs: string[];
  error?: string;
}

interface ProofVerifyViewProps {
  initialSignature?: string | null;
  /** Optional canonical payload JSON pre-loaded (e.g. from an Arena signal) for SHA-256 verification. */
  initialCanonicalPayload?: string | null;
  /** Increment to trigger an automatic fetch when parent signs a new proof. */
  autoVerifyKey?: number;
}

function extractCanonicalPayload(inputText: string): string | null {
  const trimmed = inputText.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof parsed.canonical_payload_json === "string"
    ) {
      return parsed.canonical_payload_json;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      parsed.payload !== undefined
    ) {
      return canonicalizeJson(parsed.payload);
    }
    return canonicalizeJson(parsed);
  } catch {
    return null;
  }
}

/**
 * Re-fetches a Solana devnet Memo transaction by signature, parses the on-chain
 * memo JSON, and recomputes SHA-256 against either the localStorage payload or
 * a user-pasted proof JSON bundle.
 */
export function ProofVerifyView({
  initialSignature,
  initialCanonicalPayload,
  autoVerifyKey = 0,
}: ProofVerifyViewProps) {
  const [sigInput, setSigInput] = useState(initialSignature ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onchain, setOnchain] = useState<OnchainProofResponse | null>(null);
  const [matchedLocal, setMatchedLocal] = useState<StoredProofRecord | null>(
    null
  );
  const [manualJson, setManualJson] = useState(initialCanonicalPayload ?? "");
  const [computedHash, setComputedHash] = useState<string | null>(null);
  const [hashSource, setHashSource] = useState<"localStorage" | "manual" | null>(
    null
  );
  const [recentProofs, setRecentProofs] = useState<StoredProofRecord[]>([]);

  useEffect(() => {
    setRecentProofs(listStoredProofs());
  }, [autoVerifyKey, onchain]);

  const recomputeHash = useCallback(
    async (
      canonicalJson: string | null,
      source: "localStorage" | "manual" | null
    ) => {
      if (!canonicalJson) {
        setComputedHash(null);
        setHashSource(null);
        return;
      }
      const digest = await sha256Hex(canonicalJson);
      setComputedHash(digest);
      setHashSource(source);
    },
    []
  );

  const runVerify = useCallback(
    async (rawSig: string) => {
      const clean = rawSig.trim();
      if (!clean) {
        setError("Paste a Solana devnet transaction signature to verify.");
        return;
      }
      setLoading(true);
      setError(null);
      setOnchain(null);
      setMatchedLocal(null);
      setComputedHash(null);
      setHashSource(null);
      try {
        const res = await fetch(
          `/api/proof?signature=${encodeURIComponent(clean)}`,
          { cache: "no-store" }
        );
        const json = (await res.json()) as OnchainProofResponse;
        if (!res.ok || !json.found) {
          throw new Error(
            json.error ?? "Transaction could not be verified on Solana devnet."
          );
        }
        setOnchain(json);

        const onchainHash =
          typeof json.memoJson?.sha256 === "string"
            ? json.memoJson.sha256
            : null;
        const stored = findStoredProof(clean, onchainHash);
        if (stored) {
          setMatchedLocal(stored);
          await recomputeHash(stored.canonicalPayloadJson, "localStorage");
        } else if (manualJson.trim()) {
          const extracted = extractCanonicalPayload(manualJson);
          await recomputeHash(extracted, extracted ? "manual" : null);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to fetch devnet tx."
        );
      } finally {
        setLoading(false);
      }
    },
    [manualJson, recomputeHash]
  );

  useEffect(() => {
    if (initialCanonicalPayload) {
      setManualJson(initialCanonicalPayload);
      const extracted = extractCanonicalPayload(initialCanonicalPayload);
      if (extracted) {
        void recomputeHash(extracted, "manual");
      }
    }
  }, [initialCanonicalPayload, recomputeHash]);

  useEffect(() => {
    if (initialSignature) {
      setSigInput(initialSignature);
      if (autoVerifyKey > 0) {
        void runVerify(initialSignature);
      }
    }
  }, [initialSignature, autoVerifyKey, runVerify]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runVerify(sigInput);
  };

  const handleManualJsonChange = async (text: string) => {
    setManualJson(text);
    const extracted = extractCanonicalPayload(text);
    if (extracted) {
      await recomputeHash(extracted, "manual");
    } else if (matchedLocal) {
      await recomputeHash(matchedLocal.canonicalPayloadJson, "localStorage");
    } else {
      setComputedHash(null);
      setHashSource(null);
    }
  };

  const onchainSha256 =
    typeof onchain?.memoJson?.sha256 === "string"
      ? onchain.memoJson.sha256
      : null;
  const hashMatches =
    Boolean(onchainSha256 && computedHash) &&
    onchainSha256!.toLowerCase() === computedHash!.toLowerCase();

  return (
    <div className="mt-4 border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
        <span className="pt-stamp">[ ON-CHAIN PROOF VERIFIER · DEVNET ]</span>
        <span className="font-mono text-[11px] text-[var(--text-muted)]">
          Re-fetches tx &amp; recomputes SHA-256
        </span>
      </div>

      <form
        onSubmit={handleSubmit}
        className="mt-3 flex flex-col gap-2 sm:flex-row"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={sigInput}
            onChange={(e) => setSigInput(e.target.value)}
            placeholder="Paste Solana devnet tx signature..."
            aria-label="Solana devnet transaction signature"
            className="pt-input w-full pl-8 font-mono text-xs"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="pt-btn-outline shrink-0 px-3.5 py-2 text-xs"
        >
          {loading ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <span>Verify on-chain</span>
          )}
        </button>
      </form>

      {recentProofs.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[var(--text-muted)]">
            Saved locally:
          </span>
          {recentProofs.slice(0, 4).map((item) => (
            <button
              key={item.signature}
              type="button"
              onClick={() => {
                setSigInput(item.signature);
                void runVerify(item.signature);
              }}
              className="rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              {item.label} ({item.signature.slice(0, 6)}…)
            </button>
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {onchain && (
        <div className="mt-3 space-y-3 border-t border-[var(--border-subtle)] pt-3">
          {/* Chain confirmation header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {onchain.confirmed ? (
                <span className="pt-pill border border-[var(--profit-border)] bg-[var(--profit-bg)] text-[var(--profit-text)]">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>Confirmed on Devnet</span>
                </span>
              ) : (
                <span className="pt-pill border border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]">
                  <XCircle className="h-3 w-3" />
                  <span>Tx Failed On-Chain</span>
                </span>
              )}
              {onchain.blockTimeUtc && (
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                  {onchain.blockTimeUtc}
                </span>
              )}
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                slot {onchain.slot.toLocaleString("en-US")}
              </span>
            </div>

            <a
              href={`https://explorer.solana.com/tx/${onchain.signature}?cluster=devnet`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[var(--accent)] hover:underline"
            >
              <span>Solana Explorer</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          {onchain.signers.length > 0 && (
            <div className="font-mono text-[11px] text-[var(--text-muted)]">
              Signer:{" "}
              <span className="break-all text-[var(--text-secondary)]">
                {onchain.signers[0]}
              </span>
            </div>
          )}

          {/* Decoded on-chain Memo */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
              <span>On-Chain Memo Data</span>
              {onchain.memoProgramId && (
                <span className="font-mono text-[10px] normal-case">
                  {onchain.memoProgramId.slice(0, 8)}…
                </span>
              )}
            </div>
            {onchain.memoText ? (
              <pre className="pt-scroll max-h-44 overflow-x-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
                {onchain.memoJson
                  ? JSON.stringify(onchain.memoJson, null, 2)
                  : onchain.memoText}
              </pre>
            ) : (
              <div className="border border-[var(--warn-border)] bg-[var(--warn-bg)] p-2.5 text-[var(--warn-text)]">
                No Memo instruction found in this transaction.
              </div>
            )}
          </div>

          {/* SHA-256 verification status */}
          {onchainSha256 && (
            <div className="space-y-2">
              {computedHash ? (
                hashMatches ? (
                  <div className="border border-[var(--profit-border)] bg-[var(--profit-bg)] p-3 text-[var(--profit-text)]">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        SHA-256 Verified ({hashSource === "localStorage" ? "matched localStorage payload" : "matched pasted JSON"})
                      </span>
                    </div>
                    <div className="mt-1 break-all font-mono text-[10px] text-[var(--text-body)]">
                      {computedHash}
                    </div>
                  </div>
                ) : (
                  <div className="border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-[var(--loss-text)]">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <XCircle className="h-4 w-4 shrink-0" />
                      <span>SHA-256 Mismatch — Payload does not match on-chain hash</span>
                    </div>
                    <div className="mt-1 break-all font-mono text-[10px]">
                      On-chain: {onchainSha256}
                      <br />
                      Computed: {computedHash}
                    </div>
                  </div>
                )
              ) : (
                <div className="border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[var(--text-secondary)]">
                  <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                    <FileJson className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>
                      On-chain SHA-256 found — paste exported JSON bundle to
                      verify full payload
                    </span>
                  </div>
                  <div className="mt-1 break-all font-mono text-[10px] text-[var(--text-muted)]">
                    Expected: {onchainSha256}
                  </div>
                </div>
              )}

              <label className="block">
                <span className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                  Optional: paste saved proof JSON bundle to recompute SHA-256
                </span>
                <textarea
                  rows={3}
                  value={manualJson}
                  onChange={(e) => void handleManualJsonChange(e.target.value)}
                  placeholder='Paste downloaded proof JSON (with "canonical_payload_json" or "payload")...'
                  className="pt-input mt-1 w-full font-mono text-[11px]"
                />
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
