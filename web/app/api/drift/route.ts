import dns from "node:dns";
import https from "node:https";
import { NextResponse } from "next/server";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  type TransactionError,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  BN,
  BulkAccountLoader,
  DRIFT_PROGRAM_ID,
  DriftClient,
  PerpMarkets,
  PositionDirection,
  QUOTE_PRECISION,
  SpotMarkets,
  TokenFaucet,
  getMarketOrderParams,
  getOracleClient,
  getPerpMarketPublicKeySync,
  getUserAccountPublicKeySync,
  standardizeBaseAssetAmount,
  type IWallet,
  type PerpMarketAccount,
  type PerpMarketConfig,
  type StateAccount,
  type UserAccount,
} from "@drift-labs/sdk";
import {
  formatDriftSize,
  type DriftMarketInfo,
  type DriftOpenPerpPosition,
  type DriftStatusResponse,
} from "@/lib/driftSizing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Avoid Node 22 undici IPv6 connect timeouts to api.devnet.solana.com on macOS.
dns.setDefaultResultOrder("ipv4first");

/** IPv4-forced fetch wrapper for @solana/web3.js inside Next.js Node runtime. */
const ipv4Fetch: typeof fetch = async (input, init) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const parsed = new URL(url);
  const method = init?.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init?.headers) {
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
  }
  const bodyStr =
    typeof init?.body === "string"
      ? init.body
      : init?.body instanceof Uint8Array
        ? Buffer.from(init.body).toString("utf8")
        : undefined;

  return new Promise<Response>((resolve, reject) => {
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
        family: 4,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") resHeaders.set(k, v);
            else if (Array.isArray(v)) resHeaders.set(k, v.join(", "));
          }
          resolve(
            new Response(buf, {
              status: res.statusCode ?? 200,
              statusText: res.statusMessage ?? "",
              headers: resHeaders,
            })
          );
        });
      }
    );
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
};

/** Hard-coded Solana devnet constants — never mainnet, never real funds. */
const DEVNET_RPC = "https://api.devnet.solana.com";
const DEVNET_USDC_MINT = new PublicKey(
  "8zGuJQqwhZafTah7Uc7Z4tXRnguqkn5KLFAP8oV6PHe2"
);
const DEVNET_TOKEN_FAUCET_PROGRAM = new PublicKey(
  "V4v1mQiAdLz4qwckEb45WqHYceYizoib39cDBHSWfaB"
);
const DRIFT_PROGRAM_KEY = new PublicKey(DRIFT_PROGRAM_ID);
const READONLY_STUB_KEY = new PublicKey("11111111111111111111111111111111");
const BASE_DECIMALS = 9;
const QUOTE_DECIMALS = 6;
const PRICE_DECIMALS = 6;
const MARKET_CACHE_TTL_MS = 60 * 1000;
const STATE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SIM_LOG_LINES = 15;

type DriftAction = "status" | "faucet_usdc" | "init_and_deposit" | "place_order";

interface DriftApiBody {
  action: DriftAction;
  walletPubkey: string;
  amountUsdc?: number;
  symbol?: string;
  side?: "long" | "short";
  baseSize?: number;
}

/** Bridges @solana/web3.js 1.99 Connection with @drift-labs/sdk's bundled 1.98 type. */
type SdkConnection = ConstructorParameters<typeof TokenFaucet>[0];

function asSdkConnection(conn: Connection): SdkConnection {
  return conn as unknown as SdkConnection;
}

/** Read-only wallet stub; signing always happens in the user's browser wallet. */
function makeReadOnlyWallet(publicKey: PublicKey): IWallet {
  return {
    publicKey,
    signTransaction: async (tx) => tx,
    signAllTransactions: async (txs) => txs,
  };
}

function createDevnetConnection(): Connection {
  return new Connection(DEVNET_RPC, {
    commitment: "confirmed",
    fetch: ipv4Fetch,
  });
}

function createDevnetDriftClient(
  connection: Connection,
  userPublicKey: PublicKey,
  perpMarketIndexes: number[],
  subAccountIds: number[],
  spotMarketIndexes: number[] = [0]
): DriftClient {
  const uniquePerps = Array.from(new Set(perpMarketIndexes));
  const uniqueSpots = Array.from(new Set(spotMarketIndexes));

  const oracleInfos: Array<{
    publicKey: PublicKey;
    source: PerpMarketConfig["oracleSource"];
  }> = [];
  const seenOracles = new Set<string>();

  for (const idx of uniquePerps) {
    const cfg = PerpMarkets.devnet.find((m) => m.marketIndex === idx);
    if (!cfg) {
      throw new Error(
        `Drift devnet perp market index ${idx} not found in SDK config.`
      );
    }
    const key = cfg.oracle.toBase58();
    if (!seenOracles.has(key)) {
      seenOracles.add(key);
      oracleInfos.push({ publicKey: cfg.oracle, source: cfg.oracleSource });
    }
  }

  for (const idx of uniqueSpots) {
    const cfg = SpotMarkets.devnet.find((m) => m.marketIndex === idx);
    if (!cfg) continue;
    const key = cfg.oracle.toBase58();
    if (!seenOracles.has(key)) {
      seenOracles.add(key);
      oracleInfos.push({ publicKey: cfg.oracle, source: cfg.oracleSource });
    }
  }

  const sdkConn = asSdkConnection(connection);
  return new DriftClient({
    connection: sdkConn,
    wallet: makeReadOnlyWallet(userPublicKey),
    env: "devnet",
    subAccountIds,
    activeSubAccountId: 0,
    accountSubscription: {
      type: "polling",
      accountLoader: new BulkAccountLoader(sdkConn, "confirmed", 1000),
    },
    perpMarketIndexes: uniquePerps,
    spotMarketIndexes: uniqueSpots,
    oracleInfos,
  });
}

