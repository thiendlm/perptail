# PerpTail — product & technical spec (v0, 08/12/2026)

> **Tagline:** *Which perp signal is telling the truth?* PerpTail audits perp trade signals with
> CoinGecko market data, shows the real risk (fees, funding, liquidation) and lets you sign the
> trade on Solana (Pacifica testnet by default; Drift devnet inspect/simulate) only when the
> guardrails pass.

Hackathon: Superteam "Long Tail" (CoinGecko API × Solana), track **Trading & Financial Markets**.
Judging lens: *are the numbers right, and is the risk handled?* Build window 01–15/12/2026.
Feature freeze **13/12**, video **14/12**, submit **15/12 evening (UTC+7)**.

## Hard rules (everyone)

1. **CoinGecko is the core data source.** Every screen shows data that came from CoinGecko, with
   the credits the API returns in `attributions` (see *Attribution* below): "Data by CoinGecko
   API" + link, and "On-chain data provided by GeckoTerminal" + link whenever on-chain data
   was used. Other sources (Drift API, Binance public klines/funding, venue APIs) are allowed
   only as clearly labelled complements, never labelled as CoinGecko. Never imply a
   partnership with or endorsement by CoinGecko.
2. **Solana is real:** wallet connect, transaction signing on Pacifica **testnet** (Drift **devnet**
   tab for inspect/simulate). Never mainnet,
   never real funds.
3. **No fabricated numbers.** Every number in the UI is computed by code in this repo from data
   fetched at runtime or from a file in `docs/data/` whose provenance is documented.
4. **No private data.** This repo must never contain Telegram messages, channel names, caller
   names, screenshots, or code/data from other people's repos. Case studies are **aggregated and
   anonymised** ("Caller A", "Paid indicator B") — see `docs/data/case-studies.json`.
5. **No secrets in git.** Keys live in `.env` (git-ignored); `.env.example` lists names only. Never
   print a key in logs, errors, tests or the browser. The CoinGecko key is used **server-side
   only** (the web app calls our API, never CoinGecko directly).
6. Tests never hit the network (fixtures / fakes). `ruff` + `pytest` (api) and `lint` +
   `typecheck` + `build` (web) must pass before a PR.

## Architecture

```text
web/  Next.js (App Router, TypeScript)  ── fetch ──▶  api/  FastAPI (Python 3.12, uv)
 ├─ wallet adapter + @drift-labs/sdk (devnet)          ├─ perptail.coingecko   (client, cache, rate limit)
 ├─ lightweight-charts                                  ├─ perptail.monitor     (funding/basis/OI)
 └─ pages: Monitor · Audit · Analyzer · Trade           ├─ perptail.candles     (OHLCV: CoinGecko first)
                                                        ├─ perptail.engine      (1-minute trade simulator)
                                                        ├─ perptail.confluence  (signal engine = owner's indicator)
                                                        ├─ perptail.audit       (signal → real R vs "channel R")
                                                        ├─ perptail.risk        (sizing, liquidation, funding drag)
                                                        ├─ perptail.token_security (Solana token info checks)
                                                        └─ perptail.attribution (data-source credits)
```

## CoinGecko usage (key: `COINGECKO_API_KEY`, Pro root `https://pro-api.coingecko.com/api/v3`,
header `x-cg-pro-api-key`; plan allows 500 req/min — still cache aggressively)

| Feature | Endpoints |
|---|---|
| Funding & Basis Monitor | `/derivatives`, `/derivatives/exchanges`, `/derivatives/exchanges/{id}?include_tickers=all` (incl. Solana venues `pacifica`, `gmx-perpetuals-v2-solana`) |
| Coin lookup / prices | `/search`, `/coins/markets`, `/simple/price` |
| Candles | `/coins/{id}/ohlc`, `/coins/{id}/market_chart/range`; Solana long-tail tokens via `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` |
| Trending / hot list | `/search/trending`, `/coins/markets?order=volume_desc` |
| Solana token security | `/coins/{id}` (`platforms.solana`), `/onchain/search/pools` (fallback), `/onchain/networks/solana/tokens/{address}/info` |

## API contract (JSON; all times ISO-8601 UTC; all rates as decimals, e.g. 0.0001 = 0.01 %)

### Attribution (every data response)

Every endpoint that returns market data adds `attributions`, a list in this fixed order, with
only the sources actually used:

