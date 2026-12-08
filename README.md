# PerpTail

**Which perp signal is telling the truth?** PerpTail audits perpetual-futures trade signals with
CoinGecko market data. It shows the real risk (fees, funding, liquidation) and lets you sign the
trade on Solana (Drift devnet) only when the guardrails pass.

Built for the Superteam × CoinGecko **Long Tail** hackathon, track *Trading & Financial Markets*.

> 🚧 Work in progress (build window 01–15/12/2026). See [docs/SPEC.md](docs/SPEC.md).

## Features

- **Funding & Basis Monitor**: funding rates, basis and open interest across venues, including the Solana perp venues.
- **Signal Audit**: compares the "claimed" R of a signal list with the real R after partial take-profits, fees, funding and missed entries.
- **Chart Analyzer**: the PerpTail Confluence engine on real candles, together with its own honest track record.
- **Risk & Sizing Guardrail**: position size, liquidation price and funding drag. The Execute button is blocked when a check fails.
- **Execute on Drift devnet**: you sign the order in your own Solana wallet.

## How CoinGecko API is used

_To be completed._ See the table in [docs/SPEC.md](docs/SPEC.md#coingecko-usage).

## How Solana is used

_To be completed._ Wallet connection and order signing on Drift devnet.

## Run locally

_To be completed._ Copy `.env.example` to `.env` and add your CoinGecko API key.

## Attribution

Market data provided by [CoinGecko](https://www.coingecko.com/en/api).

## License

MIT
