/**
 * Defensive normalizer for GET /api/token-security?symbol= and Solana token
 * checks embedded in POST /api/risk. Handles both the planned API schema and
 * minor field-name variations gracefully without fabricating missing numbers.
 */
import type {
  Attribution,
  NormalizedTokenSecurity,
  RiskCheckItem,
  TokenSecurityResponse,
} from "@/lib/types";
import {
  COINGECKO_API_ATTRIBUTION,
  GECKOTERMINAL_ATTRIBUTION,
  resolveAttributions,
} from "@/lib/attribution";

const TOKEN_SECURITY_CHECK_RE =
  /^token_|honeypot|mint[_-]?auth|freeze[_-]?auth|gt[_-]?score|holder|concentration|token[_-]?sec|solana[_-]?token|developer[_-]?holding|rug/i;

/** Returns true when a /api/risk check ID corresponds to an on-chain Solana token check. */
export function isTokenSecurityCheckId(id: string): boolean {
  return TOKEN_SECURITY_CHECK_RE.test(id);
}

function parseOptionalBool(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const clean = value.trim().toLowerCase();
    if (!clean || clean === "unknown" || clean === "n/a" || clean === "na") {
      return null;
    }
    if (
      clean === "false" ||
      clean === "no" ||
      clean === "none" ||
      clean === "revoked" ||
      clean === "disabled" ||
      clean === "renounced" ||
      clean === "null" ||
      clean === "0"
    ) {
      return false;
    }
    if (
      clean === "true" ||
      clean === "yes" ||
      clean === "enabled" ||
      clean === "active" ||
      clean === "present" ||
      clean === "1"
    ) {
      return true;
    }
    // Any other non-empty string (e.g., an on-chain authority pubkey) indicates active authority.
    return true;
  }
  return null;
}

function parseOptionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.replace(/%$/, "").trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Converts a holder concentration value to percentage points (0..100).
 * Accepts either PerpTail decimal form (0.185 -> 18.5) or percentage form (18.5 -> 18.5).
 */
function normalizePctPoints(value: unknown): number | null {
  const num = parseOptionalNumber(value);
  if (num === null || num < 0) return null;
  if (num <= 1) return num * 100;
  return num;
}

function normalizeCheckItem(raw: unknown, idx: number): RiskCheckItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id =
    typeof r.id === "string" && r.id.trim()
      ? r.id.trim()
      : typeof r.name === "string" && r.name.trim()
        ? r.name.trim()
        : `token_check_${idx}`;

  const ok =
    typeof r.ok === "boolean"
      ? r.ok
      : typeof r.passed === "boolean"
        ? r.passed
        : typeof r.status === "string"
          ? ["ok", "pass", "passed", "safe"].includes(r.status.toLowerCase())
          : true;

  let hard: boolean | undefined;
  if (typeof r.hard === "boolean") {
    hard = r.hard;
  } else if (typeof r.severity === "string") {
    const sev = r.severity.toLowerCase();
    if (sev === "hard" || sev === "error" || sev === "critical" || sev === "block") {
      hard = true;
    } else if (sev === "soft" || sev === "warn" || sev === "warning" || sev === "info") {
      hard = false;
    }
  }

  const info = typeof r.info === "boolean" ? r.info : undefined;

  const message =
    typeof r.message === "string" && r.message.trim()
      ? r.message.trim()
      : typeof r.detail === "string" && r.detail.trim()
        ? r.detail.trim()
        : `${id}: ${ok ? "passed" : "flagged"}`;

  return { id, ok, hard, info, message };
}

