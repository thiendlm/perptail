/**
 * Offline unit tests for lib/pacifica.ts (run with `npm test`, Node's built-in test runner).
 * No network: signing uses a fixed THROWAWAY Ed25519 key (seed = bytes 1..32, never funded).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PACIFICA_TESTNET_REST_URL,
  PACIFICA_TESTNET_WS_URL,
  PacificaApiError,
  PacificaTestnetClient,
  base58Encode,
  buildCanonicalMessage,
  computePacificaOrderSize,
  floorToStep,
  limitOrderData,
  limitPriceNearMark,
  marketOrderData,
  onboardingSteps,
  signRequest,
  sortJsonKeys,
  type PacificaMarket,
} from "./pacifica.ts";

const here = dirname(fileURLToPath(import.meta.url));

// --- fixed throwaway key -----------------------------------------------------
const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
// PKCS#8 DER prefix for a raw Ed25519 seed.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const privateKey = createPrivateKey({
  key: Buffer.concat([PKCS8_PREFIX, Buffer.from(SEED)]),
  format: "der",
  type: "pkcs8",
});
const publicKey = createPublicKey(privateKey);
const publicKeyBytes = Buffer.from(
  publicKey.export({ format: "jwk" }).x as string,
  "base64url"
);
const ACCOUNT = base58Encode(publicKeyBytes);
const signer = async (msg: Uint8Array) =>
  new Uint8Array(sign(null, Buffer.from(msg), privateKey));

const SOL_MARKET: PacificaMarket = {
  symbol: "SOL",
  tick_size: "0.01",
  lot_size: "0.01",
  min_order_size: "10",
  max_order_size: "1000000",
  max_leverage: 20,
  funding_rate: "0.0000125",
  next_funding_rate: "0.0000125",
};

// --- canonical JSON ------------------------------------------------------------
test("sortJsonKeys sorts nested objects and keeps array order", () => {
  const sorted = sortJsonKeys({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } });
  assert.equal(JSON.stringify(sorted), '{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}');
});

test("buildCanonicalMessage matches Pacifica's documented format", () => {
  const msg = buildCanonicalMessage(
    "create_order",
    limitOrderData({
      symbol: "BTC",
      price: "100000",
      amount: "0.1",
      side: "bid",
      reduceOnly: false,
      clientOrderId: "12345678-1234-1234-1234-123456789abc",
    }),
    1748970123456,
    5000
  );
  assert.equal(
    msg,
    '{"data":{"amount":"0.1","client_order_id":"12345678-1234-1234-1234-123456789abc",' +
      '"price":"100000","reduce_only":false,"side":"bid","symbol":"BTC","tif":"GTC"},' +
      '"expiry_window":5000,"timestamp":1748970123456,"type":"create_order"}'
  );
});

// --- base58 --------------------------------------------------------------------
test("base58Encode matches known vectors", () => {
  assert.equal(base58Encode(new TextEncoder().encode("Hello World!")), "2NEpo7TZRRrLZSi2U");
  assert.equal(base58Encode(new Uint8Array([0, 0, 1])), "112");
  assert.equal(base58Encode(new Uint8Array(32)), "11111111111111111111111111111111");
});

// --- signing -------------------------------------------------------------------
test("signRequest builds a flat body whose signature verifies", async () => {
  const data = marketOrderData({
    symbol: "SOL",
    side: "bid",
    amount: "0.2",
    slippagePercent: "0.5",
    reduceOnly: false,
    clientOrderId: "00000000-0000-4000-8000-000000000001",
  });
  const { body, message } = await signRequest({
    account: ACCOUNT,
    type: "create_market_order",
    data,
    signer,
    timestamp: 1796708700615,
  });

  assert.equal(body.account, ACCOUNT);
  assert.equal(body.timestamp, 1796708700615);
  assert.equal(body.expiry_window, 30000);
  assert.equal(body.symbol, "SOL");
  assert.equal(body.slippage_percent, "0.5");
  assert.equal(
    message,
    '{"data":{"amount":"0.2","client_order_id":"00000000-0000-4000-8000-000000000001",' +
      '"reduce_only":false,"side":"bid","slippage_percent":"0.5","symbol":"SOL"},' +
      '"expiry_window":30000,"timestamp":1796708700615,"type":"create_market_order"}'
  );

  // Ed25519 is deterministic: same key + message → same signature every run.
  const sigBytes = new Uint8Array(sign(null, Buffer.from(message), privateKey));
  assert.equal(body.signature, base58Encode(sigBytes));
  assert.ok(verify(null, Buffer.from(message), publicKey, Buffer.from(sigBytes)));
  assert.ok(!verify(null, Buffer.from(message + " "), publicKey, Buffer.from(sigBytes)));
});

// --- sizing ----------------------------------------------------------------------
test("floorToStep rounds down to the lot", () => {
  assert.equal(floorToStep(1.239, "0.01"), "1.23");
  assert.equal(floorToStep(0.3, "0.1"), "0.3");
  assert.equal(floorToStep(17.9, "1"), "17");
  assert.equal(floorToStep(-1, "0.01"), "0.00");
});

test("limitPriceNearMark crosses the mark by the offset and rounds to tick", () => {
  assert.equal(limitPriceNearMark("bid", 100, "0.01", 0.5), "100.50");
  assert.equal(limitPriceNearMark("ask", 100, "0.01", 0.5), "99.50");
});

test("computePacificaOrderSize rounds to lot and keeps the risk size", () => {
  const size = computePacificaOrderSize({
    sizeBase: 1.2345,
    markPrice: 60,
    market: SOL_MARKET,
    availableToSpendUsd: 1000,
    leverage: 5,
  });
  assert.equal(size.amount, "1.23");
  assert.equal(size.cappedByMargin, false);
  assert.deepEqual(size.problems, []);
});

test("computePacificaOrderSize caps by available margin x leverage", () => {
  const size = computePacificaOrderSize({
    sizeBase: 10,
    markPrice: 60,
    market: SOL_MARKET,
    availableToSpendUsd: 30,
    leverage: 5,
  });
  assert.equal(size.amount, "2.50");
  assert.equal(size.cappedByMargin, true);
});

test("computePacificaOrderSize flags orders below the $10 minimum", () => {
  const size = computePacificaOrderSize({
    sizeBase: 0.1,
    markPrice: 60,
    market: SOL_MARKET,
    availableToSpendUsd: null,
    leverage: 5,
  });
  assert.equal(size.amount, "0.10");
  assert.equal(size.problems.length, 1);
  assert.match(size.problems[0] ?? "", /minimum/);
});

// --- REST client (fake fetch, no network) -----------------------------------------
test("client unwraps data and raises PacificaApiError on the first-deposit 403", async () => {
  const calls: string[] = [];
  const fakeFetch = async (url: string) => {
    calls.push(url);
    if (url.endsWith("/info/prices")) {
      return new Response(JSON.stringify({ success: true, data: [{ symbol: "SOL", mark: "60" }] }));
    }
    return new Response(
      JSON.stringify({
        success: false,
        data: null,
        error:
          "Invalid account. Account must have registered with platform by completing their first deposit.",
        code: 403,
      }),
      { status: 403 }
    );
  };
  const client = new PacificaTestnetClient(fakeFetch);
  const prices = await client.getPrices();
  assert.equal(prices[0]?.mark, "60");

  const { body } = await signRequest({
    account: ACCOUNT,
    type: "create_order",
    data: limitOrderData({
      symbol: "SOL",
      side: "bid",
      amount: "0.2",
      price: "60.30",
      reduceOnly: false,
      clientOrderId: "00000000-0000-4000-8000-000000000002",
    }),
    signer,
  });
  await assert.rejects(client.createLimitOrder(body), (err: unknown) => {
    assert.ok(err instanceof PacificaApiError);
    assert.equal(err.status, 403);
    assert.ok(err.isNotRegistered);
    return true;
  });
  assert.ok(calls.every((u) => u.startsWith("https://test-api.pacifica.fi/api/v1/")));
});

// --- testnet-only guard -----------------------------------------------------------------
test("signing and order code never reference a Pacifica mainnet host", () => {
  assert.equal(PACIFICA_TESTNET_REST_URL, "https://test-api.pacifica.fi/api/v1");
  assert.equal(PACIFICA_TESTNET_WS_URL, "wss://test-ws.pacifica.fi/ws");

  const files = [
    join(here, "pacifica.ts"),
    join(here, "..", "components", "PacificaExecutionPanel.tsx"),
  ];
  // Any *.pacifica.fi host that is not test-*.pacifica.fi (docs.pacifica.fi is allowed: no orders).
  const mainnetHost = /(?<![\w-])(?!test-)(?!docs\.)[\w-]+\.pacifica\.fi/g;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const hits = source.match(mainnetHost) ?? [];
    assert.deepEqual(hits, [], `${file} references a non-testnet host: ${hits.join(", ")}`);
  }
});

// --- onboarding (no account yet is an expected state) ------------------------------
test("onboardingSteps reflects SOL, USDP and deposit state", () => {
  const [sol, usdp, dep] = onboardingSteps({
    solBalance: 4.9978,
    usdpBalance: 10000,
    deposited: false,
  });
  assert.equal(sol?.done, true);
  assert.equal(usdp?.done, true);
  assert.equal(dep?.done, false);
  assert.match(dep?.detail ?? "", /No deposit yet/);

  const empty = onboardingSteps({ solBalance: 0, usdpBalance: 5, deposited: false });
  assert.deepEqual(empty.map((s) => s.done), [false, false, false]);

  const checking = onboardingSteps({ solBalance: null, usdpBalance: null, deposited: null });
  assert.deepEqual(checking.map((s) => s.done), [null, null, null]);

  // After depositing, the wallet USDP may be below 10 but step 2 is done.
  const after = onboardingSteps({ solBalance: 4, usdpBalance: 0, deposited: true });
  assert.deepEqual(after.map((s) => s.done), [true, true, true]);
});

test("getAccountIfRegistered: no balance history means no /account request (no 404)", async () => {
  const calls: string[] = [];
  const fakeFetch = async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify({ success: true, data: [], has_more: false }));
  };
  const result = await new PacificaTestnetClient(fakeFetch).getAccountIfRegistered(ACCOUNT);
  assert.deepEqual(result, { info: null, depositPending: false });
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? "", /\/account\/balance\/history\?account=/);
});

test("getAccountIfRegistered: deposit seen but account not credited yet is pending", async () => {
  const fakeFetch = async (url: string) =>
    url.includes("/balance/history")
      ? new Response(
          JSON.stringify({
            success: true,
            data: [{ amount: "100", balance: "0", pending_balance: "100", event_type: "deposit", created_at: 1 }],
          })
        )
      : new Response(
          JSON.stringify({ success: false, data: null, error: "Account not found", code: 404 }),
          { status: 404 }
        );
  const result = await new PacificaTestnetClient(fakeFetch).getAccountIfRegistered(ACCOUNT);
  assert.deepEqual(result, { info: null, depositPending: true });
});
