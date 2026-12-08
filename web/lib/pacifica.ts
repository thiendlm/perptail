/**
 * Pacifica TESTNET client: canonical signing messages, order sizing and a small REST client.
 *
 * Orders are signed in the browser by the user's own wallet (wallet-adapter `signMessage`).
 * No private key ever touches our server. The base URLs below are hard-coded to the Pacifica
 * testnet (Solana devnet); a unit test fails if a mainnet host ever appears in this file.
 *
 * Docs: https://docs.pacifica.fi/api-documentation/api/signing/implementation
 *
 * This file must stay self-contained (no "@/..." imports) so `node --test` can load it.
 */

export const PACIFICA_TESTNET_REST_URL = "https://test-api.pacifica.fi/api/v1";
export const PACIFICA_TESTNET_WS_URL = "wss://test-ws.pacifica.fi/ws";
export const PACIFICA_TESTNET_APP_URL = "https://test-app.pacifica.fi";
export const PACIFICA_TESTNET_FAUCET_URL = "https://test-app.pacifica.fi/faucet";
/** The testnet app's trade page holds the Deposit button. */
export const PACIFICA_TESTNET_DEPOSIT_URL = "https://test-app.pacifica.fi/trade/SOL";

/** Mock USDP mint the testnet faucet mints on Solana devnet (6 decimals). */
export const PACIFICA_TESTNET_USDP_MINT = "USDPqRbLidFGufty2s3oizmDEKdqx7ePTqzDMbf5ZKM";
/** Pacifica's minimum deposit, in USD. */
export const PACIFICA_MIN_DEPOSIT_USD = 10;
/** Devnet SOL needed to pay the deposit transaction fee (rough, generous). */
export const MIN_DEVNET_SOL_FOR_FEES = 0.01;

/** How long (ms) a signed message stays valid. Pacifica's default is 30 000. */
export const DEFAULT_EXPIRY_WINDOW_MS = 30_000;

export type PacificaSide = "bid" | "ask";
export type PacificaOperationType =
  | "create_order"
  | "create_market_order"
  | "cancel_order";

/** Something that signs raw bytes with Ed25519, e.g. wallet-adapter's `signMessage`. */
export type MessageSigner = (message: Uint8Array) => Promise<Uint8Array>;

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

// ---------------------------------------------------------------------------
// Canonical message + base58
// ---------------------------------------------------------------------------

/** Return a copy of `value` with every object's keys sorted alphabetically (recursively). */
export function sortJsonKeys(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === "object") {
    const sorted: { [key: string]: JsonValue } = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortJsonKeys(value[key] as JsonValue);
    }
    return sorted;
  }
  return value;
}

/**
 * Build the exact string Pacifica verifies: compact JSON of
 * `{data, expiry_window, timestamp, type}` with keys sorted at every level.
 */
export function buildCanonicalMessage(
  type: PacificaOperationType,
  data: { [key: string]: JsonValue },
  timestamp: number,
  expiryWindow: number = DEFAULT_EXPIRY_WINDOW_MS
): string {
  const message = { timestamp, expiry_window: expiryWindow, type, data };
  return JSON.stringify(sortJsonKeys(message));
}

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Encode bytes as base58 (Bitcoin/Solana alphabet). */
export function base58Encode(bytes: Uint8Array): string {
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros++;
  }
  // Repeated division of a big-endian number by 58.
  const digits: number[] = [];
  for (let i = leadingZeros; i < bytes.length; i++) {
    let carry = bytes[i] as number;
    for (let j = 0; j < digits.length; j++) {
      carry += (digits[j] as number) << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(leadingZeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i] as number];
  }
  return out;
}

/** The flat JSON body Pacifica expects: auth fields + the operation's data fields. */
export type SignedRequestBody = {
  account: string;
  signature: string;
  timestamp: number;
  expiry_window: number;
} & { [key: string]: JsonValue };

/** Sign an operation with the user's wallet and return the request body plus the signed text. */
export async function signRequest(params: {
  account: string;
  type: PacificaOperationType;
  data: { [key: string]: JsonValue };
  signer: MessageSigner;
  timestamp?: number;
  expiryWindow?: number;
}): Promise<{ body: SignedRequestBody; message: string }> {
  const timestamp = params.timestamp ?? Date.now();
  const expiryWindow = params.expiryWindow ?? DEFAULT_EXPIRY_WINDOW_MS;
  const message = buildCanonicalMessage(
    params.type,
    params.data,
    timestamp,
    expiryWindow
  );
  const signatureBytes = await params.signer(new TextEncoder().encode(message));
  const body: SignedRequestBody = {
    account: params.account,
    signature: base58Encode(signatureBytes),
    timestamp,
    expiry_window: expiryWindow,
    ...params.data,
  };
  return { body, message };
}