| `source` | `text` | `url` | When |
|---|---|---|---|
| `coingecko` | `Data by CoinGecko API` | `https://www.coingecko.com/en/api` | aggregated / derivatives data (`/derivatives*`, `/coins/*`, `/search`) |
| `geckoterminal` | `On-chain data provided by GeckoTerminal` | `https://www.geckoterminal.com` | any on-chain data (pool OHLCV, token info) |
| `binance` | `Complementary data from the Binance public futures API (not CoinGecko)` | Binance API docs | Binance klines (`binance-fallback`) or funding history |
| `venue-api` | `Funding intervals from the Binance, Bybit and OKX public APIs (not CoinGecko)` | `null` | monitor intervals read from venue APIs |

`attribution` (single object) is kept for older clients: it equals `attributions[0]`. The UI
shows every item of `attributions` next to the data (logo optional, official assets only).

`GET /api/health` → `{ "ok": true, "coingecko": "ok"|"error", "version": "0.1.0" }`

`GET /api/monitor?symbols=BTC,ETH,SOL&min_oi=250000&min_vol=100000` →
```json
{ "as_of": "...", "source": "coingecko",
  "liquidity": { "min_oi_usd": 250000, "min_vol_usd": 100000 },
  "rows": [ { "symbol": "SOL", "coin_id": "solana", "venues": [
      { "venue": "Binance (Futures)", "exchange_id": "binance_futures", "is_solana": false,
        "price": 0, "index": 0, "basis": 0, "funding_rate": 0, "funding_apr": 0,
        "open_interest_usd": 0, "volume_24h_usd": 0, "funding_interval_h": 8,
        "liquid": true, "liquidity_reason": null } ],
    "max_funding_spread_apr": 0|null, "note": "short X / long Y spread",
    "max_funding_spread_apr_all": 0|null, "note_all": "short X / long Z spread" } ] }
```

- A venue is `liquid` when `open_interest_usd >= min_oi` and `volume_24h_usd >= min_vol`
  (USD; defaults 250 000 and 100 000). Otherwise `liquidity_reason` says why, e.g.
  `"open interest $4,333 < $250,000; 24h volume $2,589 < $100,000"`. Funding exactly 0 on a
  venue below `min_vol` adds `"funding not reported (exactly 0 on a thin market)"`.
- `max_funding_spread_apr` / `note` use **liquid venues only**; `null` when fewer than two
  liquid venues have funding. `max_funding_spread_apr_all` / `note_all` use every venue
  (transparency; `null` with fewer than two). Rows sort by the liquid spread, nulls last.
- Thin venues (Solana ones included) stay in `venues`; the UI greys them out, it never hides them.

`POST /api/audit` body `{ "signals": [Signal], "fees": {"maker":0.0002,"taker":0.0005} }` →
`{ "trades":[AuditedTrade], "summary": {"n":0,"filled":0,"tp1_hit_rate":0,"win_rate_net":0,
"real_r_total":0,"real_r_per_trade":0,"claimed_r_total":0,"inflation_x":0|null,"r_gap_total":0,
"r_gap_per_trade":0,"max_drawdown_r":0,"fees_r_per_trade":0,"funding_r_per_trade":0} }`

- `Signal`: `{ "symbol","side":"long|short","posted_at","entries":[number],"entry_now":bool,
  "stop":number,"targets":[number],"tp_split":[number]?, "leverage":number? }`. Also accept a
  plain-text block (one signal per line, documented format) via `{"text": "..."}`.
- `inflation_x` = claimed_r_total / real_r_total, `null` when real_r_total <= 0.
- **Markout** (entry quality, independent of TP/SL): every filled `AuditedTrade` (and every
  Analyzer `signals[]` item, and every Arena signal) carries `markout_15m_r`, `markout_1h_r`,
  `markout_4h_r` = `sign * (open - entry) / |entry - stop|`, with `open` the first 1m candle
  opening at/after fill + horizon (`null` if the horizon is not reached yet, the candle is
  more than 5 min late, or the risk is 0; never extrapolated). `summary` (also Analyzer
  `history` and Arena `kpis` / leaderboard rows) adds `avg_markout_15m_r`, `avg_markout_1h_r`,
  `avg_markout_4h_r` (mean over filled trades with a value, else `null`) and
  `adverse_selection_rate_1h` (share of known 1h markouts < 0, else `null`). Still-open
  trades that passed a horizon count. Arena rows are filled by the daemon each cycle and by
  `perptail-arena-markout-backfill [--db PATH] [--dry-run]` for older rows (only the three
  markout columns are written).
  `r_gap_total` = claimed_r_total − real_r_total and `r_gap_per_trade` = r_gap_total / closed
  trades are always numbers (0 with no closed trade): use them when `inflation_x` is null.
- `claimed_r` = how signal channels usually count: the highest TP touched before SL, on the
  **whole** position, no fees. `real_r` = engine result with partials, fees, funding, expiry and
  worst-case same-candle ordering.

