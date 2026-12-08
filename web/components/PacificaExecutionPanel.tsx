"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Circle,
  Droplets,
  ExternalLink,
  RefreshCw,
  Send,
  ShieldAlert,
  Wallet,
  XCircle,
} from "lucide-react";
import type { RiskResponse, TradeSide } from "@/lib/types";
import {
  PACIFICA_TESTNET_DEPOSIT_URL,
  PACIFICA_TESTNET_FAUCET_URL,
  PACIFICA_TESTNET_USDP_MINT,
  PacificaApiError,
  PacificaTestnetClient,
  computePacificaOrderSize,
  floorToStep,
  limitOrderData,
  limitPriceNearMark,
  marketOrderData,
  onboardingSteps,
  signRequest,
  toPacificaSide,
  type PacificaAccountInfo,
  type PacificaMarket,
  type PacificaOpenOrder,
  type PacificaOperationType,
  type PacificaOrderEvent,
  type PacificaPosition,
  type PacificaPrice,
  type PacificaSide,
} from "@/lib/pacifica";

/** How far through the mark a LIMIT order is priced (thin testnet book). */
const LIMIT_OFFSET_PCT = 0.5;
/** Max slippage for MARKET orders, in percent. */
const MARKET_SLIPPAGE_PCT = "0.5";
const PRICE_POLL_MS = 10_000;
/** While the wallet has no Pacifica account yet, re-check onboarding this often. */
const ONBOARDING_POLL_MS = 10_000;
const ORDER_POLL_MS = 3_000;
const ORDER_POLL_MAX = 20;

type OrderMode = "limit" | "market";

interface PacificaExecutionPanelProps {
  blocked: boolean;
  blockedReasons: string[];
  symbol: string;
  side: TradeSide;
  /** `size_base` from /api/risk (null while stale or missing). */
  suggestedBaseSize: number | null;
  leverage?: number;
  /** Venue the /api/risk numbers were computed for (Pacifica has its own leverage/maintenance rules). */
  riskVenue?: string;
  /** Re-run /api/risk; `entry` overrides the form entry with the actual order price. */
  onRecheckRisk: (overrides?: { entry?: number }) => Promise<RiskResponse | null>;
}

interface LastOrder {
  orderId: number;
  description: string;
  events: PacificaOrderEvent[];
}

function describeError(err: unknown): string {
  if (err instanceof PacificaApiError) {
    if (err.isNotRegistered) {
      return "Pacifica testnet says this wallet has no account yet. Mint test USDP on the faucet and make a first deposit, then try again.";
    }
    return `Pacifica testnet rejected the request (HTTP ${err.status}): ${err.message}`;
  }
  if (err instanceof Error) {
    if (/reject|declin|denied/i.test(err.message)) {
      return "Signature request was rejected in the wallet. Nothing was sent.";
    }
    return err.message;
  }
  return String(err);
}