/** Converts a BN with `decimals` precision into a JS number without overflow. */
function bnToNumber(value: BN, decimals: number): number {
  const neg = value.isNeg();
  const abs = value.abs();
  const raw = abs.toString(10);
  if (raw === "0") return 0;
  const padded = raw.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const frac = padded.slice(-decimals).replace(/0+$/, "");
  const num = Number(frac ? `${whole}.${frac}` : whole);
  return neg ? -num : num;
}

/**
 * Converts a positive JS number into a BASE_PRECISION (1e9) BN safely using
 * string scaling, avoiding bn.js `muln` 26-bit overflow on large quantities.
 */
function numberToBaseBn(amount: number): BN {
  if (!Number.isFinite(amount) || amount <= 0) {
    return new BN(0);
  }
  const fixed = amount.toFixed(BASE_DECIMALS);
  const [wholePart, fracPart = ""] = fixed.split(".");
  const digits = `${wholePart}${fracPart.padEnd(BASE_DECIMALS, "0")}`.replace(
    /^0+(?=\d)/,
    ""
  );
  return new BN(digits || "0", 10);
}

function getMarketStatusKey(acct: PerpMarketAccount): string {
  const keys = Object.keys(acct.status ?? {});
  return keys[0] ?? "unknown";
}

function formatSlotAge(delaySlots: number): string {
  const seconds = Math.round(delaySlots * 0.4);
  if (seconds < 120) return `~${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `~${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `~${hours}h`;
  const days = Math.round(hours / 24);
  return `~${days}d`;
}

// --- Drift IDL error decoder & pre-sign transaction simulation ----------------

let cachedIdlErrors: Map<number, { name: string; msg: string }> | null = null;

function getDriftIdlErrorMap(connection: Connection): Map<number, { name: string; msg: string }> {
  if (cachedIdlErrors) return cachedIdlErrors;
  const map = new Map<number, { name: string; msg: string }>();
  try {
    const client = createDevnetDriftClient(connection, READONLY_STUB_KEY, [0], []);
    const errors = (
      client.program.idl as { errors?: Array<{ code: number; name: string; msg?: string }> }
    )?.errors;
    for (const err of errors ?? []) {
      map.set(err.code, { name: err.name, msg: err.msg ?? err.name });
    }
  } catch {
    // Keep empty map if IDL lookup fails
  }
  cachedIdlErrors = map;
  return map;
}

const KNOWN_TX_ERRORS: Record<string, string> = {
  InvalidAccountForFee:
    "Wallet has insufficient devnet SOL to pay Solana transaction fees. Request test SOL at faucet.solana.com.",
  AccountNotFound:
    "Fee-payer account was not found on Solana devnet (0 SOL balance). Request test SOL at faucet.solana.com.",
  InsufficientFundsForFee:
    "Wallet has insufficient devnet SOL for transaction fees.",
  InsufficientFundsForRent:
    "Wallet does not have enough devnet SOL to cover Solana account rent.",
  BlockhashNotFound: "Devnet RPC blockhash expired during simulation.",
};

interface DecodedSimulationFailure {
  errorName: string;
  errorCode: number | null;
  errorMessage: string;
  logs: string[];
}

function decodeSimulationFailure(
  connection: Connection,
  err: TransactionError,
  rawLogs: string[] | null | undefined
): DecodedSimulationFailure {
  const logs = (rawLogs ?? []).slice(-MAX_SIM_LOG_LINES);

  if (typeof err === "string") {
    return {
      errorName: err,
      errorCode: null,
      errorMessage: KNOWN_TX_ERRORS[err] ?? err,
      logs,
    };
  }

  // Try to extract Anchor log line first (includes exact program error code & name)
  let logErrorName: string | null = null;
  let logErrorCode: number | null = null;
  let logErrorMsg: string | null = null;
  for (const line of logs) {
    const anchorMatch = line.match(
      /Error Code:\s*([A-Za-z0-9_]+)\.\s*Error Number:\s*(\d+)\.\s*Error Message:\s*(.+?)\.?$/
    );
    if (anchorMatch) {
      logErrorName = anchorMatch[1] ?? null;
      logErrorCode = Number(anchorMatch[2]);
      logErrorMsg = anchorMatch[3] ?? null;
    }
  }

  // Check InstructionError: [ixIndex, detail]
  if (
    err &&
    typeof err === "object" &&
    "InstructionError" in err &&
    Array.isArray((err as { InstructionError?: unknown }).InstructionError)
  ) {
    const [, detail] = (err as { InstructionError: [number, unknown] })
      .InstructionError;
    if (detail && typeof detail === "object" && "Custom" in detail) {
      const code = Number((detail as { Custom: number }).Custom);
      const idlMatch = getDriftIdlErrorMap(connection).get(code);
      if (idlMatch) {
        return {
          errorName: idlMatch.name,
          errorCode: code,
          errorMessage: logErrorMsg ?? idlMatch.msg,
          logs,
        };
      }
      if (logErrorName) {
        return {
          errorName: logErrorName,
          errorCode: logErrorCode ?? code,
          errorMessage: logErrorMsg ?? logErrorName,
          logs,
        };
      }
      // Common SPL Token custom error 1 = InsufficientFunds
      if (
        code === 1 &&
        logs.some((l) => l.includes("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"))
      ) {
        return {
          errorName: "TokenInsufficientFunds",
          errorCode: 1,
          errorMessage:
            "Insufficient devnet USDC balance in your wallet token account.",
          logs,
        };
      }
      return {
        errorName: `CustomProgramError(${code})`,
        errorCode: code,
        errorMessage: `Program returned custom error code ${code} (0x${code.toString(16)}).`,
        logs,
      };
    }

    if (typeof detail === "string") {
      return {
        errorName: detail,
        errorCode: null,
        errorMessage: KNOWN_TX_ERRORS[detail] ?? `Instruction error: ${detail}`,
        logs,
      };
    }
  }

  if (logErrorName) {
    return {
      errorName: logErrorName,
      errorCode: logErrorCode,
      errorMessage: logErrorMsg ?? logErrorName,
      logs,
    };
  }

  const serialized = JSON.stringify(err);
  return {
    errorName: "SimulationFailed",
    errorCode: null,
    errorMessage: serialized,
    logs,
  };
}

/**
 * Simulates an unsigned transaction on Solana devnet before returning it to the browser.
 * Returns a NextResponse (HTTP 422) with decoded error + logs on failure, or null on success.
 */
async function simulateUnsignedTransaction(
  connection: Connection,
  feePayer: PublicKey,
  blockhash: string,
  tx: Transaction
): Promise<NextResponse | null> {
  const v0Message = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: blockhash,
    instructions: tx.instructions,
  }).compileToV0Message();
  const simTx = new VersionedTransaction(v0Message);

  const sim = await connection.simulateTransaction(simTx, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
  });

  if (sim.value.err !== null) {
    const decoded = decodeSimulationFailure(
      connection,
      sim.value.err,
      sim.value.logs
    );
    const codeLabel =
      decoded.errorCode !== null ? ` (${decoded.errorCode})` : "";
    return NextResponse.json(
      {
        error: `Simulation failed: ${decoded.errorName}${codeLabel} — ${decoded.errorMessage}`,
        simulationFailed: true,
        errorName: decoded.errorName,
        errorCode: decoded.errorCode,
        errorMessage: decoded.errorMessage,
        logs: decoded.logs,
      },
      { status: 422 }
    );
  }

  return null;
}

