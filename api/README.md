# PerpTail API

FastAPI service behind the PerpTail web app. Python 3.12, managed with `uv`.
The contract is in [`../docs/SPEC.md`](../docs/SPEC.md); sample responses for the web team
are in [`examples/`](examples/).

Market data provided by [CoinGecko](https://www.coingecko.com/en/api). Every response that
carries CoinGecko data includes an `attribution` object; show it on screen.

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

## Check

```bash
uv run ruff check . && uv run pytest -q
```

Tests never use the network. They replay recorded responses from `tests/fixtures/http/`
with the clock frozen at 2026-12-07T00:00Z. To record them again (needs a key):
`PERPTAIL_ENV_FILE=... uv run python tests/record_fixtures.py`. Only response bodies are
saved; request headers (where the key lives) never are.

`tests/test_parity.py` proves the trade engine and PerpTail Confluence behave exactly like
the owner's original code: `tests/fixtures/parity.json` holds the original's results on the
seeded synthetic candles from `tests/parity_data.py`.

## Endpoints

| Method | Path | What |
|---|---|---|
| GET | `/api/health` | `{ok, coingecko, version}` |
| GET | `/api/monitor?symbols=BTC,ETH,SOL` | funding, basis, OI per venue, biggest spreads first |
| POST | `/api/audit` | `{signals:[Signal]}` or `{text}` → trades + summary |
| GET | `/api/analyze?symbol=SOL&tf=15m&lookback_days=30` | candles, Confluence signals, own track record |
| POST | `/api/risk` | sizing, liquidation, funding drag, checks, `blocked` |
| GET | `/api/case-studies` | `docs/data/case-studies.json` |

Fields beyond the contract (safe to ignore): monitor `ticker`, `errors`; audit summary
`closed`, `open`, `equity_r`, trade details (`fills`, `flags`, `candle_source`...);
analyze `source_detail`, `history_candles`, per-signal `outcome/real_r/claimed_r`;
risk `risk_usd`, `maintenance_margin_ratio`, `funding_source`, `funding_interval_h`,
check `hard`.

`inflation_x` is `null` when `real_r_total <= 0` (a ratio is meaningless there).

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
  the more precise `/derivatives` row when the same ticker is there.
- CoinGecko `funding_rate` is in percent per funding period; we return decimals.
- `basis` = (price − index) / index (computed here).
- `funding_apr` = rate × (24 / interval_h) × 365, simple.
- Funding intervals: Binance 8h except symbols listed with another interval by Binance
  `/fapi/v1/fundingInfo`; Bybit and OKX 8h (some alts are 4h there, not detected);
  Hyperliquid 1h; Pacifica 1h; GMX v2 Solana 1h (GMX accrues continuously, quoted per hour).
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
leverage above the venue max, risk_pct > 2 % (`risk_pct` is a decimal: 0.01 = 1 %).
Funding unavailable also fails the funding check (we cannot prove it is safe).
Soft checks (warnings): margin larger than the account, fees > 0.1R.

| Venue | Max leverage | Maintenance margin (mmr) | Taker | Funding |
|---|---|---|---|---|
| `drift` | BTC/ETH/SOL 20x, others 10x | 3 % majors, 5 % others (**conservative default, not read from chain**) | 0.05 % (conservative) | median hourly rate of the CoinGecko venues (Drift is not on CoinGecko) |
| `hyperliquid` | BTC 40x, ETH 25x, SOL 20x, others 10x | 1 / (2 × max leverage) | 0.045 % | CoinGecko `hyperliquid` |
| `pacifica` | BTC/ETH 50x, SOL 20x, others 10x | 1 / (2 × max leverage), assumed | 0.04 %, assumed | CoinGecko `pacifica` |

A higher mmr puts the liquidation price closer to entry, so the "stop beyond liquidation"
check errs on the safe side.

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