function extractNested(
  obj: Record<string, unknown>,
  path: string[]
): unknown {
  let cur: unknown = obj;
  for (const key of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/**
 * Normalizes a raw /api/token-security response (and/or Solana token checks
 * from /api/risk) into a single clean view model.
 */
export function normalizeTokenSecurity(
  symbol: string,
  raw?: TokenSecurityResponse | null,
  riskTokenChecks?: RiskCheckItem[]
): NormalizedTokenSecurity | null {
  const cleanSymbol = symbol.trim().toUpperCase();
  const extraChecks = (riskTokenChecks ?? []).filter((c) =>
    isTokenSecurityCheckId(c.id)
  );

  if (!raw && extraChecks.length === 0) {
    return null;
  }

  const rec = (raw ?? {}) as Record<string, unknown>;

  const mint =
    (typeof rec.mint === "string" && rec.mint) ||
    (typeof rec.address === "string" && rec.address) ||
    (typeof rec.token_address === "string" && rec.token_address) ||
    null;

  const network = typeof rec.network === "string" ? rec.network.toLowerCase() : null;
  const statusStr = typeof rec.status === "string" ? rec.status.toLowerCase() : null;

  const explicitApplicable =
    typeof rec.applicable === "boolean" ? rec.applicable : null;

  const explicitSolana =
    typeof rec.is_solana === "boolean"
      ? rec.is_solana
      : typeof rec.on_solana === "boolean"
        ? rec.on_solana
        : typeof rec.solana === "boolean"
          ? rec.solana
          : null;

  const isSolana =
    explicitApplicable !== null
      ? explicitApplicable
      : explicitSolana !== null
        ? explicitSolana
        : statusStr === "not_solana" || statusStr === "not_applicable"
          ? false
          : Boolean(
              mint ||
                rec.gt_score !== undefined ||
                (network === "solana" &&
                  extraChecks.some((c) => c.id !== "token_security"))
            );

  const available =
    typeof rec.available === "boolean"
      ? rec.available
      : statusStr === "unavailable" || statusStr === "error"
        ? false
        : isSolana;

  const tokenName =
    typeof rec.token_name === "string" && rec.token_name.trim()
      ? rec.token_name.trim()
      : null;

  const gtVerified =
    typeof rec.gt_verified === "boolean" ? rec.gt_verified : null;

  const gtScore = parseOptionalNumber(
    rec.gt_score ?? extractNested(rec, ["metrics", "gt_score"])
  );

  const isHoneypot = parseOptionalBool(
    rec.is_honeypot ??
      rec.honeypot ??
      extractNested(rec, ["flags", "honeypot"]) ??
      extractNested(rec, ["metrics", "honeypot"])
  );

  const mintAuthority = parseOptionalBool(
    rec.mint_authority ??
      rec.mint_authority_enabled ??
      rec.is_mintable ??
      rec.mintable ??
      extractNested(rec, ["authorities", "mint"]) ??
      extractNested(rec, ["metrics", "mint_authority"])
  );

  const freezeAuthority = parseOptionalBool(
    rec.freeze_authority ??
      rec.freeze_authority_enabled ??
      rec.is_freezable ??
      rec.freezable ??
      extractNested(rec, ["authorities", "freeze"]) ??
      extractNested(rec, ["metrics", "freeze_authority"])
  );

  const top10HoldersPct = normalizePctPoints(
    rec.top_10_holders_share ??
      rec.top10_holders_pct ??
      rec.top_10_holders_pct ??
      rec.top_10_holder_pct ??
      rec.holder_concentration_pct ??
      rec.holder_concentration ??
      rec.top10_pct ??
      extractNested(rec, ["holders_distribution", "top_10"]) ??
      extractNested(rec, ["holders", "top_10_pct"]) ??
      extractNested(rec, ["holders", "distribution_percentage", "top_10"])
  );

  const developerHoldingPct = normalizePctPoints(
    rec.developer_holding_share ?? rec.developer_holding_pct
  );

  const holdersCount = parseOptionalNumber(
    rec.holders_count ??
      rec.holder_count ??
      extractNested(rec, ["holders", "count"])
  );

  const rawChecks = Array.isArray(rec.checks)
    ? rec.checks
        .map((item, idx) => normalizeCheckItem(item, idx))
        .filter((item): item is RiskCheckItem => item !== null)
    : [];

  // Merge endpoint checks with any token security checks returned by /api/risk (deduped by id)
  const checksById = new Map<string, RiskCheckItem>();
  for (const c of rawChecks) {
    checksById.set(c.id, c);
  }
  for (const c of extraChecks) {
    if (!checksById.has(c.id)) {
      checksById.set(c.id, c);
    }
  }
  const checks = Array.from(checksById.values());

  // If API returned structured metrics without a checks array, derive readable check rows strictly from returned fields.
  if (checks.length === 0 && isSolana && available) {
    if (isHoneypot !== null) {
      checks.push({
        id: "token_honeypot",
        ok: !isHoneypot,
        hard: true,
        message: isHoneypot
          ? "Honeypot flag detected on Solana token."
          : "No honeypot flag detected.",
      });
    }
    if (mintAuthority !== null) {
      checks.push({
        id: "token_mint_authority",
        ok: !mintAuthority,
        hard: false,
        message: mintAuthority
          ? "Mint authority is active (supply can be increased)."
          : "Mint authority revoked.",
      });
    }
    if (freezeAuthority !== null) {
      checks.push({
        id: "token_freeze_authority",
        ok: !freezeAuthority,
        hard: false,
        message: freezeAuthority
          ? "Freeze authority is active (token accounts can be frozen)."
          : "Freeze authority revoked.",
      });
    }
    if (gtScore !== null) {
      checks.push({
        id: "token_gt_score",
        ok: gtScore >= 60,
        hard: false,
        message: `GeckoTerminal score ${gtScore.toFixed(0)}/100 (caution below 60).`,
      });
    }
    if (top10HoldersPct !== null) {
      checks.push({
        id: "token_holder_concentration",
        ok: top10HoldersPct <= 50,
        hard: false,
        message: `Top 10 holders own ${top10HoldersPct.toFixed(1)}% of supply (caution above 50%).`,
      });
    }
  }

  const hasHardFailure =
    rec.blocked === true ||
    isHoneypot === true ||
    checks.some((c) => !c.ok && c.hard !== false && !c.info);

  const hasSoftWarning = checks.some(
    (c) => !c.ok && c.hard === false && !c.info
  );

  let verdict: NormalizedTokenSecurity["verdict"];
  if (!isSolana) {
    verdict = "not_solana";
  } else if (!available) {
    verdict = "unavailable";
  } else if (hasHardFailure) {
    verdict = "danger";
  } else if (hasSoftWarning) {
    verdict = "warn";
  } else if (
    checks.length > 0 ||
    gtScore !== null ||
    isHoneypot !== null ||
    mintAuthority !== null ||
    freezeAuthority !== null
  ) {
    verdict = "pass";
  } else {
    verdict = "unavailable";
  }

  const rawAttributions = Array.isArray(rec.attributions)
    ? (rec.attributions as Attribution[])
    : undefined;
  const rawAttribution =
    rec.attribution && typeof rec.attribution === "object"
      ? (rec.attribution as Attribution)
      : undefined;

  const attributions = resolveAttributions({
    attributions: rawAttributions,
    attribution: rawAttribution,
    fallback: [COINGECKO_API_ATTRIBUTION, GECKOTERMINAL_ATTRIBUTION],
    preferFallbackOverLegacy: true,
  });

  const note =
    (typeof rec.note === "string" && rec.note.trim()) ||
    (typeof rec.reason === "string" && rec.reason.trim()) ||
    (typeof rec.message === "string" && rec.message.trim()) ||
    null;

  const verdictLines: string[] = Array.isArray(rec.verdict)
    ? rec.verdict.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : typeof rec.verdict === "string" && rec.verdict.trim()
      ? [rec.verdict.trim()]
      : [];

  return {
    symbol:
      typeof rec.symbol === "string" && rec.symbol.trim()
        ? rec.symbol.trim().toUpperCase()
        : cleanSymbol,
    isSolana,
    available,
    mint,
    tokenName,
    gtVerified,
    gtScore,
    isHoneypot,
    mintAuthority,
    freezeAuthority,
    top10HoldersPct,
    developerHoldingPct,
    holdersCount,
    checks,
    verdict,
    verdictLines,
    blocked: hasHardFailure,
    note,
    attributions,
  };
}
