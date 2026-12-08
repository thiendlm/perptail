import dns from "node:dns";
import https from "node:https";
import { NextResponse } from "next/server";
import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type TransactionError,
} from "@solana/web3.js";
import {
  MAX_MEMO_BYTES,
  MEMO_PROGRAM_ID,
  utf8ByteLength,
} from "@/lib/proofOfCheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Avoid Node 22 undici IPv6 connect timeouts to api.devnet.solana.com on macOS.
dns.setDefaultResultOrder("ipv4first");

const DEVNET_RPC = "https://api.devnet.solana.com";
const MEMO_PROGRAM_KEY = new PublicKey(MEMO_PROGRAM_ID);
const LEGACY_MEMO_PROGRAM_ID = "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo";
const MAX_SIM_LOG_LINES = 15;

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

function createDevnetConnection(): Connection {
  return new Connection(DEVNET_RPC, {
    commitment: "confirmed",
    fetch: ipv4Fetch,
  });
}

const KNOWN_TX_ERRORS: Record<string, string> = {
  InvalidAccountForFee:
    "Wallet has 0 devnet SOL to pay Solana transaction fees (~0.000005 SOL). Request test SOL at faucet.solana.com.",
  AccountNotFound:
    "Wallet account was not found on Solana devnet (0 SOL balance). Request test SOL at faucet.solana.com.",
  InsufficientFundsForFee:
    "Wallet has insufficient devnet SOL to pay transaction fees.",
};

function decodeMemoSimError(
  err: TransactionError,
  rawLogs: string[] | null | undefined
): {
  errorName: string;
  errorCode: number | null;
  errorMessage: string;
  logs: string[];
} {
  const logs = (rawLogs ?? []).slice(-MAX_SIM_LOG_LINES);
  if (typeof err === "string") {
    return {
      errorName: err,
      errorCode: null,
      errorMessage: KNOWN_TX_ERRORS[err] ?? err,
      logs,
    };
  }
  if (
    err &&
    typeof err === "object" &&
    "InstructionError" in err &&
    Array.isArray((err as { InstructionError?: unknown }).InstructionError)
  ) {
    const [, detail] = (err as { InstructionError: [number, unknown] })
      .InstructionError;
    if (typeof detail === "string") {
      return {
        errorName: detail,
        errorCode: null,
        errorMessage: KNOWN_TX_ERRORS[detail] ?? `Instruction error: ${detail}`,
        logs,
      };
    }
    if (detail && typeof detail === "object" && "Custom" in detail) {
      const code = Number((detail as { Custom: number }).Custom);
      return {
        errorName: `CustomError(${code})`,
        errorCode: code,
        errorMessage: `Program returned custom error ${code}.`,
        logs,
      };
    }
  }
  return {
    errorName: "SimulationFailed",
    errorCode: null,
    errorMessage: JSON.stringify(err),
    logs,
  };
}

interface BuildProofBody {
  walletPubkey: string;
  memo: string;
}

/**
 * POST /api/proof
 * Builds an unsigned Solana devnet Memo transaction (MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr),
 * pre-simulates it with sigVerify=false + replaceRecentBlockhash=true, and returns
 * HTTP 422 with decoded error + logs if simulation fails. Zero server keys.
 */