// --- Drift devnet market, state & oracle resolution ---------------------------

/** Looks up a perp market in Drift SDK's `PerpMarkets.devnet` config by symbol. */
function findDevnetPerpMarketConfig(
  rawSymbol: string
): { config: PerpMarketConfig; unitScale: number } | null {
  const normalized = rawSymbol.trim().toUpperCase().replace(/-PERP$/i, "");
  if (!normalized) return null;

  const perpConfigs = PerpMarkets.devnet.filter((m) =>
    m.symbol.toUpperCase().endsWith("-PERP")
  );

  // 1. Exact base symbol or market symbol match (e.g. SOL -> SOL-PERP, 1MBONK -> 1MBONK-PERP)
  const exact = perpConfigs.find(
    (m) =>
      m.baseAssetSymbol.toUpperCase() === normalized ||
      m.symbol.toUpperCase() === `${normalized}-PERP`
  );
  if (exact) {
    return { config: exact, unitScale: 1 };
  }

  // 2. Scaled contract match (e.g. BONK -> 1MBONK-PERP, PEPE -> 1MPEPE-PERP, WEN -> 1KWEN-PERP)
  const scaled1M = perpConfigs.find(
    (m) => m.baseAssetSymbol.toUpperCase() === `1M${normalized}`
  );
  if (scaled1M) {
    return { config: scaled1M, unitScale: 1_000_000 };
  }

  const scaled1K = perpConfigs.find(
    (m) => m.baseAssetSymbol.toUpperCase() === `1K${normalized}`
  );
  if (scaled1K) {
    return { config: scaled1K, unitScale: 1_000 };
  }

  return null;
}

interface CachedStateGuardRails {
  fetchedAt: number;
  exchangeStatus: number;
  slotsBeforeStaleForAmm: number;
  slotsBeforeStaleForMargin: number;
}

interface CachedOnchainMarket {
  fetchedAt: number;
  status: string;
  pausedOperations: number;
  orderStepSize: number;
  minOrderSize: number;
  orderStepSizeBn: BN;
  minOrderSizeBn: BN;
  initialMarginRatio: number;
  oraclePriceUsd: number | null;
  oracleSlot: number | null;
  oracleDelaySlots: number | null;
  oracleMaxStaleSlots: number;
  oracleStale: boolean;
  oracleReason: string | null;
  marketPaused: boolean;
}

