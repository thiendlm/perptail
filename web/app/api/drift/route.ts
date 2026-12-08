import dns from "node:dns";
import https from "node:https";
import { NextResponse } from "next/server";
import { Connection, LAMPORTS_PER_SOL, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  BASE_PRECISION,
  BulkAccountLoader,
  DRIFT_PROGRAM_ID,
  DriftClient,
  PerpMarkets,
  PositionDirection,
  QUOTE_PRECISION,
  SpotMarkets,
  TokenFaucet,
  getMarketOrderParams,
  getUserAccountPublicKeySync,
  type IWallet,
} from "@drift-labs/sdk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Avoid Node 22 undici IPv6 connect timeouts to api.devnet.solana.com on macOS.
dns.setDefaultResultOrder("ipv4first");

/** IPv4-forced fetch wrapper for @solana/web3.js inside Next.js Node runtime. */
const ipv4Fetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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

const SUPPORTED_PERP_MARKETS: Record<string, number> = {
  SOL: 0,
  BTC: 1,
  ETH: 2,
};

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

function createDevnetDriftClient(
  connection: Connection,
  userPublicKey: PublicKey,
  perpMarketIndex: number,
  subAccountIds: number[]
): DriftClient {
  const perpConfig =
    PerpMarkets.devnet.find((m) => m.marketIndex === perpMarketIndex) ??
    PerpMarkets.devnet[0]!;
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

  const connection = new Connection(DEVNET_RPC, {
    commitment: "confirmed",
    fetch: ipv4Fetch,
  });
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
      const symbolKey = (body.symbol ?? "SOL").toUpperCase();
      const marketIndex = SUPPORTED_PERP_MARKETS[symbolKey] ?? 0;
      const side = body.side === "short" ? "short" : "long";
      // Keep devnet demo order size safe and bounded (0.01 to 2 base units)
      const safeBaseSize = Math.min(Math.max(body.baseSize ?? 0.1, 0.01), 2);
      const baseAssetAmount = BASE_PRECISION.muln(
        Math.round(safeBaseSize * 1000)
      ).divn(1000);

      const driftUserInfo = await connection.getAccountInfo(
        driftUserPda,
        "confirmed"
      );
      if (!driftUserInfo) {
        return NextResponse.json(
          {
            error:
              "Drift devnet user account is not initialized yet. Run Step 1 (Initialize + Deposit devnet USDC) first.",
          },
          { status: 400 }
        );
      }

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
          description: `Market ${side.toUpperCase()} ${safeBaseSize} ${symbolKey}-PERP on Drift devnet`,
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
