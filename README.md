# PerpTail

**Which perp signal is telling the truth?** PerpTail audits perpetual-futures trade signals with
CoinGecko market data. It shows the real risk (fees, funding, liquidation) and lets you sign the
trade on Solana (**Pacifica testnet** by default; the **Drift devnet** tab shows a stale-oracle
notice) only when the guardrails pass.

Built for the Superteam × CoinGecko **Long Tail** hackathon, track *Trading & Financial Markets*.

- **Live demo:** https://perptail.vercel.app (Arena runs live on Solana devnet; no real funds)
- **Code:** https://github.com/thiendlm/perptail (MIT)
- **Spec:** [docs/SPEC.md](docs/SPEC.md)

## Screenshots

| Arena: guardrail ON vs OFF, live | Guardrail counterfactual (blocked setups replayed) |
|---|---|
| ![Arena](docs/screenshots/arena.png) | ![Counterfactual](docs/screenshots/counterfactual.png) |
| **Monitor: cross-venue funding heatmap** | **Trade: a hard guardrail blocks the order** |
| ![Monitor](docs/screenshots/monitor.png) | ![Trade blocked](docs/screenshots/trade-blocked.png) |

Captured from the live demo on 15 Dec 2026; the Arena numbers keep moving every 15 minutes.

## Features

- **Funding & Basis Monitor**: funding rates, basis and open interest across venues, including the Solana perp venues.
- **Signal Audit**: compares the "claimed" R of a signal list with the real R after partial take-profits, fees, funding and missed entries.
- **Chart Analyzer**: the PerpTail Confluence engine on real candles, together with its own honest track record.
- **Risk & Sizing Guardrail**: position size, liquidation price and funding drag. The Execute button is blocked when a check fails.
- **Solana Token Security**: GeckoTerminal token info (honeypot, mint / freeze authority, GT score, holder concentration) turned into hard blocks and warnings.
- **Execute on Pacifica testnet** (default) or **Drift devnet**: you sign the order in your own Solana wallet.

## How CoinGecko API is used

CoinGecko is the core data source. The web app never calls CoinGecko: it calls our FastAPI
server, which holds the key (`COINGECKO_API_KEY`, Pro root
`https://pro-api.coingecko.com/api/v3`, or the Demo root with `COINGECKO_PLAN=demo`), caches
answers and adds the credits to every response.

| CoinGecko endpoint | Used for | Where (API module → page) |
|---|---|---|
| `GET /ping` | health check | `/api/health` |
| `GET /search` | ticker → CoinGecko coin id (tickers outside the built-in list) | `perptail.coingecko` → all pages |
| `GET /coins/{id}` | `platforms.solana`: the token's Solana mint | `perptail.candles`, `perptail.token_security` → Analyzer, Audit, Trade |
| `GET /coins/{id}/ohlc/range` | 1h / 4h / 1d candles for coins not on Solana | `perptail.candles` → Analyzer, Audit |
| `GET /derivatives` | precise funding rate, price, index, open interest per perp ticker | `perptail.monitor` → Monitor, Trade (funding drag) |
| `GET /derivatives/exchanges/{id}?include_tickers=unexpired` | every perp of Binance, Bybit, OKX, Hyperliquid and the Solana venues **Pacifica** and **GMX v2 (Solana)**: funding, basis, OI, volume | `perptail.monitor` → Monitor, Trade |
| `GET /onchain/networks/solana/tokens/{address}/pools` | most traded live USDC/USDT pool of a Solana token | `perptail.candles` → Analyzer, Audit |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | 1m … 1d OHLCV with volume for SOL and Solana tokens | `perptail.candles` → Analyzer, Audit (1-minute replay) |
| `GET /onchain/networks/solana/tokens/{address}/info` | token security: GT score, verified, mint / freeze authority, honeypot, developer holding, holder distribution | `perptail.token_security` → `/api/token-security`, Trade (risk checks) |
| `GET /onchain/search/pools?network=solana` | fallback mint lookup for a ticker CoinGecko does not list | `perptail.token_security` |