let stateGuardRailsCache: CachedStateGuardRails | null = null;
const marketAccountCache = new Map<number, CachedOnchainMarket>();
let activeMarketsCache: { fetchedAt: number; symbols: string[] } | null = null;

async function fetchStateGuardRails(
  connection: Connection
): Promise<CachedStateGuardRails> {
  if (
    stateGuardRailsCache &&
    Date.now() - stateGuardRailsCache.fetchedAt < STATE_CACHE_TTL_MS
  ) {
    return stateGuardRailsCache;
  }

  const client = createDevnetDriftClient(connection, READONLY_STUB_KEY, [0], []);
  const stateNs = client.program.account.state;
  if (!stateNs) {
    return {
      fetchedAt: Date.now(),
      exchangeStatus: 0,
      slotsBeforeStaleForAmm: 10,
      slotsBeforeStaleForMargin: 60,
    };
  }
  const statePda = await client.getStatePublicKey();
  const stateAcct = (await stateNs.fetch(statePda)) as StateAccount;
  const entry: CachedStateGuardRails = {
    fetchedAt: Date.now(),
    exchangeStatus: Number(stateAcct.exchangeStatus ?? 0),
    slotsBeforeStaleForAmm: Number(
      stateAcct.oracleGuardRails.validity.slotsBeforeStaleForAmm.toString()
    ),
    slotsBeforeStaleForMargin: Number(
      stateAcct.oracleGuardRails.validity.slotsBeforeStaleForMargin.toString()
    ),
  };
  stateGuardRailsCache = entry;
  return entry;
}

async function fetchOnchainMarketParams(
  connection: Connection,
  marketIndex: number
): Promise<CachedOnchainMarket> {
  const cached = marketAccountCache.get(marketIndex);
  if (cached && Date.now() - cached.fetchedAt < MARKET_CACHE_TTL_MS) {
    return cached;
  }

  const client = createDevnetDriftClient(
    connection,
    READONLY_STUB_KEY,
    [marketIndex],
    []
  );
  const perpMarketNs = client.program.account.perpMarket;
  if (!perpMarketNs) {
    throw new Error("Drift SDK perpMarket account decoder unavailable.");
  }

  const pda = getPerpMarketPublicKeySync(DRIFT_PROGRAM_KEY, marketIndex);
  const [acctRaw, stateRails, currentSlot] = await Promise.all([
    perpMarketNs.fetch(pda),
    fetchStateGuardRails(connection),
    connection.getSlot("confirmed"),
  ]);
  const acct = acctRaw as PerpMarketAccount;

  const status = getMarketStatusKey(acct);
  const pausedOperations = Number(acct.pausedOperations ?? 0);
  const marketPaused =
    stateRails.exchangeStatus !== 0 ||
    pausedOperations !== 0 ||
    status === "paused";

  let oraclePriceUsd: number | null = null;
  let oracleSlot: number | null = null;
  let oracleDelaySlots: number | null = null;
  let oracleStale = false;
  let oracleReason: string | null = null;
  const maxStaleSlots = Math.max(stateRails.slotsBeforeStaleForMargin, 1);

  try {
    const oracleInfo = await connection.getAccountInfo(
      acct.amm.oracle,
      "confirmed"
    );
    if (!oracleInfo) {
      oracleStale = true;
      oracleReason = `On-chain oracle account (${acct.amm.oracle.toBase58().slice(0, 8)}…) was not found on devnet.`;
    } else {
      const oracleClient = getOracleClient(
        acct.amm.oracleSource,
        asSdkConnection(connection),
        client.program
      );
      const oracleData = oracleClient.getOraclePriceDataFromBuffer(
        oracleInfo.data
      );
      oraclePriceUsd = bnToNumber(oracleData.price, PRICE_DECIMALS);
      oracleSlot = Number(oracleData.slot.toString());
      oracleDelaySlots = Math.max(0, currentSlot - oracleSlot);
      if (oracleDelaySlots > maxStaleSlots) {
        oracleStale = true;
        oracleReason = `Devnet oracle is stale (${oracleDelaySlots.toLocaleString("en-US")} slots / ${formatSlotAge(oracleDelaySlots)} behind devnet tip; Drift guardrails allow <= ${maxStaleSlots} slots).`;
      }
    }
  } catch (err) {
    oracleStale = true;
    oracleReason =
      err instanceof Error
        ? `Unable to decode devnet oracle: ${err.message}`
        : "Unable to decode devnet oracle account.";
  }

  const entry: CachedOnchainMarket = {
    fetchedAt: Date.now(),
    status,
    pausedOperations,
    orderStepSize: bnToNumber(acct.amm.orderStepSize, BASE_DECIMALS),
    minOrderSize: bnToNumber(acct.amm.minOrderSize, BASE_DECIMALS),
    orderStepSizeBn: acct.amm.orderStepSize,
    minOrderSizeBn: acct.amm.minOrderSize,
    initialMarginRatio: Number(acct.marginRatioInitial) / 10_000,
    oraclePriceUsd,
    oracleSlot,
    oracleDelaySlots,
    oracleMaxStaleSlots: maxStaleSlots,
    oracleStale,
    oracleReason,
    marketPaused,
  };
  marketAccountCache.set(marketIndex, entry);
  return entry;
}