// ---------------------------------------------------------------------------
// Order data builders
// ---------------------------------------------------------------------------

export interface LimitOrderInput {
  symbol: string;
  side: PacificaSide;
  amount: string;
  price: string;
  reduceOnly: boolean;
  clientOrderId: string;
  tif?: "GTC" | "IOC" | "ALO";
}

export interface MarketOrderInput {
  symbol: string;
  side: PacificaSide;
  amount: string;
  slippagePercent: string;
  reduceOnly: boolean;
  clientOrderId: string;
}

export function limitOrderData(input: LimitOrderInput): {
  [key: string]: JsonValue;
} {
  return {
    symbol: input.symbol,
    price: input.price,
    amount: input.amount,
    side: input.side,
    tif: input.tif ?? "GTC",
    reduce_only: input.reduceOnly,
    client_order_id: input.clientOrderId,
  };
}

export function marketOrderData(input: MarketOrderInput): {
  [key: string]: JsonValue;
} {
  return {
    symbol: input.symbol,
    amount: input.amount,
    side: input.side,
    slippage_percent: input.slippagePercent,
    reduce_only: input.reduceOnly,
    client_order_id: input.clientOrderId,
  };
}

/** PerpTail long/short → Pacifica bid/ask. */
export function toPacificaSide(side: "long" | "short"): PacificaSide {
  return side === "long" ? "bid" : "ask";
}

// ---------------------------------------------------------------------------
// Sizing helpers (lot size, tick size, minimum order, margin cap)
// ---------------------------------------------------------------------------

/** Number of decimals in a step string such as "0.01" → 2, "1" → 0. */
export function stepDecimals(step: string): number {
  const dot = step.indexOf(".");
  return dot === -1 ? 0 : step.length - dot - 1;
}

/** Round `value` DOWN to a multiple of `step` and format it with the step's decimals. */
export function floorToStep(value: number, step: string): string {
  const stepNum = Number(step);
  if (!Number.isFinite(value) || value <= 0 || !(stepNum > 0)) {
    return (0).toFixed(stepDecimals(step));
  }
  const units = Math.floor(value / stepNum + 1e-9);
  return (units * stepNum).toFixed(stepDecimals(step));
}

/** Round `value` to the nearest multiple of `step` and format it with the step's decimals. */
export function roundToStep(value: number, step: string): string {
  const stepNum = Number(step);
  if (!Number.isFinite(value) || !(stepNum > 0)) {
    return (0).toFixed(stepDecimals(step));
  }
  return (Math.round(value / stepNum) * stepNum).toFixed(stepDecimals(step));
}

/**
 * Limit price a little through the mark so the order fills on a thin testnet book
 * while still capping the worst price. Buy: mark × (1 + offset); sell: mark × (1 − offset).
 */
export function limitPriceNearMark(
  side: PacificaSide,
  mark: number,
  tickSize: string,
  offsetPct: number
): string {
  const factor = side === "bid" ? 1 + offsetPct / 100 : 1 - offsetPct / 100;
  return roundToStep(mark * factor, tickSize);
}

export interface PacificaMarket {
  symbol: string;
  tick_size: string;
  lot_size: string;
  min_order_size: string;
  max_order_size: string;
  max_leverage: number;
  funding_rate: string;
  next_funding_rate: string;
  instrument_type?: string;
}

export interface PacificaOrderSize {
  /** Amount in base units, rounded down to the lot size; "0…" when no valid order. */
  amount: string;
  amountNumber: number;
  notionalUsd: number;
  /** True when the margin cap made the order smaller than the risk size. */
  cappedByMargin: boolean;
  /** Reasons the order cannot be sent (empty = OK). */
  problems: string[];
}

/**
 * Turn the risk engine's `size_base` into a valid Pacifica amount:
 * cap by available margin × leverage, round down to the lot size, enforce the USD minimum.
 */
