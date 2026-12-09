# PRODUCT.md — PerpTail

> Written by `impeccable init` from the owner's brief (no interview possible in a dispatched worker run).
> Everything below is taken from the brief, `docs/SPEC.md` and `docs/DESIGN.md`. Items marked *(assumption)* are inferred.

## Platform
web (Next.js App Router, desktop-first, must work at 390 px).

## Users
- Crypto perpetual-futures traders, many of them **beginners**. They want to know: *is this signal real, what is the risk, can I trade it safely?*
- Hackathon judges (Superteam × CoinGecko "Long Tail", Trading track): spend about **3 minutes**; judging lens = "are the numbers right, and is the risk handled?" *(from SPEC)*.
- The owner is learning to code, and is Vietnamese; the preview adds EN / VI / 中文.

## What it does
Audits perp trade signals with CoinGecko data (real R after fees, funding, liquidation) and lets users sign on Solana devnet / Pacifica testnet only when a risk guardrail passes.
Pages: `/arena` (5 autonomous agents, guardrail ON vs OFF, forward live + 30-day backtest, proofs, inspector), `/monitor`, `/audit`, `/analyzer`, `/trade`.

## Hard constraints (from AGENTS.md / SPEC)
- No fabricated numbers; every number computed from runtime data or documented files.
- Every screen with CoinGecko data carries "Data provided by CoinGecko" + link (and GeckoTerminal when on-chain).
- Devnet / testnet only. Never mainnet, never real funds.
- Small-sample (n < 30) warning must stay visible. Data values and token names are never translated.

## Brand / voice
"Editorial terminal": dark, signal lime `#c5ff4a`, muted red `#ff5d5d`, PT Serif / Inter Tight / JetBrains Mono (see `docs/DESIGN.md`). Identity is kept; execution is being fixed.

## Owner feedback driving this work
"Hard to read and cluttered": too many bracketed mono labels, boxes and borders, long paragraphs, equal weight everywhere, huge repetitive feed cards, key numbers do not stand out.

## Open decisions
- Gecko mascot avatars for the 5 agents (owner will supply; the preview reserves a slot).
