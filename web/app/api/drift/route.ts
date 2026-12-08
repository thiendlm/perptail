import dns from "node:dns";
import https from "node:https";
import { NextResponse } from "next/server";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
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
  getPerpMarketPublicKeySync,
  getUserAccountPublicKeySync,
  standardizeBaseAssetAmount,
  type IWallet,
  type PerpMarketAccount,
  type PerpMarketConfig,
} from "@drift-labs/sdk";
import {
  formatDriftSize,
  type DriftMarketInfo,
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
const MARKET_CACHE_TTL_MS = 5 * 60 * 1000;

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
  perpMarketIndex: number,
  subAccountIds: number[]
): DriftClient {
  const perpConfig = PerpMarkets.devnet.find(
    (m) => m.marketIndex === perpMarketIndex
  );
  if (!perpConfig) {
    throw new Error(
      `Drift devnet perp market index ${perpMarketIndex} not found in SDK config.`
    );
  }
  const usdcConfig = SpotMarkets.devnet[0]!;

  const sdkConn = asSdkConnection(connection);
  return new DriftClient({
    connection: sdkConn,
    wallet: makeReadOnlyWallet(userPublicKey),
    env: "devnet",
    subAccountIds,
    activeSubAccountId: 0,
    accountSubscription: {
      type: "polling",
      accountLoader: new BulkAccountLoader(sdkConn, "confirmed", 0),
    },
    perpMarketIndexes: [perpConfig.marketIndex],
    spotMarketIndexes: [0],
    oracleInfos: [
      { publicKey: perpConfig.oracle, source: perpConfig.oracleSource },
      { publicKey: usdcConfig.oracle, source: usdcConfig.oracleSource },
    ],
  });
}

/** Converts a BASE_PRECISION (1e9) BN into a JS number without overflow. */
function baseBnToNumber(value: BN): number {
  const raw = value.toString(10);
  if (raw === "0") return 0;
  const padded = raw.padStart(BASE_DECIMALS + 1, "0");
  const whole = padded.slice(0, -BASE_DECIMALS);
  const frac = padded.slice(-BASE_DECIMALS).replace(/0+$/, "");
  return Number(frac ? `${whole}.${frac}` : whole);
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

interface CachedOnchainMarket {
  fetchedAt: number;
  status: string;
  orderStepSize: number;
  minOrderSize: number;
  orderStepSizeBn: BN;
  minOrderSizeBn: BN;
}

const marketAccountCache = new Map<number, CachedOnchainMarket>();
let activeMarketsCache: { fetchedAt: number; symbols: string[] } | null = null;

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
    marketIndex,
    []
  );
  const perpMarketNs = client.program.account.perpMarket;
  if (!perpMarketNs) {
    throw new Error("Drift SDK perpMarket account decoder unavailable.");
  }
  const pda = getPerpMarketPublicKeySync(DRIFT_PROGRAM_KEY, marketIndex);
  const acct = (await perpMarketNs.fetch(pda)) as PerpMarketAccount;

  const entry: CachedOnchainMarket = {
    fetchedAt: Date.now(),
    status: getMarketStatusKey(acct),
    orderStepSize: baseBnToNumber(acct.amm.orderStepSize),
    minOrderSize: baseBnToNumber(acct.amm.minOrderSize),
    orderStepSizeBn: acct.amm.orderStepSize,
    minOrderSizeBn: acct.amm.minOrderSize,
  };
  marketAccountCache.set(marketIndex, entry);
  return entry;
}

async function fetchActiveDevnetMarkets(
  connection: Connection
): Promise<string[]> {
  if (
    activeMarketsCache &&
    Date.now() - activeMarketsCache.fetchedAt < MARKET_CACHE_TTL_MS
  ) {
    return activeMarketsCache.symbols;
  }

  const perpConfigs = PerpMarkets.devnet.filter((m) =>
    m.symbol.toUpperCase().endsWith("-PERP")
  );
  const client = createDevnetDriftClient(connection, READONLY_STUB_KEY, 0, []);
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
      marketAccountCache.set(cfg.marketIndex, {
        fetchedAt: now,
        status,
        orderStepSize: baseBnToNumber(decoded.amm.orderStepSize),
        minOrderSize: baseBnToNumber(decoded.amm.minOrderSize),
        orderStepSizeBn: decoded.amm.orderStepSize,
        minOrderSizeBn: decoded.amm.minOrderSize,
      });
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
      orderStepSize: null,
      minOrderSize: null,
      reason: `${cleanSymbol || "This symbol"} has no perp market on Drift devnet.${listText}`,
      availableActiveMarkets: activeList,
    };
  }

  const onchain = await fetchOnchainMarketParams(
    connection,
    matched.config.marketIndex
  );

  if (onchain.status !== "active") {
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
      requestedSymbol: cleanSymbol,
      supported: false,
      marketIndex: matched.config.marketIndex,
      marketSymbol: matched.config.symbol,
      baseAssetSymbol: matched.config.baseAssetSymbol,
      unitScale: matched.unitScale,
      marketStatus: onchain.status,
      orderStepSize: onchain.orderStepSize,
      minOrderSize: onchain.minOrderSize,
      reason: `${matched.config.symbol} on Drift devnet (market #${matched.config.marketIndex}) is currently in "${onchain.status}" status and does not accept new orders.${listText}`,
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
    orderStepSize: onchain.orderStepSize,
    minOrderSize: onchain.minOrderSize,
    reason: null,
  };
}

/**
 * GET /api/drift?symbol=SOL
 * Returns Drift devnet perp market metadata (marketIndex, symbol, status,
 * orderStepSize, minOrderSize) resolved dynamically from @drift-labs/sdk devnet
 * config and the live devnet PerpMarket account.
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

      return NextResponse.json({
        cluster: "devnet",
        wallet: userPubkey.toBase58(),
        solBalance: Number((solLamports / LAMPORTS_PER_SOL).toFixed(4)),
        usdcBalance,
        usdcAta: userUsdcAta.toBase58(),
        driftUserPda: driftUserPda.toBase58(),
        driftAccountInitialized: Boolean(driftUserInfo),
      });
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

      return NextResponse.json({
        cluster: "devnet",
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
        0,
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

        return NextResponse.json({
          cluster: "devnet",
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

      const executedUiSize = baseBnToNumber(baseAssetAmount);
      const formattedExecutedSize = formatDriftSize(
        executedUiSize,
        onchainParams.orderStepSize
      );

      const driftClient = createDevnetDriftClient(
        connection,
        userPubkey,
        marketIndex,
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

        return NextResponse.json({
          cluster: "devnet",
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
