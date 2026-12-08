/**
 * Proof-of-Check helpers: canonical JSON serialization, SHA-256 hashing,
 * compact Solana Memo payload builders (<= 566 UTF-8 bytes), and localStorage
 * persistence for verifiable trade risk & signal audit records on Solana devnet.
 */
import type {
  AuditFees,
  AuditResponse,
  NormalizedTokenSecurity,
  RiskRequest,
  RiskResponse,
} from "@/lib/types";

export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const MAX_MEMO_BYTES = 566;
const PROOF_STORAGE_KEY = "perptail:proof-of-check:v1";
const MAX_STORED_PROOFS = 25;

export interface RiskProofMemo {
  app: "perptail";
  v: 1;
  kind: "risk";
  sym: string;
  side: "long" | "short";
  entry: number;
  sl: number;
  tp: number[];
  risk_pct: number;
  verdict: "pass" | "blocked";
  checks: string;
  sha256: string;
}

export interface AuditProofMemo {
  app: "perptail";
  v: 1;
  kind: "audit";
  n: number;
  filled: number;
  claimed_r: number;
  real_r: number;
  inf_x: number | null;
  r_gap: number;
  wr: number;
  sha256: string;
}

export type ProofMemo = RiskProofMemo | AuditProofMemo;

export interface StoredProofRecord {
  signature: string;
  cluster: "devnet";
  kind: "risk" | "audit";
  label: string;
  wallet: string;
  recordedAt: string;
  sha256: string;
  memoText: string;
  memo: ProofMemo;
  /** Exact canonical JSON string that was hashed to produce `sha256`. */
  canonicalPayloadJson: string;
}

/** Recursively sorts object keys for deterministic canonical JSON serialization. */
export function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const val = record[key];
    if (val !== undefined) {
      sorted[key] = canonicalizeValue(val);
    }
  }
  return sorted;
}

/** Produces a deterministic canonical JSON string with sorted keys and no extra whitespace. */
export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

/** Returns UTF-8 byte length of a string (Solana Memo limit is 566 bytes). */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Computes lowercase hex SHA-256 using Web Crypto (works in browser and Node 22). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function roundCompact(n: number, decimals = 6): number {
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(decimals));
}

/** Formats "hard X/Y soft A/B" excluding neutral `info: true` checks. */
export function formatChecksSummary(risk: RiskResponse): string {
  const activeChecks = (risk.checks ?? []).filter((c) => c.info !== true);
  const hard = activeChecks.filter((c) => c.hard !== false);
  const soft = activeChecks.filter((c) => c.hard === false);
  const hardPass = hard.filter((c) => c.ok).length;
  const softPass = soft.filter((c) => c.ok).length;
  return `hard ${hardPass}/${hard.length} soft ${softPass}/${soft.length}`;
}

/**
 * Builds the full canonical setup+risk payload, computes its SHA-256 hash,
 * and constructs a compact Memo JSON guaranteed <= 566 UTF-8 bytes.
 */
export async function buildRiskProof(params: {
  setup: RiskRequest;
  risk: RiskResponse;
  tokenSecurity?: NormalizedTokenSecurity | null;
  recordedAt?: string;
}): Promise<{
  canonicalPayloadJson: string;
  sha256: string;
  memo: RiskProofMemo;
  memoText: string;
  memoBytes: number;
}> {
  const recordedAt = params.recordedAt ?? new Date().toISOString();
  const fullPayload = {
    app: "perptail",
    v: 1,
    kind: "risk",
    recorded_at: recordedAt,
    setup: params.setup,
    risk: params.risk,
    token_security: params.tokenSecurity ?? null,
  };

  const canonicalPayloadJson = canonicalizeJson(fullPayload);
  const sha256 = await sha256Hex(canonicalPayloadJson);

  const sym = params.setup.symbol.trim().toUpperCase().slice(0, 16) || "SOL";
  const verdict: "pass" | "blocked" = params.risk.blocked ? "blocked" : "pass";
  const checks = formatChecksSummary(params.risk);

  let tpList = params.setup.targets.slice(0, 5).map((t) => roundCompact(t, 6));
  const buildMemoObj = (tp: number[]): RiskProofMemo => ({
    app: "perptail",
    v: 1,
    kind: "risk",
    sym,
    side: params.setup.side,
    entry: roundCompact(params.setup.entry, 6),
    sl: roundCompact(params.setup.stop, 6),
    tp,
    risk_pct: roundCompact(params.setup.risk_pct, 5),
    verdict,
    checks,
    sha256,
  });

  let memo = buildMemoObj(tpList);
  let memoText = JSON.stringify(memo);

  // Enforce Solana Memo size ceiling without altering the full payload hash
  while (utf8ByteLength(memoText) > MAX_MEMO_BYTES && tpList.length > 1) {
    tpList = tpList.slice(0, tpList.length - 1);
    memo = buildMemoObj(tpList);
    memoText = JSON.stringify(memo);
  }

  return {
    canonicalPayloadJson,
    sha256,
    memo,
    memoText,
    memoBytes: utf8ByteLength(memoText),
  };
}

