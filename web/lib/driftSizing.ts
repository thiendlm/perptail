/**
 * Pure sizing and formatting helpers for Drift devnet perpetual market orders.
 * Shared by both the browser UI (pre-sign order summary) and the server-side
 * Drift transaction builder (web/app/api/drift/route.ts).
 */

export interface DriftMarketInfo {
  cluster: "devnet";
  requestedSymbol: string;
  supported: boolean;
  marketIndex: number | null;
  marketSymbol: string | null;
  baseAssetSymbol: string | null;
  unitScale: number;
  marketStatus: string | null;
  marketPaused: boolean;
  orderStepSize: number | null;
  minOrderSize: number | null;
  initialMarginRatio: number | null;
  oraclePriceUsd: number | null;
  oracleSlot: number | null;
  oracleDelaySlots: number | null;
  oracleMaxStaleSlots: number | null;
  oracleStale: boolean;
  oracleReason: string | null;
  reason: string | null;
  availableActiveMarkets?: string[];
}

export interface DriftOpenPerpPosition {
  marketIndex: number;
  marketSymbol: string;
  side: "long" | "short";
  baseSize: number;
  notionalUsd: number | null;
  unrealizedPnlUsd: number | null;
}

export interface DriftStatusResponse {
  cluster: "devnet";
  wallet: string;
  solBalance: number;
  usdcBalance: number;
  usdcAta: string;
  driftUserPda: string;
  driftAccountInitialized: boolean;
  totalCollateralUsd: number;
  freeCollateralUsd: number;
  openPerpPositions: DriftOpenPerpPosition[];
}

export interface DriftSimulationErrorResponse {
  error: string;
  simulationFailed: true;
  errorName: string;
  errorCode: number | null;
  errorMessage: string | null;
  logs: string[];
}

export interface SizedDriftOrder {
  valid: boolean;
  /** Order size in the Drift market's base asset units (rounded to orderStepSize). */
  orderSize: number;
  /** Exact decimal string aligned to the market's step precision. */
  formattedSize: string;
  /** Unrounded size in the Drift market's base asset units (rawSizeBase / unitScale). */
  scaledRawSize: number;
  /** Effective minimum executable size (multiple of orderStepSize >= minOrderSize). */
  effectiveMinOrderSize: number;
  reason: string | null;
}

/** Counts decimal places required to represent a positive step size cleanly. */
export function getStepDecimals(stepSize: number): number {
  if (!Number.isFinite(stepSize) || stepSize <= 0) return 4;
  if (stepSize >= 1 && Number.isInteger(stepSize)) return 0;
  const normalized = stepSize.toFixed(9).replace(/0+$/, "");
  const dotIdx = normalized.indexOf(".");
  if (dotIdx === -1) return 0;
  return normalized.length - dotIdx - 1;
}

/** Formats a base quantity with precision matching the market's step size. */
export function formatDriftSize(value: number, stepSize: number): string {
  if (!Number.isFinite(value)) return "0";
  const decimals = getStepDecimals(stepSize);
  return value.toFixed(decimals);
}

/**
 * Computes a Drift-compliant order size from the risk API's `size_base`.
 * Floors to the market's `orderStepSize` (matching Drift SDK's
 * `standardizeBaseAssetAmount` so executed risk never exceeds planned 1R)
 * and verifies the result meets `minOrderSize`.
 */
export function computeDriftOrderSize(params: {
  rawSizeBase: number | null | undefined;
  marketSymbol: string;
  baseAssetSymbol: string;
  unitScale: number;
  orderStepSize: number;
  minOrderSize: number;
}): SizedDriftOrder {
  const {
    rawSizeBase,
    marketSymbol,
    baseAssetSymbol,
    unitScale,
    orderStepSize,
    minOrderSize,
  } = params;

  const safeScale = unitScale > 0 && Number.isFinite(unitScale) ? unitScale : 1;
  const safeStep =
    orderStepSize > 0 && Number.isFinite(orderStepSize) ? orderStepSize : 0.01;
  const safeMin =
    minOrderSize > 0 && Number.isFinite(minOrderSize) ? minOrderSize : safeStep;

  // Effective minimum must be both >= minOrderSize and a whole multiple of orderStepSize.
  const minSteps = Math.max(1, Math.ceil((safeMin - 1e-12) / safeStep));
  const decimals = getStepDecimals(safeStep);
  const effectiveMinOrderSize = Number((minSteps * safeStep).toFixed(decimals));

  if (
    rawSizeBase === null ||
    rawSizeBase === undefined ||
    !Number.isFinite(rawSizeBase) ||
    rawSizeBase <= 0
  ) {
    return {
      valid: false,
      orderSize: 0,
      formattedSize: formatDriftSize(0, safeStep),
      scaledRawSize: 0,
      effectiveMinOrderSize,
      reason: "Waiting for a valid positive position size from the risk check.",
    };
  }

  const scaledRawSize = rawSizeBase / safeScale;
  const steps = Math.floor((scaledRawSize + 1e-12) / safeStep);
  const roundedSize = Number((steps * safeStep).toFixed(decimals));
  const formattedSize = formatDriftSize(roundedSize, safeStep);

  if (roundedSize <= 0 || roundedSize + 1e-12 < effectiveMinOrderSize) {
    const rawDisplay =
      scaledRawSize < 0.001
        ? scaledRawSize.toPrecision(3)
        : scaledRawSize.toFixed(Math.min(decimals + 2, 6));
    const minDisplay = formatDriftSize(effectiveMinOrderSize, safeStep);
    return {
      valid: false,
      orderSize: roundedSize,
      formattedSize,
      scaledRawSize,
      effectiveMinOrderSize,
      reason: `Risk-sized order (${rawDisplay} ${baseAssetSymbol}) is below ${marketSymbol} minimum order size (${minDisplay} ${baseAssetSymbol}). Increase account size or tighten stop distance.`,
    };
  }

  return {
    valid: true,
    orderSize: roundedSize,
    formattedSize,
    scaledRawSize,
    effectiveMinOrderSize,
    reason: null,
  };
}