Every number on screen is computed in this repo from those answers (funding APR, basis,
liquidity filter, real vs claimed R, liquidation, funding drag, token checks). The formulas are
in [`api/README.md`](api/README.md#how-the-numbers-are-computed).

Complements, always labelled with their own name and never as CoinGecko: Binance USDT-M public
klines (`source: "binance-fallback"`, for 1m/15m candles of BTC/ETH that CoinGecko does not
have that fine) and funding history; funding intervals from the Binance, Bybit and OKX public
APIs.

## How Solana is used

- **Wallet on devnet.** `@solana/wallet-adapter-react` connects Phantom, Solflare or Backpack
  on Solana **devnet** (`https://api.devnet.solana.com`). Never mainnet, never real funds, no
  seed phrase anywhere.
- **Pacifica testnet orders signed by your wallet.** Pacifica is a Solana perp DEX that is
  listed on CoinGecko (derivatives exchange id `pacifica`). On the Trade page (default tab) the
  order is a compact JSON message with sorted keys (`{data, expiry_window, timestamp, type}`),
  signed in the browser with wallet-adapter `signMessage` (Ed25519, base58) and sent straight to
  the Pacifica **testnet** API (`https://test-api.pacifica.fi`, test funds on Solana devnet). No
  key on our server. Size comes from `/api/risk`, rounded to Pacifica's lot size and $10
  minimum and capped by available margin; a LIMIT order a little through the mark is the
  default (thin testnet book), MARKET is a toggle, and a reduce-only button closes the position.
  `/api/risk` is checked again right before signing and **Execute** stays disabled while it is
  `blocked`. The risk form's venue follows the execution tab, so `/api/risk` uses Pacifica's
  per-market max leverage, maintenance margin (½ initial margin) and funding (see
  [api/README.md](api/README.md)). One-time setup: mint mock USDP on the
  [Pacifica testnet faucet](https://test-app.pacifica.fi/faucet) and deposit at least $10.
  The testnet URLs are hard-coded and a unit test (`web/lib/pacifica.test.ts`) fails if a
  Pacifica mainnet host appears in the signing or order code.
- **Proof-of-Check memos on Solana devnet.** On both **Trade** (risk verdict) and **Audit**
  (Claimed vs Real R summary), `web/app/api/proof` builds an unsigned transaction calling the
  official Solana Memo program (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) with a compact
  JSON summary (< 566 bytes) and the `sha256` digest of the full canonical setup + risk or audit
  payload. Every transaction is pre-simulated before opening the wallet, signed strictly inside
  your wallet, saved locally (with Copy / Download JSON), and verifiable in the built-in
  **Verify** view by re-fetching the devnet signature and recomputing SHA-256.
- **Drift devnet integration.** On the Trade page's second execution tab, `web/app/api/drift`
  uses `@drift-labs/sdk` server side with a public-key-only wallet stub to inspect devnet
  markets, oracle freshness, user collateral, and open positions, and to build and pre-simulate
  **unsigned** transactions (devnet USDC faucet, init account + deposit, perp market order). The
  **Execute** button stays disabled while `/api/risk` says `blocked`, when free collateral is
  insufficient, or when Drift devnet oracles are stale (Drift devnet oracles are currently stale,
  so orders cannot fill on devnet; on mainnet this same flow places the order).
- **Solana perp venues.** The Monitor lists the Solana perp venues **Pacifica** and
  **GMX v2 (Solana)** from CoinGecko derivatives data (`is_solana: true`, highlighted), with a
  liquidity filter so thin markets are shown greyed out instead of driving the headline spread.
- **Solana on-chain candles.** SOL and Solana tokens (JUP, WIF, BONK...) are charted and
  replayed on CoinGecko on-chain (GeckoTerminal) pool OHLCV.
- **Solana token security.** `/api/token-security` and the Trade risk checks read GeckoTerminal
  token info for the token's Solana mint. A honeypot, or a freeze authority on a non-verified
  token, **blocks** the trade; mint authority, GT score < 50, top 10 holders > 50 % or a
  developer holding > 10 % are warnings. Majors without a Solana mint get "not applicable".

## Run locally

Takes about 5 minutes from a fresh clone.

**Prerequisites:** Python 3.12 and [uv](https://docs.astral.sh/uv/getting-started/installation/)
(`curl -LsSf https://astral.sh/uv/install.sh | sh`), Node.js 22 with npm, a CoinGecko API key
([get one](https://www.coingecko.com/en/api); a Pro key by default, or a Demo key with
`COINGECKO_PLAN=demo`), and for the Trade page a Solana wallet extension (Phantom, Solflare or
Backpack).

**1. Key.** Copy the template (`.env.example` and `env.example` are identical) and put your key
in `.env` (git-ignored; keys stay on the API server):

```bash
cp .env.example .env
# edit .env: COINGECKO_API_KEY=your-key   (and COINGECKO_PLAN=demo for a Demo key)
```

**2. API** (terminal 1):

```bash
cd api
uv sync
uv run perptail-api            # http://127.0.0.1:8000
```

Check it: open <http://127.0.0.1:8000/api/health> (`"coingecko": "ok"`) or
<http://127.0.0.1:8000/docs> for every endpoint. Try
<http://127.0.0.1:8000/api/token-security?symbol=JUP>.

**3. Web** (terminal 2):

```bash
cd web
npm install
npm run dev                    # http://localhost:3000, talks to the API on :8000
```

Open <http://localhost:3000>: **Monitor** (funding across venues), **Audit** (claimed vs real
R, preloaded case studies), **Analyzer** (chart + PerpTail Confluence), **Trade** (risk checks,
**Pacifica testnet** default, and **Drift devnet** tab with stale-oracle notice). No key at
hand? `NEXT_PUBLIC_USE_FIXTURES=1 npm run dev` runs the web app on demo fixtures (a "DEMO
FIXTURE" ribbon is shown).

**4. Pacifica testnet trade (default, optional).** Connect Phantom, Solflare or Backpack on
Solana **Devnet**, mint mock USDP at the
[Pacifica testnet faucet](https://test-app.pacifica.fi/faucet), deposit at least $10, and
follow the onboarding steps on the Trade page. The second execution tab inspects **Drift
devnet** (currently gated with a stale-oracle notice because Drift devnet oracles are stale).

**5. Arena AI gate (optional).** Guarded Arena agents can run a grounded AI persona check
(`perptail.arena.rationale`) before the hard risk guardrail. It uses **Google Gemini's free API
tier by default** when `GEMINI_API_KEY` is set in `.env` (auto-picking the newest Flash model
that supports `generateContent` via `ListModels`, or an explicit `ARENA_LLM_MODEL`; falls back
to Anthropic when only `ANTHROPIC_API_KEY` is set). The AI gate is completely optional: without
a key — or on any timeout, HTTP 429, schema error, or ungrounded number — it falls back to a
deterministic snapshot-grounded approval and respects free-tier limits (at most 1 call per agent
per cycle, `ARENA_LLM_MAX_CALLS_PER_CYCLE` default 10, and rest-of-cycle fallback on 429).
**Only public market numbers** from the CoinGecko / GeckoTerminal / candle snapshot are sent to
the model (no keys, wallet addresses, or private user data).

**6. Arena devnet memo burner keypair (optional).** To let the Arena write Solana devnet Memo
proofs without touching any personal wallet, generate a burner keypair **outside** the repo and
fund it with test SOL at [faucet.solana.com](https://faucet.solana.com):

```bash
cd api
uv run perptail-arena-keygen --out ~/.config/perptail/arena-devnet.json   # chmod 600, prints pubkey only
# set ARENA_DEVNET_KEYPAIR=~/.config/perptail/arena-devnet.json in .env, fund pubkey on devnet, then:
uv run perptail-arena-memo-test
```

### Arena commands

Run from `api/` (`uv run <command>`). Set `ARENA_DB` or pass `--db` to pick the SQLite store.

| Command | What it does |
|---|---|
| `perptail-arena-daemon` | Forward trading daemon. `--shadow-live` (default) posts real setups on live CoinGecko data and tracks them; `--dry-run [--fixtures dir]` only lists the setups (offline with recorded 1m candles), writes nothing. `--once` runs one cycle. |
| `perptail-arena-backtest` | 30-day backtest of every agent with the same simulator and decision function (`--days`, `--symbols`, `--json`). |
| `perptail-arena-markout-backfill` | Fills the 15m / 1h / 4h markouts of older rows (`--dry-run` to preview). |
| `perptail-arena-counterfactual-backfill` | Simulates forward `BLOCKED` setups on 1m candles and writes `meta.counterfactual` (`--dry-run` to preview). |
| `perptail-arena-export-snapshot` | Exports the store as a recorded snapshot to `docs/data/arena-snapshot.json` and `web/fixtures/arena.json` (same shapes as the API, `snapshot_mode: "recorded_snapshot"`). Refuses to write if a key, local path or keypair is found. |

**Checks** (what CI runs):

```bash
cd api && uv run ruff check . && uv run pytest -q          # offline, recorded fixtures
cd web && npm test && npm run lint && npm run typecheck && npm run build
```

## Quant methodology

1. **1-minute worst-case execution.** Every trade is replayed candle by candle on 1m data: maker/taker fees,
   historical funding payments, partial take-profits, limit-order expiry, and when a take-profit and the
   stop sit in the same candle the **stop is assumed to hit first** (worst case).
2. **Post-trade markout + adverse selection.** Entry quality is measured independently of TP/SL: the price
   15m / 1h / 4h after the fill, in R (`sign * (open - entry) / |entry - stop|`). Adverse selection = share
   of trades whose 1h markout is negative. Backtest, 30 days, snapshot of 2026-12-09 (UTC, from the Arena
   API on a copy of the store):

   | Agent | Trades | Net R | Markout 1h (R) | Markout 4h (R) | Adverse selection 1h |
   |---|---:|---:|---:|---:|---:|
   | Confluence Baseline | 462 | -20.42 | -0.011 | -0.088 | 51.2 % |
   | Confluence HTF + AI | 325 | -14.82 | -0.002 | -0.060 | 52.9 % |
   | Limit-Zone Pullback (Raw) | 285 | -7.01 | +0.150 | +0.127 | 36.6 % |
   | Limit-Zone + Regime | 145 | +13.91 | +0.211 | +0.202 | 35.1 % |
   | Funding & Long-Tail Native | 61 | -23.68 | -0.326 | -0.302 | 60.7 % |

   Honest reading: only the limit-zone + regime agent has a positive net R; the others lose after costs.
3. **Simulation = shadow-live.** Backtest and the live daemon call one pure function,
   `evaluate_agent_at_bar`; `api/tests/test_arena_parity.py` locks that they give identical decisions.
4. **Verifiable on-chain audit.** Before the outcome is known, the canonical JSON of each setup is hashed
   (SHA-256) and written in a **Solana devnet Memo**; anyone can recompute the hash from the stored payload
   and check the transaction on Solscan.
5. **Guardrail counterfactual (forward).** Each daemon cycle replays forward `BLOCKED` setups (both hard-guardrail
   blocks and AI-gate rejections) on real 1-minute candles using the exact same simulator, limit-fill rules,
   SL/TP split, fees, funding and max hold as live settlement, storing the simulated "would have" outcome in
   `meta.counterfactual` (`method: "forward-1m-sim"`) while leaving the row's `BLOCKED` status and settled forward
   records untouched. Control trades flagged `meta.unfiltered=1` provide non-simulated realized-R evidence alongside.
6. **Known issue, fixed 14 Dec 2026: the AI gate did not see the trade side.** Until 14 Dec the AI gate received
   only the market snapshot, not the proposed side, entry, stop or targets, so it judged every setup as a long.
   Of the 17 forward SHORT setups it rejected, 16 cited "missing bullish momentum" or "entering a long". Taken
   anyway, those 17 shorts would have netted −1.02R in the forward 1-minute simulation, so the gate avoided small
   losses but for the wrong reason. The gate now receives a `proposed_trade` object (`side`, `entry`, `stop`,
   `targets`) and is told to judge the trade in its own direction (`test_arena_rationale.py` covers it).
   Signals recorded before the fix are left exactly as they were. Their payloads are anchored on-chain, and the
   Arena feed shows the original AI rationale.

## Built from 1 Dec

Transparency on what existed before the hackathon window (1–15 Dec 2026) versus what was built
new for this repository:

- **Ported from pre-1 Dec private research (verified with parity tests):**
  - The 1-minute trade simulator (`api/src/perptail/engine.py`)
  - The **PerpTail Confluence** indicator logic (`api/src/perptail/confluence/`)
  - Both were ported into this repo with deterministic parity tests
    (`api/tests/test_parity.py` against `api/tests/fixtures/parity.json`).
- **Built fresh during 1–15 Dec 2026:**
  - **CoinGecko & GeckoTerminal data layer:** API client, disk/memory caching, on-chain Solana
    pool OHLCV loader, and per-response source attribution (`perptail.coingecko`,
    `perptail.candles`, `perptail.attribution`).
  - **Funding & Basis Monitor:** cross-venue funding APR/basis/OI comparison including Solana
    venues (Pacifica, GMX v2), venue funding-interval fetcher, and liquidity filter
    (`perptail.monitor`, `perptail.funding_intervals`).
  - **Signal Auditor & Chart Analyzer:** plain-text signal parser, Claimed vs Real R /
    `r_gap` / `inflation_x` stats, and live Confluence track-record endpoint (`perptail.audit`,
    `perptail.stats`, `perptail.analyze`).
  - **Risk & Sizing Guardrail:** Pacifica / Hyperliquid / Drift venue rules, fee-aware
    liquidation buffer, funding drag check, and stale-setup (`entry_near_market`) blocking
    (`perptail.risk`).
  - **Solana Token Security:** GeckoTerminal mint resolution, authority/honeypot/holder checks,
    and plain-English verdicts (`perptail.token_security`).
  - **Agent Arena support:** grounded AI persona gate with snapshot-number verification
    (`perptail.arena.rationale`) and Solana devnet Memo proof writer + burner keygen/test CLIs
    (`perptail.arena.memo`).
  - **Public deploy hardening:** per-IP token-bucket rate limiter (`perptail.ratelimit`),
    `/api/audit` text/signal caps, and `CORS_ORIGINS` env configuration.
  - **Offline test suite:** recorded HTTP fixture harness and 290+ offline backend tests +
    frontend unit and cross-language SHA-256 parity tests.
  - **Next.js web app (`web/`):** Landing, Monitor, Audit, Analyzer, and Trade pages,
    wallet-signed **Pacifica testnet** execution (`web/lib/pacifica.ts`), **Drift devnet**
    inspection/simulation with stale-oracle notice (`web/app/api/drift`), and Solana devnet
    **Proof-of-Check** Memo signing and verification (`web/lib/proofOfCheck.ts`,
    `web/app/api/proof`, `ProofVerifyView`).

## Attribution

Each API response carries `attributions` with exactly the sources it used, and every screen
shows them next to the data:

- **Data by CoinGecko API** → <https://www.coingecko.com/en/api> (prices, coins, derivatives).
- **On-chain data provided by GeckoTerminal** → <https://www.geckoterminal.com> (pool OHLCV,
  Solana token info).
- Binance and venue-API data are labelled as such ("... from the Binance public futures API
  (not CoinGecko)"), never as CoinGecko.

PerpTail is an independent hackathon project; it is not affiliated with, partnered with or
endorsed by CoinGecko or GeckoTerminal.

## License

MIT