async function fetchActiveDevnetMarkets(
  connection: Connection
): Promise<string[]> {
  if (
    activeMarketsCache &&
    Date.now() - activeMarketsCache.fetchedAt < STATE_CACHE_TTL_MS
  ) {
    return activeMarketsCache.symbols;
  }

  const perpConfigs = PerpMarkets.devnet.filter((m) =>
    m.symbol.toUpperCase().endsWith("-PERP")
  );
  const client = createDevnetDriftClient(connection, READONLY_STUB_KEY, [0], []);
  const perpMarketNs = client.program.account.perpMarket;
  if (!perpMarketNs) {
    return [];
  }
  const pdas = perpConfigs.map((m) =>
    getPerpMarketPublicKeySync(DRIFT_PROGRAM_KEY, m.marketIndex)
  );
  const infos = await connection.getMultipleAccountsInfo(pdas, "confirmed");
  const active: string[] = [];
  const now = Date.now();

  for (let i = 0; i < perpConfigs.length; i++) {
    const cfg = perpConfigs[i]!;
    const info = infos[i];
    if (!info) continue;
    try {
      const decoded = perpMarketNs.coder.accounts.decode(
        "PerpMarket",
        info.data
      ) as PerpMarketAccount;
      const status = getMarketStatusKey(decoded);
      if (status === "active") {
        active.push(cfg.symbol);
      }
    } catch {
      // ignore unparseable market entries
    }
  }

  activeMarketsCache = { fetchedAt: now, symbols: active };
  return active;
}

async function resolveDevnetMarketInfo(
  connection: Connection,
  rawSymbol: string
): Promise<DriftMarketInfo> {
  const cleanSymbol = rawSymbol.trim().toUpperCase().replace(/-PERP$/i, "");
  const matched = findDevnetPerpMarketConfig(cleanSymbol);

  if (!matched) {
    let activeList: string[] = [];
    try {
      activeList = await fetchActiveDevnetMarkets(connection);
    } catch {
      activeList = ["SOL-PERP", "BTC-PERP", "ETH-PERP"];
    }
    const listText =
      activeList.length > 0
        ? ` Active Drift devnet markets: ${activeList.join(", ")}.`
        : "";
    return {
      cluster: "devnet",
      requestedSymbol: cleanSymbol || rawSymbol,
      supported: false,
      marketIndex: null,
      marketSymbol: null,
      baseAssetSymbol: null,
      unitScale: 1,
      marketStatus: null,
      marketPaused: false,
      orderStepSize: null,
      minOrderSize: null,
      initialMarginRatio: null,
      oraclePriceUsd: null,
      oracleSlot: null,
      oracleDelaySlots: null,
      oracleMaxStaleSlots: null,
      oracleStale: false,
      oracleReason: null,
      reason: `${cleanSymbol || "This symbol"} has no perp market on Drift devnet.${listText}`,
      availableActiveMarkets: activeList,
    };
  }

  const onchain = await fetchOnchainMarketParams(
    connection,
    matched.config.marketIndex
  );

  if (onchain.status !== "active" || onchain.marketPaused) {
    let activeList: string[] = [];
    try {
      activeList = await fetchActiveDevnetMarkets(connection);
    } catch {
      activeList = ["SOL-PERP", "BTC-PERP", "ETH-PERP"];
    }
    const listText =
      activeList.length > 0
        ? ` Active Drift devnet markets: ${activeList.join(", ")}.`
        : "";
    const reason = onchain.marketPaused
      ? `${matched.config.symbol} on Drift devnet (market #${matched.config.marketIndex}) is paused (pausedOperations=${onchain.pausedOperations}).${listText}`
      : `${matched.config.symbol} on Drift devnet (market #${matched.config.marketIndex}) is currently in "${onchain.status}" status and does not accept new orders.${listText}`;

    return {
      cluster: "devnet",
      requestedSymbol: cleanSymbol,
      supported: false,
      marketIndex: matched.config.marketIndex,
      marketSymbol: matched.config.symbol,
      baseAssetSymbol: matched.config.baseAssetSymbol,
      unitScale: matched.unitScale,
      marketStatus: onchain.status,
      marketPaused: onchain.marketPaused,
      orderStepSize: onchain.orderStepSize,
      minOrderSize: onchain.minOrderSize,
      initialMarginRatio: onchain.initialMarginRatio,
      oraclePriceUsd: onchain.oraclePriceUsd,
      oracleSlot: onchain.oracleSlot,
      oracleDelaySlots: onchain.oracleDelaySlots,
      oracleMaxStaleSlots: onchain.oracleMaxStaleSlots,
      oracleStale: onchain.oracleStale,
      oracleReason: onchain.oracleReason,
      reason,
      availableActiveMarkets: activeList,
    };
  }

  return {
    cluster: "devnet",
    requestedSymbol: cleanSymbol,
    supported: true,
    marketIndex: matched.config.marketIndex,
    marketSymbol: matched.config.symbol,
    baseAssetSymbol: matched.config.baseAssetSymbol,
    unitScale: matched.unitScale,
    marketStatus: onchain.status,
    marketPaused: false,
    orderStepSize: onchain.orderStepSize,
    minOrderSize: onchain.minOrderSize,
    initialMarginRatio: onchain.initialMarginRatio,
    oraclePriceUsd: onchain.oraclePriceUsd,
    oracleSlot: onchain.oracleSlot,
    oracleDelaySlots: onchain.oracleDelaySlots,
    oracleMaxStaleSlots: onchain.oracleMaxStaleSlots,
    oracleStale: onchain.oracleStale,
    oracleReason: onchain.oracleReason,
    reason: onchain.oracleStale
      ? `${matched.config.symbol}: ${onchain.oracleReason}`
      : null,
  };
}