export async function POST(request: Request) {
  let body: BuildProofBody;
  try {
    body = (await request.json()) as BuildProofBody;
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

  const memo = typeof body.memo === "string" ? body.memo.trim() : "";
  if (!memo) {
    return NextResponse.json(
      { error: "Memo payload is required." },
      { status: 400 }
    );
  }

  const memoBytes = utf8ByteLength(memo);
  if (memoBytes > MAX_MEMO_BYTES) {
    return NextResponse.json(
      {
        error: `Memo payload is ${memoBytes} bytes, exceeding the ${MAX_MEMO_BYTES}-byte Solana Memo limit.`,
      },
      { status: 400 }
    );
  }

  try {
    const parsed = JSON.parse(memo) as Record<string, unknown>;
    if (
      parsed.app !== "perptail" ||
      typeof parsed.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(parsed.sha256)
    ) {
      return NextResponse.json(
        { error: "Memo JSON must include app='perptail' and a 64-hex sha256." },
        { status: 400 }
      );
    }
  } catch {
    return NextResponse.json(
      { error: "Memo payload must be valid JSON." },
      { status: 400 }
    );
  }

  try {
    const connection = createDevnetConnection();
    const memoIx = new TransactionInstruction({
      programId: MEMO_PROGRAM_KEY,
      keys: [{ pubkey: userPubkey, isSigner: true, isWritable: false }],
      data: Buffer.from(memo, "utf8"),
    });

    const { blockhash, lastValidBlockHeight } =
      await connection.getLatestBlockhash("confirmed");

    const tx = new Transaction({
      feePayer: userPubkey,
      recentBlockhash: blockhash,
    });
    tx.add(memoIx);

    // Pre-simulate on devnet before returning unsigned tx to the wallet
    const v0Message = new TransactionMessage({
      payerKey: userPubkey,
      recentBlockhash: blockhash,
      instructions: [memoIx],
    }).compileToV0Message();
    const simTx = new VersionedTransaction(v0Message);

    const sim = await connection.simulateTransaction(simTx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    });

    if (sim.value.err !== null) {
      const decoded = decodeMemoSimError(sim.value.err, sim.value.logs);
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

    return NextResponse.json({
      cluster: "devnet",
      simulationPassed: true,
      memoProgramId: MEMO_PROGRAM_ID,
      memoBytes,
      description: `Record PerpTail Proof-of-Check (${memoBytes}B Memo on Solana devnet)`,
      transactionBase64: tx
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString("base64"),
      blockhash,
      lastValidBlockHeight,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Failed to build Proof-of-Check devnet transaction";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

/**
 * GET /api/proof?signature=<devnetTxSignature>
 * Re-fetches a confirmed Solana devnet transaction by signature and extracts
 * any Memo program instruction text & parsed JSON for on-chain verification.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const signature = (searchParams.get("signature") ?? "").trim();
  if (!signature || signature.length < 32) {
    return NextResponse.json(
      { error: "Provide a valid Solana devnet transaction signature." },
      { status: 400 }
    );
  }

  try {
    const connection = createDevnetConnection();
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });

    if (!tx) {
      return NextResponse.json(
        {
          found: false,
          error:
            "Transaction not found on Solana devnet. Wait a few seconds after confirmation and retry.",
        },
        { status: 404 }
      );
    }

    const staticKeys = tx.transaction.message.staticAccountKeys.map((k) =>
      k.toBase58()
    );
    const numSigners = tx.transaction.message.header.numRequiredSignatures;
    const signers = staticKeys.slice(0, numSigners);

    let memoText: string | null = null;
    let memoProgramId: string | null = null;

    // 1. Decode directly from compiled Memo program instruction bytes
    for (const ix of tx.transaction.message.compiledInstructions) {
      const progId = staticKeys[ix.programIdIndex];
      if (progId === MEMO_PROGRAM_ID || progId === LEGACY_MEMO_PROGRAM_ID) {
        memoProgramId = progId;
        memoText = Buffer.from(ix.data).toString("utf8");
        break;
      }
    }

    // 2. Fallback: extract from program logs if memo came from an inner instruction
    const logs = tx.meta?.logMessages ?? [];
    if (memoText === null) {
      for (const line of logs) {
        const match = line.match(/^Program log: Memo \(len \d+\): "([\s\S]*)"$/);
        if (match && match[1] !== undefined) {
          memoText = match[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
          memoProgramId = MEMO_PROGRAM_ID;
          break;
        }
      }
    }

    let memoJson: Record<string, unknown> | null = null;
    if (memoText) {
      try {
        const parsed = JSON.parse(memoText) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          memoJson = parsed as Record<string, unknown>;
        }
      } catch {
        // Non-JSON plain-text memo is still valid to display
      }
    }

    return NextResponse.json({
      cluster: "devnet",
      found: true,
      confirmed: tx.meta?.err === null,
      txError: tx.meta?.err ?? null,
      signature,
      slot: tx.slot,
      blockTimeUtc: tx.blockTime
        ? new Date(tx.blockTime * 1000).toISOString()
        : null,
      signers,
      memoProgramId,
      memoText,
      memoJson,
      logs: logs.slice(-MAX_SIM_LOG_LINES),
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Failed to fetch Solana devnet transaction";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