function fmtNum(value: string | number | null | undefined, digits = 2): string {
  const n = typeof value === "string" ? Number(value) : value;
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function newClientOrderId(): string {
  return crypto.randomUUID();
}

export function PacificaExecutionPanel({
  blocked,
  blockedReasons,
  symbol,
  side,
  suggestedBaseSize,
  leverage,
  riskVenue,
  onRecheckRisk,
}: PacificaExecutionPanelProps) {
  const { publicKey, connected, signMessage } = useWallet();
  const { connection } = useConnection();
  const client = useMemo(() => new PacificaTestnetClient(), []);
  const account = publicKey?.toBase58() ?? null;
  const cleanSymbol = symbol.trim().toUpperCase();

  const [markets, setMarkets] = useState<PacificaMarket[] | null>(null);
  const [prices, setPrices] = useState<PacificaPrice[] | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);

  const [accountInfo, setAccountInfo] = useState<PacificaAccountInfo | null>(null);
  const [registered, setRegistered] = useState<boolean | null>(null);
  const [positions, setPositions] = useState<PacificaPosition[]>([]);
  const [openOrders, setOpenOrders] = useState<PacificaOpenOrder[]>([]);
  const [accountLoading, setAccountLoading] = useState(false);
  const [depositPending, setDepositPending] = useState(false);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [usdpBalance, setUsdpBalance] = useState<number | null>(null);
  /** Temporary read problem (network). Shown as a quiet note, never as a red error. */
  const [syncNote, setSyncNote] = useState<string | null>(null);

  const [orderMode, setOrderMode] = useState<OrderMode>("limit");
  const [busy, setBusy] = useState<null | "recheck" | "sign" | "close" | "cancel">(null);
  const [error, setError] = useState<string | null>(null);
  const [lastOrder, setLastOrder] = useState<LastOrder | null>(null);
  const [lastSignedMessage, setLastSignedMessage] = useState<string | null>(null);

  // --- market data (public, no auth) -------------------------------------------
  useEffect(() => {
    let active = true;
    client
      .getMarkets()
      .then((m) => active && setMarkets(m))
      .catch((err) => active && setMarketError(describeError(err)));
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const p = await client.getPrices();
        if (!active) return;
        setPrices(p);
        setMarketError(null);
      } catch (err) {
        if (active) setMarketError(describeError(err));
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), PRICE_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [client]);

  const market = useMemo(
    () => markets?.find((m) => m.symbol === cleanSymbol) ?? null,
    [markets, cleanSymbol]
  );
  const price = useMemo(
    () => prices?.find((p) => p.symbol === cleanSymbol) ?? null,
    [prices, cleanSymbol]
  );
  const markPrice = price ? Number(price.mark) : null;

  // --- account readiness ----------------------------------------------------------
  /** Devnet SOL and mock USDP in the wallet (read-only RPC reads). */
  const refreshWalletBalances = useCallback(async () => {
    if (!publicKey) {
      setSolBalance(null);
      setUsdpBalance(null);
      return;
    }
    try {
      setSolBalance((await connection.getBalance(publicKey)) / LAMPORTS_PER_SOL);
    } catch {
      setSolBalance(null);
    }
    try {
      const res = await connection.getParsedTokenAccountsByOwner(publicKey, {
        mint: new PublicKey(PACIFICA_TESTNET_USDP_MINT),
      });
      const total = res.value.reduce((sum, acc) => {
        const ui = (acc.account.data.parsed as { info?: { tokenAmount?: { uiAmount?: number | null } } })
          .info?.tokenAmount?.uiAmount;
        return sum + (ui ?? 0);
      }, 0);
      setUsdpBalance(total);
    } catch {
      setUsdpBalance(null);
    }
  }, [connection, publicKey]);

  const refreshAccount = useCallback(async () => {
    if (!account) {
      setAccountInfo(null);
      setRegistered(null);
      setDepositPending(false);
      setPositions([]);
      setOpenOrders([]);
      return;
    }
    setAccountLoading(true);
    try {
      // No account before the first deposit is an expected onboarding state, not an error.
      const { info, depositPending: pending } = await client.getAccountIfRegistered(account);
      setAccountInfo(info);
      setRegistered(info !== null);
      setDepositPending(pending);
      setSyncNote(null);
      if (info) {
        const [pos, orders] = await Promise.all([
          client.getPositions(account).catch(() => [] as PacificaPosition[]),
          client.getOpenOrders(account).catch(() => [] as PacificaOpenOrder[]),
        ]);
        setPositions(pos ?? []);
        setOpenOrders(orders ?? []);
      } else {
        setPositions([]);
        setOpenOrders([]);
      }
    } catch {
      setSyncNote("Could not reach the Pacifica testnet API just now; retrying.");
    } finally {
      setAccountLoading(false);
    }
  }, [account, client]);

  useEffect(() => {
    void refreshAccount();
    void refreshWalletBalances();
  }, [refreshAccount, refreshWalletBalances]);

  // Onboarding: poll every 10 s until the Pacifica account appears.
  useEffect(() => {
    if (!account || registered === true) return;
    const timer = window.setInterval(() => {
      void refreshAccount();
      void refreshWalletBalances();
    }, ONBOARDING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [account, registered, refreshAccount, refreshWalletBalances]);

  const steps = onboardingSteps({
    solBalance,
    usdpBalance,
    deposited: registered,
    depositPending,
  });
  const onboarding = connected && registered !== true;

  // --- poll the last order's status, then positions ------------------------------
  useEffect(() => {
    if (!lastOrder) return;
    let count = 0;
    const timer = window.setInterval(async () => {
      count++;
      try {
        const events = await client.getOrderHistory(lastOrder.orderId);
        setLastOrder((prev) =>
          prev && prev.orderId === lastOrder.orderId ? { ...prev, events } : prev
        );
        const done = events.some((e) =>
          ["filled", "cancelled", "rejected"].includes(e.order_status)
        );
        if (done || count >= ORDER_POLL_MAX) {
          window.clearInterval(timer);
          void refreshAccount();
        }
      } catch {
        if (count >= ORDER_POLL_MAX) window.clearInterval(timer);
      }
    }, ORDER_POLL_MS);
    return () => window.clearInterval(timer);
    // Only restart when a new order id arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastOrder?.orderId, client, refreshAccount]);

  // --- sizing -----------------------------------------------------------------------
  const pacSide: PacificaSide = toPacificaSide(side);
  const availableUsd = accountInfo ? Number(accountInfo.available_to_spend) : null;
  const sized = computePacificaOrderSize({
    sizeBase: suggestedBaseSize,
    markPrice,
    market,
    availableToSpendUsd: availableUsd,
    leverage: leverage ?? null,
  });
  const limitPrice =
    market && markPrice
      ? limitPriceNearMark(pacSide, markPrice, market.tick_size, LIMIT_OFFSET_PCT)
      : null;

  const symbolPosition = positions.find((p) => p.symbol === cleanSymbol) ?? null;
  const symbolOrders = openOrders.filter((o) => o.symbol === cleanSymbol);

  const disableReasons: string[] = [];
  const riskBlocked = blocked;
  if (blocked) disableReasons.push(...blockedReasons);
  if (marketError) disableReasons.push(marketError);
  if (markets && !market) disableReasons.push(`${cleanSymbol} is not listed on Pacifica testnet.`);
  if (riskVenue && riskVenue !== "pacifica") {
    disableReasons.push(`Risk checks used ${riskVenue} rules; switch the risk venue to Pacifica.`);
  }
  if (market && leverage !== undefined && leverage > market.max_leverage) {
    disableReasons.push(
      `Leverage ${leverage}x is above the Pacifica testnet max for ${cleanSymbol} (${market.max_leverage}x).`
    );
  }
  disableReasons.push(...sized.problems.filter((p) => !disableReasons.includes(p)));
  if (!connected) disableReasons.push("Connect a Solana wallet.");
  else if (!signMessage) disableReasons.push("This wallet cannot sign messages (signMessage).");
  else if (registered !== true) disableReasons.push("Finish the setup checklist above (deposit on Pacifica testnet).");
  const canExecute = disableReasons.length === 0 && registered === true && busy === null;

  // --- signing helper ------------------------------------------------------------------
  const signAndSend = useCallback(
    async (
      type: PacificaOperationType,
      data: Parameters<typeof signRequest>[0]["data"]
    ) => {
      if (!account || !signMessage) throw new Error("Wallet not ready to sign.");
      const { body, message } = await signRequest({
        account,
        type,
        data,
        signer: signMessage,
      });
      setLastSignedMessage(message);
      if (type === "create_order") return client.createLimitOrder(body);
      if (type === "create_market_order") return client.createMarketOrder(body);
      return client.cancelOrder(body);
    },
    [account, client, signMessage]
  );

  // --- actions --------------------------------------------------------------------------
  const execute = async () => {
    if (!canExecute || !market) return;
    setError(null);
    setBusy("recheck");
    try {
      // 1. The actual order price: the limit price near the fresh mark, or the mark itself.
      const freshPrices = await client.getPrices();
      setPrices(freshPrices);
      const freshMark = Number(freshPrices.find((p) => p.symbol === cleanSymbol)?.mark);
      if (!Number.isFinite(freshMark) || freshMark <= 0) {
        setError(`No Pacifica testnet mark price for ${cleanSymbol}. Nothing was signed.`);
        return;
      }
      const limitPx = limitPriceNearMark(pacSide, freshMark, market.tick_size, LIMIT_OFFSET_PCT);
      const orderPrice = orderMode === "limit" ? Number(limitPx) : freshMark;

      // 2. Re-check the risk guardrails with entry = that order price, so the size and the
      //    2 % rule use the real distance to the stop (not a stale form entry).
      const latest = await onRecheckRisk({ entry: orderPrice });
      if (!latest) {
        setError(
          `Pre-sign /api/risk re-check at the order price ${orderPrice} failed (is the stop still on the right side?). Nothing was signed.`
        );
        return;
      }
      if (latest.blocked) {
        const hard = (latest.checks ?? [])
          .filter((c) => !c.ok && c.hard !== false && !c.info)
          .map((c) => c.message);
        setError(
          `Blocked on pre-sign /api/risk re-check at the order price ${orderPrice}: ${hard.join(" · ") || "a hard guardrail failed."}`
        );
        return;
      }
      const fresh = computePacificaOrderSize({
        sizeBase: latest.size_base,
        markPrice: freshMark,
        market,
        availableToSpendUsd: availableUsd,
        leverage: leverage ?? null,
      });
      if (fresh.problems.length > 0) {
        setError(`Order not sent: ${fresh.problems.join(" · ")}`);
        return;
      }

      setBusy("sign");
      const clientOrderId = newClientOrderId();
      let description: string;
      let result: unknown;
      if (orderMode === "limit") {
        const px = limitPx;
        description = `LIMIT ${pacSide === "bid" ? "BUY" : "SELL"} ${fresh.amount} ${cleanSymbol} @ ${px}`;
        result = await signAndSend(
          "create_order",
          limitOrderData({
            symbol: cleanSymbol,
            side: pacSide,
            amount: fresh.amount,
            price: px,
            reduceOnly: false,
            clientOrderId,
          })
        );
      } else {
        description = `MARKET ${pacSide === "bid" ? "BUY" : "SELL"} ${fresh.amount} ${cleanSymbol} (max slippage ${MARKET_SLIPPAGE_PCT}%)`;
        result = await signAndSend(
          "create_market_order",
          marketOrderData({
            symbol: cleanSymbol,
            side: pacSide,
            amount: fresh.amount,
            slippagePercent: MARKET_SLIPPAGE_PCT,
            reduceOnly: false,
            clientOrderId,
          })
        );
      }
      const orderId = (result as { order_id?: number } | null)?.order_id;
      if (typeof orderId === "number") {
        setLastOrder({ orderId, description, events: [] });
      }
      void refreshAccount();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const closePosition = async () => {
    if (!symbolPosition || !market || busy) return;
    setError(null);
    setBusy("close");
    try {
      const closeSide: PacificaSide = symbolPosition.side === "bid" ? "ask" : "bid";
      const amount = floorToStep(Number(symbolPosition.amount), market.lot_size);
      const clientOrderId = newClientOrderId();
      let result: unknown;
      let description: string;
      if (orderMode === "limit" && markPrice) {
        const px = limitPriceNearMark(closeSide, markPrice, market.tick_size, LIMIT_OFFSET_PCT);
        description = `Close (reduce-only LIMIT) ${amount} ${cleanSymbol} @ ${px}`;
        result = await signAndSend(
          "create_order",
          limitOrderData({
            symbol: cleanSymbol,
            side: closeSide,
            amount,
            price: px,
            reduceOnly: true,
            clientOrderId,
          })
        );
      } else {
        description = `Close (reduce-only MARKET) ${amount} ${cleanSymbol}`;
        result = await signAndSend(
          "create_market_order",
          marketOrderData({
            symbol: cleanSymbol,
            side: closeSide,
            amount,
            slippagePercent: MARKET_SLIPPAGE_PCT,
            reduceOnly: true,
            clientOrderId,
          })
        );
      }
      const orderId = (result as { order_id?: number } | null)?.order_id;
      if (typeof orderId === "number") {
        setLastOrder({ orderId, description, events: [] });
      }
      void refreshAccount();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const cancelOrder = async (order: PacificaOpenOrder) => {
    if (busy) return;
    setError(null);
    setBusy("cancel");
    try {
      await signAndSend("cancel_order", {
        symbol: order.symbol,
        order_id: order.order_id,
      });
      void refreshAccount();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  };

  const latestEvent = lastOrder?.events[0] ?? null;

  // --- render -----------------------------------------------------------------------------
  return (
    <section className="pt-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-serif text-xl font-normal text-[var(--text-primary)]">
              Execute on Pacifica Testnet
            </h2>
            <span className="pt-pill border border-[var(--accent-border)] text-[var(--accent)]">
              [ Testnet · Solana Devnet ]
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Pacifica is a Solana perp DEX. Each order is a JSON message signed by your wallet
            (<code className="font-mono text-[var(--text-body)]">signMessage</code>) and sent
            straight to the Pacifica testnet API. No key ever reaches our server. Test funds only.
          </p>
        </div>
        {connected && (
          <button
            type="button"
            onClick={() => void refreshAccount()}
            disabled={accountLoading}
            className="pt-btn-ghost px-2.5 py-1.5 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${accountLoading ? "animate-spin" : ""}`} />
            <span>Sync account</span>
          </button>
        )}
      </div>

      {/* Readiness */}
      <div className="mt-4 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs">
        <div className="flex items-center gap-1.5 font-medium uppercase tracking-[0.12em] text-[var(--text-primary)]">
          <Wallet className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>Readiness</span>
        </div>
        <ul className="mt-2.5 space-y-1.5 text-[var(--text-body)]">
          <ReadyRow ok={connected} label={connected ? `Wallet ${account?.slice(0, 4)}…${account?.slice(-4)}` : "Wallet not connected (use the button at the top)"} />
          {registered === true && (
            <ReadyRow
              ok
              label={`Pacifica testnet account active · balance $${fmtNum(accountInfo?.balance)} · available $${fmtNum(accountInfo?.available_to_spend)}`}
            />
          )}
          <ReadyRow
            ok={Boolean(market && price)}
            pending={!markets && !marketError}
            label={
              market && price
                ? `${cleanSymbol} listed · mark ${fmtNum(price.mark, 6)} · lot ${market.lot_size} · min $${market.min_order_size} · max ${market.max_leverage}x`
                : `${cleanSymbol || "Symbol"} market on Pacifica testnet`
            }
          />
        </ul>
        {onboarding && (
          <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5 text-[var(--text-secondary)]">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <Droplets className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Set up your Pacifica testnet account (one time)</span>
            </div>
            <ol className="mt-2 space-y-2">
              {steps.map((step, i) => (
                <li key={step.id} className="flex items-start gap-2">
                  {step.done === null ? (
                    <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-muted)]" />
                  ) : step.done ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--profit-text)]" />
                  ) : (
                    <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  )}
                  <div>
                    <div className="text-[var(--text-body)]">
                      {i + 1}. {step.label}{" "}
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">· {step.detail}</span>
                    </div>
                    {step.id === "devnet_sol" && step.done === false && (
                      <a href="https://faucet.solana.com/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] hover:underline">
                        Get devnet SOL <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {step.id === "usdp_in_wallet" && step.done === false && (
                      <a href={PACIFICA_TESTNET_FAUCET_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] hover:underline">
                        Mint mock USDP on the Pacifica testnet faucet <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {step.id === "deposited" && step.done !== true && (
                      <a href={PACIFICA_TESTNET_DEPOSIT_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] hover:underline">
                        Deposit USDP on Pacifica testnet (Deposit button, top right) <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-2 text-[11px] text-[var(--text-muted)]">
              This box checks again every 10 seconds and unlocks Execute once the deposit is credited.
            </p>
          </div>
        )}
        {syncNote && (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">{syncNote}</p>
        )}
      </div>

      {/* Positions + open orders */}
      {registered && (positions.length > 0 || openOrders.length > 0) && (
        <div className="mt-3 border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
          <div className="uppercase tracking-[0.1em] text-[var(--text-muted)]">Open positions</div>
          {positions.length === 0 ? (
            <p className="mt-1 text-[var(--text-secondary)]">None.</p>
          ) : (
            <ul className="mt-1.5 divide-y divide-[var(--border-subtle)] font-mono text-[11px] tabular-nums">
              {positions.map((p) => (
                <li key={p.symbol} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span className="font-semibold text-[var(--text-primary)]">{p.symbol}</span>
                  <span className={p.side === "bid" ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"}>
                    {p.side === "bid" ? "LONG" : "SHORT"} {p.amount}
                  </span>
                  <span className="text-[var(--text-secondary)]">entry {fmtNum(p.entry_price, 6)}</span>
                  <span className="text-[var(--text-secondary)]">liq {p.liquidation_price ? fmtNum(p.liquidation_price, 6) : "—"}</span>
                </li>
              ))}
            </ul>
          )}
          {symbolOrders.length > 0 && (
            <>
              <div className="mt-2.5 uppercase tracking-[0.1em] text-[var(--text-muted)]">Open {cleanSymbol} orders</div>
              <ul className="mt-1.5 divide-y divide-[var(--border-subtle)] font-mono text-[11px] tabular-nums">
                {symbolOrders.map((o) => (
                  <li key={o.order_id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                    <span>#{o.order_id}</span>
                    <span>{o.side === "bid" ? "BUY" : "SELL"} {o.initial_amount} @ {o.price}</span>
                    <span className="text-[var(--text-secondary)]">filled {o.filled_amount}</span>
                    <button type="button" onClick={() => void cancelOrder(o)} disabled={busy !== null} className="pt-btn-ghost px-2 py-1 text-[11px]">
                      <XCircle className="h-3 w-3" /> Cancel
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {/* Order summary */}
      <div className="mt-3 border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium uppercase tracking-[0.12em] text-[var(--text-primary)]">
            2. Order summary
          </span>
          <div role="radiogroup" aria-label="Order type" className="flex gap-1">
            {(["limit", "market"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={orderMode === mode}
                onClick={() => setOrderMode(mode)}
                className={`px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.08em] ${
                  orderMode === mode ? "pt-btn-primary" : "pt-btn-ghost"
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-px border border-[var(--border-subtle)] bg-[var(--border-subtle)] font-mono tabular-nums sm:grid-cols-4">
          <Cell label="Side" value={pacSide === "bid" ? "BUY (long)" : "SELL (short)"} />
          <Cell label={`Size (${cleanSymbol})`} value={sized.amountNumber > 0 ? sized.amount : "—"} />
          <Cell label="Value" value={sized.notionalUsd > 0 ? `$${fmtNum(sized.notionalUsd)}` : "—"} />
          <Cell
            label={orderMode === "limit" ? `Limit (mark ±${LIMIT_OFFSET_PCT}%)` : "Max slippage"}
            value={orderMode === "limit" ? (limitPrice ?? "—") : `${MARKET_SLIPPAGE_PCT}%`}
          />
        </div>
        <p className="mt-2 leading-relaxed text-[var(--text-secondary)]">
          Size comes from <code className="font-mono">/api/risk</code> size_base (re-run at the
          actual order price right before signing), rounded down to the
          Pacifica lot size{sized.cappedByMargin ? " and capped by your available margin × leverage" : ""}.
          {orderMode === "limit"
            ? " A LIMIT priced slightly through the mark fills on the thin testnet book but never at a worse price."
            : " MARKET orders can fill far from the mark on a thin testnet book."}
        </p>

        <button
          type="button"
          onClick={() => void execute()}
          disabled={!canExecute}
          className="pt-btn-primary mt-3 w-full justify-center px-4 py-2.5 text-sm disabled:cursor-not-allowed"
        >
          {blocked ? (
            <>
              <Ban className="h-4 w-4 shrink-0" />
              <span>Blocked by risk guardrails</span>
            </>
          ) : busy === "recheck" ? (
            <>
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
              <span>Re-checking /api/risk…</span>
            </>
          ) : busy === "sign" ? (
            <>
              <Send className="h-4 w-4 shrink-0" />
              <span>Sign the order in your wallet…</span>
            </>
          ) : (
            <>
              <Send className="h-4 w-4 shrink-0" />
              <span>
                3. Sign &amp; execute {orderMode.toUpperCase()} {pacSide === "bid" ? "BUY" : "SELL"}{" "}
                {sized.amountNumber > 0 ? sized.amount : ""} {cleanSymbol} on Pacifica testnet
              </span>
            </>
          )}
        </button>

        {!canExecute && busy === null && disableReasons.length > 0 && (
          <div
            role="status"
            className={`mt-2.5 border px-3.5 py-2.5 leading-relaxed ${
              riskBlocked
                ? "border-[var(--loss-border)] bg-[var(--loss-bg)] text-[var(--loss-text)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            <strong>{riskBlocked ? "Why it's blocked:" : "Before you can execute:"}</strong>{" "}
            {disableReasons.join(" · ")}
          </div>
        )}

        {symbolPosition && (
          <button
            type="button"
            onClick={() => void closePosition()}
            disabled={busy !== null || !signMessage}
            className="pt-btn-outline mt-2.5 w-full justify-center px-4 py-2 text-xs"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>
              Close {cleanSymbol} position ({symbolPosition.amount}, reduce-only {orderMode})
            </span>
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-3 flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}

      {lastOrder && (
        <div className="mt-3 border border-[var(--profit-border)] bg-[var(--profit-bg)] p-3.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--profit-text)]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>Accepted by Pacifica testnet: order #{lastOrder.orderId}</span>
          </div>
          <p className="mt-1 text-[var(--text-body)]">{lastOrder.description}</p>
          <p className="mt-1 font-mono text-[11px] text-[var(--text-secondary)]">
            {latestEvent
              ? `status ${latestEvent.order_status} · filled ${latestEvent.filled_amount}/${latestEvent.initial_amount} · ${new Date(latestEvent.created_at).toISOString()}`
              : "Waiting for order status…"}
          </p>
        </div>
      )}

      {lastSignedMessage && (
        <details className="mt-3 text-[11px] text-[var(--text-muted)]">
          <summary className="cursor-pointer">Last message signed by your wallet</summary>
          <pre className="pt-scroll mt-1.5 overflow-x-auto border border-[var(--border-subtle)] bg-[var(--bg-void)] p-2.5 font-mono text-[10px] text-[var(--text-secondary)]">
            {lastSignedMessage}
          </pre>
        </details>
      )}

      <p className="mt-3 border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)]">
        Prices, funding and account data on this panel come from the Pacifica testnet API (not
        CoinGecko).
      </p>
    </section>
  );
}

function ReadyRow({ ok, pending = false, label }: { ok: boolean; pending?: boolean; label: string }) {
  return (
    <li className="flex items-start gap-1.5">
      {pending ? (
        <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-muted)]" />
      ) : ok ? (
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--profit-text)]" />
      ) : (
        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--loss-text)]" />
      )}
      <span>{label}</span>
    </li>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-[var(--bg-surface)] p-2.5">
      <div className="font-sans text-[10px] uppercase tracking-[0.1em] text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 font-semibold text-[var(--text-primary)]">{value}</div>
    </div>
  );
}