`Signal` also accepts `updates: [{ "action": "take_profit_partial|move_sl_be|move_sl|cancel|exit",
"at": ISO-UTC, "price"?, "pct"?, "msg_id"? }]`. The engine applies each update at the first
minute after `at` (partial close of `pct` % of what is open, default 50, taker fee; stop to the
average entry; new stop; cancel unfilled limits; exit at the open). Claimed R ignores updates.

`POST /api/audit/import` (multipart: `file` = Telegram Desktop `result.json`, max 20 MB, **or**
`text` = pasted messages; optional `timezone` (IANA or `UTC+7`, used only when the export has no
`date_unixtime`), `chat_id`, `sender_id`, `use_ai` default true) →
`{ "rows":[{"msg_id","row_id","posted_at","raw_excerpt"(<=200),"parsed":Signal|null,"draft",
"updates":[{"msg_id","at","action","price","pct","confidence","note"}],"confidence","source":
"rules"|"ai","issues":[]}], "stats":{...}, "chats":[{chat_id,name,messages}],
"senders":[{sender_id,name,messages}], "chat_id", "needs_chat" }`. Rules (ported Vietnamese/English
signal parser) run first; messages that look like a signal but fail go to Gemini
(`GEMINI_API_KEY`, strict JSON schema, at most 25 calls, `source: "ai"`, confidence <= 0.5);
without a key they come back as empty rows to fill in. Nothing is stored: the upload lives in
memory for the request. Rows never carry sender names or ids (only the chat/sender pickers do).
`parsed` is null while the row lacks a post time or a field; `draft` holds what was read.

`GET /api/analyze?symbol=SOL&tf=15m&lookback_days=30` →
`{ "symbol","tf","candles":[{t,o,h,l,c,v}], "signals":[{t,side,entry,stop,targets,confidence}],
"latest": Signal|null, "history": AuditSummary, "source": "coingecko"|"binance-fallback" }`
— runs the **PerpTail Confluence** engine and audits its own past signals on the same data.

`POST /api/risk` body `{ "symbol","side","entry","stop","targets","account_usd","risk_pct",
"leverage","venue":"drift","hold_hours":72 }` →
`{ "size_usd","size_base","margin_usd","liq_price","stop_beyond_liq":bool,"funding_rate",
"funding_drag_r","fee_r","r_multiple_targets":[number],"checks":[{"id","ok","message"}],
"token_security": TokenSecurity, "blocked":bool }`. **`blocked` = true if any hard check
fails**: stop beyond liquidation, funding drag over the hold > 25 % of 1R, leverage above the
venue max, risk_pct > 2 %, a stale setup (`entry_near_market`: the gap between entry and the
live CoinGecko price is over max(1 %, 0.5 × |entry − stop|); the response adds
`market_price`, `market_price_source`), and the Solana token hard checks below. The token-security
`checks` are appended to `checks` (ids start with `token_`). For a coin with no Solana mint
(BTC, ETH...) one passing `token_security` check says "Not applicable: ...". When token info
cannot be read, a failing **soft** `token_security` check says so (it never blocks).

`GET /api/token-security?symbol=JUP` or `?address=<solana mint>` (exactly one) →
```json
{ "symbol": "JUP", "network": "solana", "applicable": true,
  "address": "JUPyiw...", "coin_id": "jupiter-exchange-solana",
  "resolved_by": "wrapped-sol|coingecko-platforms|onchain-search|address|none", "note": null,
  "token_name": "Jupiter", "token_symbol": "JUP", "gt_score": 89.6, "gt_score_details": {},
  "gt_verified": true, "mint_authority": false, "freeze_authority": false,
  "is_honeypot": null, "developer_holding_share": 0.0, "holders_count": 824891,
  "top_10_holders_share": 0.6469, "holders_distribution": {"top_10": 0.6469, "11_20": 0.0643},
  "holders_updated_at": "...",
  "checks": [{"id","ok","hard","message"}], "verdict": ["CAUTION: ...", "..."],
  "blocked": false, "attributions": [...] }
```
- Mint: SOL → wrapped SOL; known coin → CoinGecko `platforms.solana`; a symbol CoinGecko does
  not know → `/onchain/search/pools` (note warns it may be a copycat). No Solana mint →
  `applicable: false`, `note` "Not applicable: ...", one passing `token_security` check.
- Authorities and honeypot: `true` / `false`, `null` when GeckoTerminal says "unknown".
  Shares are decimals (0.5 = 50 %).
- **HARD** (`blocked`): `token_honeypot` (is_honeypot true), `token_freeze_authority`
  (freeze authority set and not `gt_verified`).
