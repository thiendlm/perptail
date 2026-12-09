# PerpTail API

FastAPI service behind the PerpTail web app. Python 3.12, managed with `uv`.
The contract is in [`../docs/SPEC.md`](../docs/SPEC.md); sample responses for the web team
are in [`examples/`](examples/).

Data by [CoinGecko API](https://www.coingecko.com/en/api); on-chain data provided by
[GeckoTerminal](https://www.geckoterminal.com). Every data response includes `attributions`,
a list of the sources actually used (CoinGecko, GeckoTerminal, Binance, venue APIs, each
labelled with its real name); show every item on screen. The older single `attribution`
equals `attributions[0]`. Wording and rules: [`../docs/SPEC.md`](../docs/SPEC.md#attribution-every-data-response).

## Run

```bash
cd api
uv sync
# key in the repo-root .env (COINGECKO_API_KEY=...), or point to another file:
PERPTAIL_ENV_FILE=/path/to/.env uv run perptail-api   # http://127.0.0.1:8000
```

Settings (environment or `.env`):

| Name | Default | Meaning |
|---|---|---|
| `COINGECKO_API_KEY` | – | CoinGecko key, server side only, never logged |
| `COINGECKO_PLAN` | `pro` | `demo` uses api.coingecko.com + `x-cg-demo-api-key` |
| `PERPTAIL_ENV_FILE` | repo `.env` | which `.env` file to load |
| `PERPTAIL_DISK_CACHE` | `1` | `0` turns off the disk cache in `api/.cache/` |
| `GEMINI_API_KEY` | – | optional Google Gemini free-tier key for the Arena AI gate (preferred over `ANTHROPIC_API_KEY`; server side only) |
| `ANTHROPIC_API_KEY` | – | optional Anthropic key fallback for the Arena AI gate (used only if `GEMINI_API_KEY` is unset) |
| `ARENA_LLM_MODEL` | auto | override AI gate model (when unset, Gemini auto-picks the newest Flash model via `ListModels`) |
| `ARENA_LLM_MAX_CALLS_PER_CYCLE` | `10` | max AI gate calls per Arena cycle across all agents (each agent is also capped at 1/cycle) |

## Check

```bash
uv run ruff check . && uv run pytest -q
```

Tests never use the network. They replay recorded responses from `tests/fixtures/http/`
with the clock frozen at 2026-12-07T00:00Z. To record them again (needs a key):
`PERPTAIL_ENV_FILE=... uv run python tests/record_fixtures.py` (add `--missing` to fetch only
requests that have no fixture yet and leave the others untouched). Only response bodies are
saved; request headers (where the key lives) never are. The WIF tickers in the six
`/derivatives/exchanges/*` fixtures were added live on 2026-12-08 (thin GMX / Pacifica
markets for `tests/test_liquidity.py`). The token-info fixtures (wrapped SOL, JUP, WIF) and
the JUP / WIF coin details were added live on 2026-12-08 with `--missing`; token info is
trimmed to the security fields (no description, images or social links).

`tests/test_parity.py` proves the trade engine and PerpTail Confluence behave exactly like
the owner's original code: `tests/fixtures/parity.json` holds the original's results on the
seeded synthetic candles from `tests/parity_data.py`.

## Endpoints

| Method | Path | What |
|---|---|---|
| GET | `/api/health` | `{ok, coingecko, version}` |
| GET | `/api/monitor?symbols=BTC,ETH,SOL[&min_oi=250000&min_vol=100000]` | funding, basis, OI per venue, liquidity flag, biggest liquid spreads first |
| POST | `/api/audit` | `{signals:[Signal]}` or `{text}` → trades + summary |
| GET | `/api/analyze?symbol=SOL&tf=15m&lookback_days=30` | candles, Confluence signals, own track record |
| POST | `/api/risk` | sizing, liquidation, funding drag, checks, `blocked` |
| GET | `/api/token-security?symbol=JUP` or `?address=<mint>` | Solana token security (GeckoTerminal token info): fields, checks, plain-English `verdict` |
| GET | `/api/case-studies` | `docs/data/case-studies.json` |
| GET | `/api/arena/overview?mode=forward\|backtest` | Agent Arena KPIs + leaderboard of the 5 agents |
| GET | `/api/arena/equity-curves?mode=` | equity series per agent |
| GET | `/api/arena/feed?mode=&agent=&status=&limit=50` | latest signals with sources, guardrail reasons, AI rationale, proof |
| GET | `/api/arena/agents/{slug}?mode=` | one agent: strategy, backtest vs forward KPIs, trades |
| GET | `/api/arena/signals/{id}/trade-payload` | an OPEN, guardrail-passed live signal in the Trade page format (409 otherwise) |

Fields beyond the contract (safe to ignore): monitor `ticker`, `funding_interval_source`,
`errors`; audit summary `closed`, `open`, `equity_r`, trade details (`fills`, `flags`,
`candle_source`...); analyze `source_detail`, `history_candles`, per-signal
`outcome/real_r/claimed_r`; risk `risk_usd`, `maintenance_margin_ratio`, `funding_source`,
`funding_interval_h`, `liq_price_with_fees`, `liq_buffer`, check `hard`, attribution `source`.

`inflation_x` is `null` when `real_r_total <= 0` (a ratio is meaningless there).
`r_gap_total` = `claimed_r_total − real_r_total` and `r_gap_per_trade` = `r_gap_total /
closed` are always numbers (0 with no closed trade), so a losing book still gets a
"claimed vs real" comparison: e.g. claimed +2R, real −3R → gap 5R.

### Plain-text signals (`POST /api/audit` with `{"text": "..."}`)

One signal per line; blank lines and `#` comments are ignored:

```text
SYMBOL SIDE [now] [entry A[-B]] sl STOP tp T1/T2/T3 [split 50/25/25] [lev 10] @TIME
SOL long entry 180-182 sl 175 tp 186/190/195 @2026-12-01T08:00Z
BTC short now sl 99500 tp 96000/94000 split 70/30 @2026-12-01T08:00Z
```

`now` = market order at the next minute's open. `entry 180-182` = limit orders at both
edges. A line needs `entry`, `now` or both. Times are ISO-8601 UTC.

## How the numbers are computed

### Audit (`perptail.engine`, `perptail.audit`)

- Replayed on **1-minute candles** from the posted minute, fetched day by day until the
  trade and its claimed R are settled.
- Limit entries fill when traded through (maker fee); a limit already marketable on the
  first minute fills at the open (taker). `now` = market at the first open (taker).
  Entry zone edges get equal size; each entry is split across targets (equal or `tp_split`).
- Targets: limit orders (maker). Stop: market (taker), filled at the open on a gap.
- **Worst case inside a minute:** the stop is checked before any target.
- Limits expire after 3 days; an open position is closed after 7 days ("forced").
- Funding: Binance USDT-M settlement history for the symbol (`funding_source`).
- R unit = |planned average entry − stop|. `real_r` = (gross − fees + funding) / R.
- `claimed_r` = highest target touched before the stop, on the whole position, no fees
  (−1 if the stop comes first). Same candles, same worst-case ordering.
- Statuses: `tp`, `sl`, `forced`, `expired` (never filled), `incomplete` (still open at the
  data end), `missing_candles` (a minute is missing inside the data), `invalid`, `no_data`.
- Summary rates: `tp1_hit_rate` over filled trades; R numbers, `win_rate_net`, fee and
  funding R over closed trades; `max_drawdown_r` on cumulative real R by exit time.

### Candles (`perptail.candles`)

| Path | Used for | Granularity | Volume |
|---|---|---|---|
| CoinGecko on-chain pool OHLCV (`/onchain/networks/solana/pools/{pool}/ohlcv`) | SOL and tokens on Solana | 1m, 5m, 15m, 1h, 4h, 12h, 1d (30m merged from 15m) | yes |
| CoinGecko `/coins/{id}/ohlc/range` | other coins at 1h / 4h / 1d | hourly (≤31 days per call), daily (≤180 days); 4h merged from 1h | no (`v: null`) |
| Binance USDT-M klines (`source: "binance-fallback"`) | everything finer, e.g. BTC/ETH 1m and 15m | 1m … 1d | yes |

- Pool = most traded pool against USDC/USDT whose newest minute bar is less than an hour
  old (stale pools are skipped). Minutes without a trade are filled with flat zero-volume
  bars at the last price. Pool prices are DEX spot prices: close to, but not exactly, perp
  prices (basis is usually a few bps, see the monitor).
- CoinGecko OHLC time stamps mark the candle close; we convert to open time.
- Only closed candles are returned.

### Monitor (`perptail.monitor`)

- Venues: Binance, Bybit, OKX, Hyperliquid, and the Solana venues **Pacifica** and
  **GMX v2 (Solana)** (`is_solana: true`), from `/derivatives/exchanges/{id}`, refined with
  the more precise `/derivatives` row when the same ticker is there. The refinement only
  replaces a field the `/derivatives` row actually has: a missing funding rate there keeps
  the per-venue value instead of becoming `null`.
- CoinGecko `funding_rate` is in percent per funding period; we return decimals.
- `basis` = (price − index) / index (computed here).
- `funding_apr` = rate × (24 / interval_h) × 365, simple.
- Funding intervals (`perptail.funding_intervals`). CoinGecko gives the rate per funding
  period but no field for the period's length, so we take it from each venue. Each venue
  entry says where it came from in `funding_interval_source`:

  | Venue | Interval | Source | Assumption |
  |---|---|---|---|
  | Binance | per symbol | `venue-api`: `/fapi/v1/fundingInfo` (public) | symbols not listed there are 8h, per Binance docs |
  | Bybit | per symbol | `venue-api`: `/v5/market/instruments-info` `fundingInterval` (minutes) | – |
  | OKX | per swap | `venue-api`: `/api/v5/public/funding-rate`, gap between `fundingTime` and `nextFundingTime` | – |
  | Hyperliquid | 1h | `venue-docs` | hourly funding; CoinGecko shows the hourly rate |
  | Pacifica | 1h | `venue-docs` | hourly funding; CoinGecko shows the hourly rate |
  | GMX v2 (Solana) | 1h | `venue-docs` | GMX accrues continuously; CoinGecko quotes it per hour |

  When a venue API fails or does not list the ticker, the interval is 8h with source
  `assumed`: treat that APR as approximate. Venue calls are cached for an hour.
  The risk endpoint divides each rate by its interval to get an hourly rate, so the same
  interval feeds the funding drag.
- **Liquidity filter.** Thin markets quote extreme or stale funding (2026-12-08: GMX v2
  (Solana) WIF at −100 % APR on $4.3K open interest and $2.6K volume), so each venue gets
  `liquid` = `open_interest_usd >= min_oi` **and** `volume_24h_usd >= min_vol` (query params,
  USD, defaults 250 000 and 100 000; negative values are a 422). Not liquid → a
  `liquidity_reason` string. The response echoes the thresholds in `liquidity`.
  - `max_funding_spread_apr` and `note` use liquid venues only and are `null` (note
    `"need two liquid venues with funding"`) with fewer than two. `max_funding_spread_apr_all`
    and `note_all` use every venue, for transparency. Rows sort by the liquid spread, nulls last.
  - Thin venues stay listed, Solana ones still `is_solana: true`: show them, greyed out.
  - **Funding of exactly 0.** CoinGecko's per-venue endpoint rounds funding to 0.001 % per
    period (for an hourly venue that is a step of 8.76 % APR), and `/derivatives` has no row
    for Pacifica or GMX, so a 0 is a value, not a missing field (missing is `null`). On a busy
    market it is a real near-zero rate (Pacifica BTC: 0 on $344M volume); on a thin one it
    usually means nobody sets funding. So 0 on a venue below `min_vol` adds
    `"funding not reported (exactly 0 on a thin market)"` to the reason.
- Drift is not in the monitor: CoinGecko does not list it, and Drift's public data API
  (`data.api.drift.trade`) did not resolve from our machine on 2026-12-08.

### Risk (`perptail.risk`)

```
risk_usd   = account_usd × risk_pct          size_base = risk_usd / |entry − stop|
size_usd   = size_base × entry                margin_usd = size_usd / leverage
long liq   = entry × (1 − 1/lev) / (1 − mmr)  short liq = entry × (1 + 1/lev) / (1 + mmr)
funding_drag_r = side × hourly_rate × hold_hours × size_usd / risk_usd   (cost > 0)
fee_r      = taker × (entry + stop) × size_base / risk_usd               (in and stopped out)
```

Hard checks (`blocked` if any fails): stop beyond liquidation, funding drag > 0.25R,
leverage above the venue max, risk_pct > 2 % (`risk_pct` is a decimal: 0.01 = 1 %), and
`entry_near_market` (stale setup):

```
market_price = CoinGecko price of the venue's ticker when liquid, else median of liquid venues
blocked when |entry − market_price| > max(1 % × market_price, 0.5 × |entry − stop|)
```

Message: "Setup is stale: entry X vs market Y; update entry." No live price also fails it.
The response carries `market_price` and `market_price_source`. Why: sizing uses
|entry − stop|; a past signal's entry far from the market makes the real stop distance (and
the real risk) much larger than the 1 % the size was computed for. The web Trade page also
re-runs `/api/risk` with `entry` = the actual order price right before the wallet signs.
Funding unavailable also fails the funding check (we cannot prove it is safe).
Soft checks (warnings): margin larger than the account, fees > 0.1R, and
`stop_liq_buffer`:

```
liq_price_with_fees  long  = entry × (1 − 1/lev + taker) / (1 − mmr − taker)
                     short = entry × (1 + 1/lev − taker) / (1 + mmr + taker)
liq_buffer = side × (stop − liq) / side × (entry − liq)   (1 = stop at entry, 0 = at liq)
```

The fee-aware price assumes the entry fee is paid from the margin and the closing taker fee
is due at liquidation, so liquidation moves toward entry. `stop_liq_buffer` warns when the
stop keeps less than 10 % of the entry-to-liquidation distance, or when the fee-aware
liquidation comes before the stop. The hard "stop beyond liquidation" check is unchanged
(fees ignored), so this never sets `blocked`.

| Venue | Max leverage | Maintenance margin (mmr) | Taker | Funding |
|---|---|---|---|---|
| `drift` | BTC/ETH/SOL 20x, others 10x | 3 % majors, 5 % others (**conservative default, not read from chain**) | 0.05 % (conservative) | median hourly rate of the **liquid** CoinGecko venues (Drift is not on CoinGecko); `unavailable` (fails the funding check) when none is liquid |
| `hyperliquid` | BTC 40x, ETH 25x, SOL 20x, others 10x | 1 / (2 × max leverage) | 0.045 % | CoinGecko `hyperliquid` when liquid, else the liquid-venue median |
| `pacifica` | per market, see below; others 10x | 1 / (2 × max leverage) (Pacifica docs) | 0.04 % (tier 1) | CoinGecko `pacifica` when liquid, else the liquid-venue median |

The venue's own CoinGecko funding is used only when that market passes the Monitor liquidity
filter (`liquid`); otherwise `funding_source` is `coingecko:median-of-N-liquid-venues`.

**Pacifica rules and their sources** (`perptail.risk.PACIFICA_MAX_LEVERAGE`):

- Max leverage per market: Pacifica public market info, `GET https://api.pacifica.fi/api/v1/info`
  field `max_leverage` (read-only, mainnet perps, snapshot 2026-12-08). BTC, ETH, EURUSD,
  USDJPY 50x; SOL, BNB, DOGE, HYPE, XRP, QQQ, SP500 20x; ICP, KAITO, PENGU, STRK, VIRTUAL, WIF,
  WLD, WLFI, ZK, ZRO 5x; 2Z, BP, CHIP, MEGA, MON, PIPPIN, PONS, USELESS, XTEN 3x; every other
  market 10x.
- Maintenance margin: "½ the initial margin requirement on all markets, defined by
  1 / max_leverage" ([Liquidations](https://docs.pacifica.fi/trading-on-pacifica/liquidations)),
  so mmr = 1 / (2 × max leverage): BTC 1 %, SOL 2.5 %, 10x markets 5 %. Pacifica's own
  liquidation formula is the same as ours above.
- Taker fee 0.04 %: tier 1 in [Trading Fees](https://docs.pacifica.fi/trading-on-pacifica/trading-fees).
- Funding is hourly on Pacifica ([Funding Rates](https://docs.pacifica.fi/trading-on-pacifica/funding-rates)).

The web Trade page executes on the Pacifica **testnet**. Testnet caps can differ from mainnet
(on 2026-12-08: DOGE 15x, BNB 10x, PUMP 5x, ASTER 3x on testnet), so the Trade page also
reads the testnet market's own `max_leverage` and caps the order size with it. Refresh the
snapshot if Pacifica changes a market's max leverage.

A higher mmr puts the liquidation price closer to entry, so the "stop beyond liquidation"
check errs on the safe side.

### Solana token security (`perptail.token_security`)

1. **Mint.** SOL → wrapped SOL (`So111...112`). A symbol CoinGecko knows → its coin detail
   `platforms.solana`. A symbol CoinGecko does not know → the first pool of
   `/onchain/search/pools?network=solana` whose base token has that symbol (`resolved_by:
   "onchain-search"`, with a note that it may be a copycat; pass `address=` to be sure).
   No Solana mint (BTC, ETH...) → `applicable: false`, "Not applicable: ...".
2. **Token info.** `/onchain/networks/solana/tokens/{mint}/info` (cached 1 hour).
   `mint_authority` / `freeze_authority` / `is_honeypot` arrive as `"yes"` / `"no"` /
   `"unknown"` and become `true` / `false` / `null`. Percentages become decimal shares.
3. **Checks** (same shape as risk checks; added to `/api/risk` for the trade's symbol):

   | id | Fails when | Kind |
   |---|---|---|
   | `token_honeypot` | `is_honeypot` true | **hard** |
   | `token_freeze_authority` | freeze authority set, token not `gt_verified` | **hard** |
   | `token_freeze_authority` | freeze authority set, token verified (e.g. USDC-style) | soft |
   | `token_mint_authority` | mint authority set (supply can grow) | soft |
   | `token_gt_score` | GeckoTerminal score < 50 | soft |
   | `token_top10_holders` | top 10 holders own > 50 % | soft |
   | `token_developer_holding` | developer wallet holds > 10 % | soft |

   A field GeckoTerminal does not report never blocks; the check fails as a warning
   ("not reported"). Exception: `is_honeypot` unknown on a `gt_verified` token is an info
   note (check passes with `info: true`, listed as `Info: ...` at the end of `verdict`); on
   an unverified token it stays a warning. GeckoTerminal currently answers
   `is_honeypot: "unknown"` for JUP and WIF (both verified), so they only get the note. If token info cannot be read at all, `/api/risk` adds a
   failing soft `token_security` check (the trade is not blocked by an outage).
4. `verdict`: a headline (`BLOCK:` / `CAUTION: n warning(s)` / `No red flags ...`) and the
   message of every failed check. Examples: [`examples/token_security_JUP.json`](examples/token_security_JUP.json),
   `token_security_WIF.json`, `token_security_BTC.json`, `risk_wif.json`.

### Analyzer (`perptail.analyze`, `perptail.confluence`)

- **PerpTail Confluence**: trend (EMA 9/21 on chart, 15m, 30m) + momentum (ADX/DMI) +
  volume flow + volatility squeeze score, signal at ≥70 with ADX ≥18 and no squeeze; ATR
  stop below the 10-bar low/high; targets at 0.75R / 1.5R / 2.25R.
- 15m bars are fetched once (5m for `tf=5m`) and merged into the chart, 15m and 30m bars;
  300 bars of warm-up. Timeframes: 5m, 15m, 30m, 1h, 4h.
- Track record: each signal replayed on 1-minute candles with its management (TP1 50 % and
  stop to entry, TP2 25 % and stop to TP1, TP3 25 %, 24h time stop), closed early at the
  next opposite signal, fees 0.02 % / 0.05 %, Binance funding history.
- `latest` is the newest signal only while its trade is still open; otherwise `null`.

## Agent Arena (`perptail.arena`)

Five agents trade $10,000 each at 1 % risk per trade (1R = $100), on Pacifica rules
(`risk.assess`, venue `pacifica`, 5x leverage capped by the market maximum).
Universe: BTC, ETH, SOL, JUP, WIF, HYPE (`ARENA_UNIVERSE` overrides; keep it small).

| Slug | Layer 1 (signal) | Simulator | Guardrail |
|---|---|---|---|
| `confluence-raw` | PerpTail Confluence defaults (15m + 30m) | `confluence.simulate` | off (logged) |
| `confluence-guarded` | Confluence with 1h/4h filter, TP 1.2 / 2 / 3R, AI gate (live) | `confluence.simulate` | on |
| `limit-pullback-raw` | two limits at EMA20 / EMA50 (15m), stop 1.5 ATR beyond EMA50, TP 1 / 2 / 3R | `engine.simulate` | off (logged) |
| `limit-pullback-regime` | same setups, only with the 4h EMA50 vs EMA200 regime, AI gate (live) | `engine.simulate` | on |
| `funding-longtail` | funding contrarian (+0.05 % / -0.03 % per 8h with RSI 70 / 30) and 20-bar volume breakouts on Solana tokens that pass token security (JUP, WIF) | `confluence.simulate` | on |

```bash
cd api
uv run perptail-arena-backtest                 # 30 days, 1m candles, stores mode=backtest rows
uv run perptail-arena-daemon --once            # one forward cycle (cron / launchd / tests)
uv run perptail-arena-daemon                   # every 15 min, right after each 15m bar closes
```

State is SQLite (`ARENA_DB`, default `api/data/arena.db`, git-ignored; times ISO-8601 UTC).
A forward cycle shares one market read between the agents, settles OPEN trades on 1m candles,
decides new setups (signal -> AI gate -> hard guardrail), hashes each decision with canonical
JSON + SHA-256 (`perptail.arena.proof`, byte-identical to `web/lib/proofOfCheck.ts`, shared test
vector `tests/fixtures/proof_vector.json`) and sends a devnet Memo when `ARENA_DEVNET_KEYPAIR`
is set. Provider errors (429, timeouts, RPC) are logged in `arena_runs.error_log`; the cycle
continues. Re-running a cycle never duplicates a setup or an OPEN `(agent, symbol, side)`.

Honest limits: the backtest has no AI gate (rows say `BYPASSED`) and uses today's token-security
report; a setup the guardrail blocks is still simulated, only to show what blocking changed
(`counterfactual`), and never enters equity. `net_r` is unweighted R (a `REDUCE_SIZE` trade moves
equity by 0.5R). Every KPI block carries `n_trades` and `small_sample` (true under 30 trades).

### What the guardrail checks in backtest vs forward

Both modes call the same `risk.assess` (venue `pacifica`, 5x, 1 % risk), but the inputs differ:

| Check | Backtest | Forward (daemon) |
|---|---|---|
| `entry_near_market` | market price = close of the signal bar, so a market-entry setup always passes; a limit-zone setup fails only when its average entry is further than max(1 %, 0.5 x stop distance) from that close | live CoinGecko price (venue price or liquid-venue median): also catches a setup that is stale by the time it is read |
| `stop_before_liquidation`, `leverage`, `risk_pct` | applied | applied |
| `funding_drag` (hold 24h, 72h for limit agents) | last Binance settlement at signal time (per hour); unavailable funding blocks | live CoinGecko funding (Pacifica when liquid, else liquid-venue median) |
| token hard checks (honeypot, freeze authority) | the report from the day the backtest ran, not point in time | live report |
| AI gate | not applied (`BYPASSED`) | guardrail agents only |

So the backtest guardrail mostly passes by construction: its price check cannot see staleness and
its funding is a settled rate, not a forecast. Expect it to block far less than the live one, and
do not read a low backtest block count as proof the guardrail is weak.

### Reading "what the guardrail did"

Overview fields: `blocked_count`, `blocked_counterfactual_r` + `blocked_counterfactual_n` (R the
blocked setups would have made if taken, simulated with the same engines; `null` in forward mode,
where blocked setups are not simulated), and `blocked_summary` (a plain sentence). The headline is
the counterfactual: a positive number means the guardrail blocked winners. `risk_at_stake_pct`
(sum of 1 % per blocked setup, alias `estimated_risk_saved_pct`, deprecated) is exposure avoided,
not money saved.

### Repairing wrongly settled forward rows

Forward trades whose newest 1-minute candles had not been published yet were once stored as
`EXPIRED` with no `closed_at` (fixed: the data end is the last candle, and a candle hole keeps the
trade OPEN). To reopen such rows: `uv run perptail-arena-repair` (dry run) then
`uv run perptail-arena-repair --apply`; the daemon settles them on its next cycle.