/**
 * Builds the full canonical audit payload (input signals + fees + audit result),
 * computes its SHA-256 hash, and constructs a compact Memo JSON <= 566 UTF-8 bytes.
 */
export async function buildAuditProof(params: {
  signalText: string;
  fees: AuditFees;
  audit: AuditResponse;
  recordedAt?: string;
}): Promise<{
  canonicalPayloadJson: string;
  sha256: string;
  memo: AuditProofMemo;
  memoText: string;
  memoBytes: number;
}> {
  const recordedAt = params.recordedAt ?? new Date().toISOString();
  const fullPayload = {
    app: "perptail",
    v: 1,
    kind: "audit",
    recorded_at: recordedAt,
    input: {
      text: params.signalText,
      fees: params.fees,
    },
    summary: params.audit.summary,
    trades: params.audit.trades,
    assumptions: params.audit.assumptions ?? [],
    attributions: params.audit.attributions ?? null,
  };

  const canonicalPayloadJson = canonicalizeJson(fullPayload);
  const sha256 = await sha256Hex(canonicalPayloadJson);

  const s = params.audit.summary;
  const rGap =
    s.r_gap_total !== undefined
      ? s.r_gap_total
      : s.claimed_r_total - s.real_r_total;

  const memo: AuditProofMemo = {
    app: "perptail",
    v: 1,
    kind: "audit",
    n: s.n,
    filled: s.filled,
    claimed_r: roundCompact(s.claimed_r_total, 3),
    real_r: roundCompact(s.real_r_total, 3),
    inf_x:
      s.inflation_x !== null && Number.isFinite(s.inflation_x)
        ? roundCompact(s.inflation_x, 2)
        : null,
    r_gap: roundCompact(rGap, 3),
    wr: roundCompact(s.win_rate_net, 4),
    sha256,
  };

  const memoText = JSON.stringify(memo);
  return {
    canonicalPayloadJson,
    sha256,
    memo,
    memoText,
    memoBytes: utf8ByteLength(memoText),
  };
}

// --- localStorage helpers (safe in SSR / private browsing) --------------------

export function listStoredProofs(): StoredProofRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PROOF_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as StoredProofRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveStoredProof(record: StoredProofRecord): void {
  if (typeof window === "undefined") return;
  try {
    const existing = listStoredProofs().filter(
      (item) => item.signature !== record.signature
    );
    const next = [record, ...existing].slice(0, MAX_STORED_PROOFS);
    window.localStorage.setItem(PROOF_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function findStoredProof(
  signature?: string | null,
  sha256?: string | null
): StoredProofRecord | null {
  const list = listStoredProofs();
  if (signature) {
    const bySig = list.find((item) => item.signature === signature.trim());
    if (bySig) return bySig;
  }
  if (sha256) {
    const byHash = list.find(
      (item) => item.sha256.toLowerCase() === sha256.trim().toLowerCase()
    );
    if (byHash) return byHash;
  }
  return null;
}

/** Builds a portable JSON bundle suitable for copy/download and offline verification. */
export function buildDownloadableProofBundle(record: StoredProofRecord): string {
  return JSON.stringify(
    {
      signature: record.signature,
      cluster: record.cluster,
      memo_program_id: MEMO_PROGRAM_ID,
      sha256: record.sha256,
      memo: record.memo,
      canonical_payload_json: record.canonicalPayloadJson,
      payload: JSON.parse(record.canonicalPayloadJson) as unknown,
    },
    null,
    2
  );
}