- **SOFT** (warnings): `token_mint_authority` set, freeze authority on a verified token,
  `token_gt_score` < 50, `token_top10_holders` > 50 %, `token_developer_holding` > 10 %.
- A value that is not reported never blocks; it fails as a warning ("not reported").
  Exception: `is_honeypot` unknown on a `gt_verified` token is an info note: the check
  passes and carries `"info": true`. On an unverified token it stays a warning.
- `verdict`: headline (`BLOCK:` / `CAUTION:` / `No red flags...`), each failed check, then
  info notes prefixed `Info: `.
- 422 when both or neither of `symbol` / `address` are given or the address is not base58.

`GET /api/case-studies` → contents of `docs/data/case-studies.json`.

### Agent Arena (`/api/arena/*`, all with `attributions`)

`GET /api/arena/overview?mode=forward|backtest` → `{mode, active_agents, live_since_utc,
live_uptime_hours, total_signals, blocked_count, ai_rejected_count, estimated_risk_saved_pct,
blocked_counterfactual_r, onchain_proofs_count, last_run_at, leaderboard:[{slug, name, style,
guardrail_enabled, equity_usd, net_r, pnl_pct, tp1_hit_rate, win_rate_net, max_drawdown_r, sharpe,
trades_count, n_trades, open_count, blocked_count, hold_count, small_sample, sample_note}]}`.
`GET /api/arena/equity-curves?mode=` → `{series:[{slug, name, guardrail_enabled, points:[{t,
equity_usd, cumulative_r, drawdown_r}]}]}`. `GET /api/arena/feed?mode=&agent=&status=&limit=` →
`{signals:[{id, agent_slug, symbol, side, status (OPEN|BLOCKED|CLOSED_TP|CLOSED_SL|EXPIRED|HOLD),
entry_price, entry_edges, stop_loss, targets, guardrail_passed, guardrail_reasons,
coingecko_sources:[{source, endpoint, fetched_at_utc, metrics}], ai_decision, ai_rationale,
proof_hash, canonical_payload_json, solana_tx_sig, solscan_url, realized_r, can_send_to_trade}]}`.
`GET /api/arena/agents/{slug}?mode=` → strategy + `kpis:{forward, backtest}` + `trades`.
`GET /api/arena/signals/{id}/trade-payload` → `{risk_request (POST /api/risk body), entry,
stop, targets, ...}`; 409 unless the signal is a live OPEN one that passed the guardrail.
Sample sizes are always labelled (`n_trades`, `small_sample` under 30). Details: `api/README.md`.

**Recorded snapshot export.** `perptail-arena-export-snapshot [--db PATH] [--out-dir DIR]
[--feed-cap N]` reads the Arena store through `ArenaService` (numbers identical to the API) and
writes the same file to `docs/data/arena-snapshot.json` and `web/fixtures/arena.json`:
`{snapshot_mode: "recorded_snapshot", snapshot_generated_at_utc, provenance_note, note,
forward|backtest: {overview, equity_curves, feed}, agents: {slug: {forward, backtest}}}` (each
block with `attributions`). The feed keeps the newest 100 signals per mode and agent details the
newest 10 trades (the leaderboard and KPIs always use every row), so each file stays under
2 MB. `provenance_note` = "Exported from the PerpTail Arena SQLite store (CoinGecko live data +
1m worst-case simulator + Solana Devnet Memo proofs)." A safety pass runs before writing and
aborts (exit 1, nothing written) on API-key patterns (`CG-`, `AIza`, `sk-ant`, `ngrok`),
absolute local paths (`/Users/`, `/home/`, `C:\\`), `.local` hostnames or keypair byte arrays.
Kept: `coingecko_sources`, guardrail reasons, markouts, `proof_hash`, `solana_tx_sig`,
`canonical_payload_json`.

## Pages (web)

1. **Monitor** — table/heatmap of funding APR across venues for hot perps, Solana venues
   highlighted, biggest spreads first.
2. **Audit** — paste/upload signals → "Claimed vs Real" hero numbers, equity curve, trade table.
   Preloaded with the two anonymised case studies.
3. **Analyzer** — pick a coin + timeframe → candle chart with Confluence signals, latest setup
   and *this engine's own track record* on that coin (honest, may be negative).
4. **Trade** — Risk panel (from Analyzer/Audit setup or manual) → checks list → **Execute on Drift
   devnet** button, disabled while `blocked`. Shows the devnet tx signature + explorer link.

## Naming

The signal engine is the owner's own indicator, published here as **PerpTail Confluence**
(trend + momentum + volume + volatility confluence score, MTF filter, ATR-based stops).
Do not use any other name for it.