/** Reads Drift user collateral (total & free USD) and open perp positions on devnet. */
async function readDriftUserCollateralAndPositions(
  connection: Connection,
  userPubkey: PublicKey,
  driftUserRawData: Buffer
): Promise<{
  totalCollateralUsd: number;
  freeCollateralUsd: number;
  openPerpPositions: DriftOpenPerpPosition[];
}> {
  // Decode raw user account first so we subscribe only to the markets this user actually touches.
  const decoderClient = createDevnetDriftClient(
    connection,
    userPubkey,
    [0],
    []
  );
  const userNs = decoderClient.program.account.user;
  const perpIndexes = new Set<number>([0]);
  const spotIndexes = new Set<number>([0]);
  let decodedUser: UserAccount | null = null;

  if (userNs) {
    try {
      decodedUser = userNs.coder.accounts.decode(
        "User",
        driftUserRawData
      ) as UserAccount;
      for (const pos of decodedUser.perpPositions) {
        if (!pos.baseAssetAmount.isZero() || !pos.quoteAssetAmount.isZero()) {
          if (
            PerpMarkets.devnet.some((m) => m.marketIndex === pos.marketIndex)
          ) {
            perpIndexes.add(pos.marketIndex);
          }
        }
      }
      for (const sp of decodedUser.spotPositions) {
        if (!sp.scaledBalance.isZero()) {
          if (SpotMarkets.devnet.some((m) => m.marketIndex === sp.marketIndex)) {
            spotIndexes.add(sp.marketIndex);
          }
        }
      }
    } catch {
      // Fallback to default market index 0
    }
  }

  const client = createDevnetDriftClient(
    connection,
    userPubkey,
    Array.from(perpIndexes),
    [0],
    Array.from(spotIndexes)
  );
  await client.subscribe();
  try {
    const user = client.getUser(0);
    let totalCollateralUsd = 0;
    let freeCollateralUsd = 0;

    try {
      totalCollateralUsd = Number(
        bnToNumber(user.getTotalCollateral(), QUOTE_DECIMALS).toFixed(2)
      );
      freeCollateralUsd = Number(
        bnToNumber(user.getFreeCollateral(), QUOTE_DECIMALS).toFixed(2)
      );
    } catch {
      // Fallback to USDC spot balance if an oracle fails to decode
      const usdcSpot = user.getSpotPosition(0);
      if (usdcSpot && !usdcSpot.scaledBalance.isZero()) {
        const approx = bnToNumber(usdcSpot.scaledBalance, BASE_DECIMALS);
        totalCollateralUsd = Number(approx.toFixed(2));
        freeCollateralUsd = Number(approx.toFixed(2));
      }
    }

    const activePositions = user.getActivePerpPositions();
    const openPerpPositions: DriftOpenPerpPosition[] = activePositions
      .filter((p) => !p.baseAssetAmount.isZero())
      .map((p) => {
        const cfg = PerpMarkets.devnet.find(
          (m) => m.marketIndex === p.marketIndex
        );
        const signedBase = bnToNumber(p.baseAssetAmount, BASE_DECIMALS);
        const side: "long" | "short" = signedBase >= 0 ? "long" : "short";
        let notionalUsd: number | null = null;
        let unrealizedPnlUsd: number | null = null;
        try {
          const oracle = client.getOracleDataForPerpMarket(p.marketIndex);
          if (oracle) {
            const price = bnToNumber(oracle.price, PRICE_DECIMALS);
            notionalUsd = Number((Math.abs(signedBase) * price).toFixed(2));
          }
        } catch {
          // leave notionalUsd null if oracle unavailable
        }
        try {
          unrealizedPnlUsd = Number(
            bnToNumber(
              user.getUnrealizedPNL(false, p.marketIndex),
              QUOTE_DECIMALS
            ).toFixed(2)
          );
        } catch {
          // leave unrealizedPnlUsd null if unavailable
        }
        return {
          marketIndex: p.marketIndex,
          marketSymbol: cfg?.symbol ?? `PERP-#${p.marketIndex}`,
          side,
          baseSize: Math.abs(signedBase),
          notionalUsd,
          unrealizedPnlUsd,
        };
      });

    return {
      totalCollateralUsd,
      freeCollateralUsd,
      openPerpPositions,
    };
  } finally {
    await client.unsubscribe();
  }
}