export function computePacificaOrderSize(params: {
  sizeBase: number | null;
  markPrice: number | null;
  market: PacificaMarket | null;
  availableToSpendUsd: number | null;
  leverage: number | null;
}): PacificaOrderSize {
  const { sizeBase, markPrice, market, availableToSpendUsd, leverage } = params;
  const problems: string[] = [];
  const empty = (reason: string): PacificaOrderSize => ({
    amount: "0",
    amountNumber: 0,
    notionalUsd: 0,
    cappedByMargin: false,
    problems: [reason],
  });

  if (!market) return empty("Market not listed on Pacifica testnet.");
  if (markPrice === null || !(markPrice > 0)) return empty("No mark price yet.");
  if (sizeBase === null || !(sizeBase > 0)) {
    return empty("No risk size yet: run the risk check first.");
  }

  let target = sizeBase;
  let cappedByMargin = false;
  if (availableToSpendUsd !== null) {
    const lev = Math.min(
      leverage !== null && leverage > 0 ? leverage : 1,
      market.max_leverage
    );
    const maxBase = (availableToSpendUsd * lev) / markPrice;
    if (maxBase < target) {
      target = maxBase;
      cappedByMargin = true;
    }
  }

  const amount = floorToStep(target, market.lot_size);
  const amountNumber = Number(amount);
  const notionalUsd = amountNumber * markPrice;
  const minUsd = Number(market.min_order_size);

  if (amountNumber <= 0) {
    problems.push(`Size rounds to 0 with lot size ${market.lot_size}.`);
  } else if (Number.isFinite(minUsd) && notionalUsd < minUsd) {
    problems.push(
      `Order value $${notionalUsd.toFixed(2)} is below Pacifica's $${minUsd} minimum.`
    );
  }
  return { amount, amountNumber, notionalUsd, cappedByMargin, problems };
}

// ---------------------------------------------------------------------------
// Onboarding (wallet → mock USDP → first deposit)
// ---------------------------------------------------------------------------

export interface OnboardingStep {
  id: "devnet_sol" | "usdp_in_wallet" | "deposited";
  label: string;
  /** true = done, false = not yet, null = still checking. */
  done: boolean | null;
  detail: string;
}

/**
 * The three steps a new wallet needs before it can trade on Pacifica testnet.
 * A missing Pacifica account is an expected state here, not an error.
 */
export function onboardingSteps(params: {
  solBalance: number | null;
  usdpBalance: number | null;
  deposited: boolean | null;
  depositPending?: boolean;
}): OnboardingStep[] {
  const { solBalance, usdpBalance, deposited, depositPending = false } = params;
  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return [
    {
      id: "devnet_sol",
      label: "Devnet SOL for fees",
      done: solBalance === null ? null : solBalance >= MIN_DEVNET_SOL_FOR_FEES,
      detail:
        solBalance === null ? "Checking…" : `${fmt(solBalance)} SOL on devnet`,
    },
    {
      id: "usdp_in_wallet",
      label: "Mock USDP in wallet (faucet)",
      done:
        deposited === true
          ? true
          : usdpBalance === null
            ? null
            : usdpBalance >= PACIFICA_MIN_DEPOSIT_USD,
      detail:
        usdpBalance === null
          ? "Checking…"
          : `${fmt(usdpBalance)} USDP in wallet` +
            (deposited === true ? "" : ` (need ≥ ${PACIFICA_MIN_DEPOSIT_USD})`),
    },
    {
      id: "deposited",
      label: "Deposited on Pacifica testnet",
      done: deposited,
      detail:
        deposited === true
          ? "Pacifica testnet account active"
          : depositPending
            ? "Deposit seen, waiting for Pacifica to credit it…"
            : deposited === false
              ? `No deposit yet (minimum $${PACIFICA_MIN_DEPOSIT_USD})`
              : "Checking…",
    },
  ];
}

// ---------------------------------------------------------------------------
// REST client (testnet only)
// ---------------------------------------------------------------------------

export interface PacificaPrice {
  symbol: string;
  mark: string;
  mid: string;
  oracle: string;
  funding: string;
  next_funding: string;
  open_interest: string;
  volume_24h: string;
  timestamp: number;
}

export interface PacificaAccountInfo {
  balance: string;
  account_equity: string;
  available_to_spend: string;
  available_to_withdraw: string;
  pending_balance: string;
  total_margin_used: string;
  positions_count: number;
  orders_count: number;
  updated_at: number;
}

export interface PacificaPosition {
  symbol: string;
  side: PacificaSide;
  amount: string;
  entry_price: string;
  funding: string;
  isolated: boolean;
  liquidation_price: string | null;
  created_at: number;
  updated_at: number;
}

export interface PacificaOpenOrder {
  order_id: number;
  client_order_id: string | null;
  symbol: string;
  side: PacificaSide;
  price: string;
  initial_amount: string;
  filled_amount: string;
  cancelled_amount: string;
  order_type: string;
  reduce_only: boolean;
  created_at: number;
}