/**
 * GET /api/drift?symbol=SOL
 * Returns Drift devnet perp market metadata (marketIndex, symbol, status,
 * paused status, oracle staleness, orderStepSize, minOrderSize, initialMarginRatio).
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get("symbol") ?? "").trim();
  if (!symbol) {
    return NextResponse.json(
      { error: "Query parameter 'symbol' is required (e.g. ?symbol=SOL)." },
      { status: 400 }
    );
  }

  try {
    const connection = createDevnetConnection();
    const info = await resolveDevnetMarketInfo(connection, symbol);
    return NextResponse.json(info);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Failed to query Drift devnet market config";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function POST(request: Request) {
  let body: DriftApiBody;
  try {
    body = (await request.json()) as DriftApiBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  let userPubkey: PublicKey;
  try {
    userPubkey = new PublicKey(body.walletPubkey);
  } catch {
    return NextResponse.json(
      { error: "Invalid Solana wallet public key" },
      { status: 400 }
    );
  }

  const connection = createDevnetConnection();
  const userUsdcAta = getAssociatedTokenAddressSync(
    DEVNET_USDC_MINT,
    userPubkey
  );
  const driftUserPda = getUserAccountPublicKeySync(
    DRIFT_PROGRAM_KEY,
    userPubkey,
    0
  );

  try {
    if (body.action === "status") {
      const [solLamports, usdcAccountInfo, driftUserInfo] = await Promise.all([
        connection.getBalance(userPubkey, "confirmed"),
        connection.getParsedAccountInfo(userUsdcAta, "confirmed"),
        connection.getAccountInfo(driftUserPda, "confirmed"),
      ]);

      let usdcBalance = 0;
      const parsed = usdcAccountInfo.value?.data;
      if (parsed && "parsed" in parsed) {
        const tokenAmount = (
          parsed.parsed as { info?: { tokenAmount?: { uiAmount?: number } } }
        )?.info?.tokenAmount?.uiAmount;
        if (typeof tokenAmount === "number") {
          usdcBalance = tokenAmount;
        }
      }

      let totalCollateralUsd = 0;
      let freeCollateralUsd = 0;
      let openPerpPositions: DriftOpenPerpPosition[] = [];

      if (driftUserInfo) {
        const collateralInfo = await readDriftUserCollateralAndPositions(
          connection,
          userPubkey,
          driftUserInfo.data
        );
        totalCollateralUsd = collateralInfo.totalCollateralUsd;
        freeCollateralUsd = collateralInfo.freeCollateralUsd;
        openPerpPositions = collateralInfo.openPerpPositions;
      }

      const payload: DriftStatusResponse = {
        cluster: "devnet",
        wallet: userPubkey.toBase58(),
        solBalance: Number((solLamports / LAMPORTS_PER_SOL).toFixed(4)),
        usdcBalance,
        usdcAta: userUsdcAta.toBase58(),
        driftUserPda: driftUserPda.toBase58(),
        driftAccountInitialized: Boolean(driftUserInfo),
        totalCollateralUsd,
        freeCollateralUsd,
        openPerpPositions,
      };
      return NextResponse.json(payload);
    }

    if (body.action === "faucet_usdc") {
      const amount = Math.min(Math.max(body.amountUsdc ?? 100, 10), 1000);
      const amountBn = QUOTE_PRECISION.muln(Math.round(amount));
      const faucet = new TokenFaucet(
        asSdkConnection(connection),
        makeReadOnlyWallet(userPubkey),
        DEVNET_TOKEN_FAUCET_PROGRAM,
        DEVNET_USDC_MINT
      );

      const existingAta = await connection.getAccountInfo(
        userUsdcAta,
        "confirmed"
      );
      const [, createAtaIx, mintIx] =
        await faucet.createAssociatedTokenAccountAndMintToInstructions(
          userPubkey,
          amountBn
        );

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({
        feePayer: userPubkey,
        recentBlockhash: blockhash,
      });
      if (!existingAta) {
        tx.add(createAtaIx);
      }
      tx.add(mintIx);

      const simErrorResponse = await simulateUnsignedTransaction(
        connection,
        userPubkey,
        blockhash,
        tx
      );
      if (simErrorResponse) return simErrorResponse;

      return NextResponse.json({
        cluster: "devnet",
        simulationPassed: true,
        description: `Mint ${amount} devnet USDC via Drift TokenFaucet`,
        transactionBase64: tx
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString("base64"),
        blockhash,
        lastValidBlockHeight,
      });
    }

    if (body.action === "init_and_deposit") {
      const amount = Math.min(Math.max(body.amountUsdc ?? 50, 1), 1000);
      const amountBn = QUOTE_PRECISION.muln(Math.round(amount));
      const driftUserInfo = await connection.getAccountInfo(
        driftUserPda,
        "confirmed"
      );
      const alreadyInitialized = Boolean(driftUserInfo);

      const driftClient = createDevnetDriftClient(
        connection,
        userPubkey,
        [0],
        alreadyInitialized ? [0] : []
      );
      await driftClient.subscribe();
      try {
        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("confirmed");
        const tx = new Transaction({
          feePayer: userPubkey,
          recentBlockhash: blockhash,
        });

        if (!alreadyInitialized) {
          const [initIxs] = await driftClient.getInitializeUserAccountIxs(
            0,
            "perptail"
          );
          tx.add(...initIxs);
        }

        const depositIx = await driftClient.getDepositInstruction(
          amountBn,
          0,
          userUsdcAta,
          0,
          false,
          alreadyInitialized
        );
        tx.add(depositIx);

        const simErrorResponse = await simulateUnsignedTransaction(
          connection,
          userPubkey,
          blockhash,
          tx
        );
        if (simErrorResponse) return simErrorResponse;

        return NextResponse.json({
          cluster: "devnet",
          simulationPassed: true,
          description: alreadyInitialized
            ? `Deposit ${amount} devnet USDC into Drift subaccount #0`
            : `Initialize Drift user account + deposit ${amount} devnet USDC`,
          driftUserPda: driftUserPda.toBase58(),
          transactionBase64: tx
            .serialize({ requireAllSignatures: false, verifySignatures: false })
            .toString("base64"),
          blockhash,
          lastValidBlockHeight,
        });
      } finally {
        await driftClient.unsubscribe();
      }
    }

    if (body.action === "place_order") {
      const rawSymbol = (body.symbol ?? "").trim();
      if (!rawSymbol) {
        return NextResponse.json(
          { error: "Missing trade symbol for Drift devnet order." },
          { status: 400 }
        );
      }

      if (body.side !== "long" && body.side !== "short") {
        return NextResponse.json(
          { error: "Trade side must be 'long' or 'short'." },
          { status: 400 }
        );
      }
      const side = body.side;

      if (
        typeof body.baseSize !== "number" ||
        !Number.isFinite(body.baseSize) ||
        body.baseSize <= 0
      ) {
        return NextResponse.json(
          { error: "Order baseSize must be a positive number." },
          { status: 400 }
        );
      }

      const marketInfo = await resolveDevnetMarketInfo(connection, rawSymbol);
      if (
        !marketInfo.supported ||
        marketInfo.marketIndex === null ||
        !marketInfo.marketSymbol ||
        !marketInfo.baseAssetSymbol
      ) {
        return NextResponse.json(
          {
            error:
              marketInfo.reason ??
              `${rawSymbol.toUpperCase()} is not tradable on Drift devnet.`,
          },
          { status: 400 }
        );
      }

      const marketIndex = marketInfo.marketIndex;
      const onchainParams = await fetchOnchainMarketParams(
        connection,
        marketIndex
      );

      // Standardize requested baseSize to the market's on-chain orderStepSize & verify minOrderSize
      const requestedBn = numberToBaseBn(body.baseSize);
      const baseAssetAmount = standardizeBaseAssetAmount(
        requestedBn,
        onchainParams.orderStepSizeBn
      );
      if (
        baseAssetAmount.lten(0) ||
        baseAssetAmount.lt(onchainParams.minOrderSizeBn)
      ) {
        const minDisplay = formatDriftSize(
          Math.max(onchainParams.minOrderSize, onchainParams.orderStepSize),
          onchainParams.orderStepSize
        );
        return NextResponse.json(
          {
            error: `Order size ${body.baseSize} ${marketInfo.baseAssetSymbol} rounds below ${marketInfo.marketSymbol} minimum order size (${minDisplay} ${marketInfo.baseAssetSymbol}).`,
          },
          { status: 400 }
        );
      }

      const driftUserInfo = await connection.getAccountInfo(
        driftUserPda,
        "confirmed"
      );
      if (!driftUserInfo) {
        return NextResponse.json(
          {
            error:
              "Drift devnet user account is not initialized yet. Run Step 2 (Init Drift + Deposit devnet USDC) first.",
          },
          { status: 400 }
        );
      }

      const executedUiSize = bnToNumber(baseAssetAmount, BASE_DECIMALS);
      const formattedExecutedSize = formatDriftSize(
        executedUiSize,
        onchainParams.orderStepSize
      );

      const driftClient = createDevnetDriftClient(
        connection,
        userPubkey,
        [marketIndex],
        [0]
      );
      await driftClient.subscribe();
      try {
        const orderParams = getMarketOrderParams({
          marketIndex,
          direction:
            side === "long" ? PositionDirection.LONG : PositionDirection.SHORT,
          baseAssetAmount,
        });
        const orderIx = await driftClient.getPlacePerpOrderIx(orderParams, 0);

        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("confirmed");
        const tx = new Transaction({
          feePayer: userPubkey,
          recentBlockhash: blockhash,
        });
        tx.add(orderIx);

        const simErrorResponse = await simulateUnsignedTransaction(
          connection,
          userPubkey,
          blockhash,
          tx
        );
        if (simErrorResponse) return simErrorResponse;

        return NextResponse.json({
          cluster: "devnet",
          simulationPassed: true,
          marketIndex,
          marketSymbol: marketInfo.marketSymbol,
          side,
          baseSize: executedUiSize,
          description: `Market ${side.toUpperCase()} ${formattedExecutedSize} ${marketInfo.marketSymbol} on Drift devnet`,
          transactionBase64: tx
            .serialize({ requireAllSignatures: false, verifySignatures: false })
            .toString("base64"),
          blockhash,
          lastValidBlockHeight,
        });
      } finally {
        await driftClient.unsubscribe();
      }
    }

    return NextResponse.json(
      { error: `Unsupported action: ${String(body.action)}` },
      { status: 400 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Drift devnet builder failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