export interface PacificaBalanceEvent {
  amount: string;
  balance: string;
  pending_balance: string;
  event_type: string;
  created_at: number;
}

export interface PacificaOrderEvent {
  order_id: number;
  symbol: string;
  side: PacificaSide;
  price: string;
  initial_amount: string;
  filled_amount: string;
  cancelled_amount: string;
  event_type: string;
  order_status: string;
  created_at: number;
}

/** Error returned by the Pacifica API, with its HTTP status and message. */
export class PacificaApiError extends Error {
  readonly status: number;
  readonly errorId: string | null;

  constructor(status: number, message: string, errorId: string | null) {
    super(message);
    this.name = "PacificaApiError";
    this.status = status;
    this.errorId = errorId;
  }

  /** True for the 403/404 a wallet gets before its first testnet deposit. */
  get isNotRegistered(): boolean {
    return (
      this.status === 404 ||
      (this.status === 403 && /first deposit|registered/i.test(this.message))
    );
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface Envelope<T> {
  success?: boolean;
  data?: T;
  error?: string | null;
  error_id?: string | null;
}

/** Small typed client for the Pacifica testnet REST API. */
export class PacificaTestnetClient {
  private readonly fetchImpl: FetchLike;

  constructor(fetchImpl?: FetchLike) {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(`${PACIFICA_TESTNET_REST_URL}${path}`, {
      cache: "no-store",
      ...init,
    });
    let json: Envelope<T> | null = null;
    try {
      json = (await res.json()) as Envelope<T>;
    } catch {
      json = null;
    }
    if (!res.ok || json?.success === false) {
      throw new PacificaApiError(
        res.status,
        json?.error ?? `Pacifica testnet HTTP ${res.status}`,
        json?.error_id ?? null
      );
    }
    // Some endpoints wrap results in {success, data}; others (old docs) return the object.
    return (json && "data" in json ? json.data : json) as T;
  }

  private post<T>(path: string, body: SignedRequestBody): Promise<T> {
    return this.request<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  getMarkets(): Promise<PacificaMarket[]> {
    return this.request<PacificaMarket[]>("/info");
  }

  getPrices(): Promise<PacificaPrice[]> {
    return this.request<PacificaPrice[]>("/info/prices");
  }

  getAccount(account: string): Promise<PacificaAccountInfo> {
    return this.request<PacificaAccountInfo>(
      `/account?account=${encodeURIComponent(account)}`
    );
  }

  /**
   * Balance events (deposits, trades, funding). Unlike GET /account, it answers 200 with []
   * for a wallet that never deposited, so polling it does not produce 404s.
   */
  getBalanceHistory(account: string, limit = 1): Promise<PacificaBalanceEvent[]> {
    return this.request<PacificaBalanceEvent[]>(
      `/account/balance/history?account=${encodeURIComponent(account)}&limit=${limit}`
    );
  }

  /**
   * Account info, or null when the wallet has no Pacifica testnet account yet (expected
   * before the first deposit). Checks balance history first to avoid a 404 request.
   */
  async getAccountIfRegistered(
    account: string
  ): Promise<{ info: PacificaAccountInfo | null; depositPending: boolean }> {
    const history = await this.getBalanceHistory(account);
    if (history.length === 0) return { info: null, depositPending: false };
    try {
      return { info: await this.getAccount(account), depositPending: false };
    } catch (err) {
      if (err instanceof PacificaApiError && err.isNotRegistered) {
        return { info: null, depositPending: true };
      }
      throw err;
    }
  }

  getPositions(account: string): Promise<PacificaPosition[]> {
    return this.request<PacificaPosition[]>(
      `/positions?account=${encodeURIComponent(account)}`
    );
  }

  getOpenOrders(account: string): Promise<PacificaOpenOrder[]> {
    return this.request<PacificaOpenOrder[]>(
      `/orders?account=${encodeURIComponent(account)}`
    );
  }

  getOrderHistory(orderId: number): Promise<PacificaOrderEvent[]> {
    return this.request<PacificaOrderEvent[]>(
      `/orders/history_by_id?order_id=${orderId}`
    );
  }

  createLimitOrder(body: SignedRequestBody): Promise<{ order_id: number }> {
    return this.post("/orders/create", body);
  }

  createMarketOrder(body: SignedRequestBody): Promise<{ order_id: number }> {
    return this.post("/orders/create_market", body);
  }

  cancelOrder(body: SignedRequestBody): Promise<unknown> {
    return this.post("/orders/cancel", body);
  }
}
