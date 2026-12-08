# Instructions for agents (Antigravity, Claude, Codex, Grok)

Read `docs/SPEC.md` first. It holds the hard rules, architecture and API contract.

- `api/`: Python 3.12 managed by `uv`, package `perptail` in `api/src/perptail`, tests in `api/tests`.
  Before reporting done: `cd api && uv run ruff check . && uv run pytest -q`.
- `web/`: Next.js + TypeScript. Before reporting done: `npm run lint && npm run typecheck && npm run build`.
- Work on the branch you were given. Do not touch `main`. Do not push unless asked.
- Never read, print or commit `.env` or any key. Use `os.environ["COINGECKO_API_KEY"]` (server only).
- Tests never call the real network: use recorded fixtures in `api/tests/fixtures/` with keys stripped.
- Never add Telegram content, channel/caller names or code/data from other repositories.
- Solana: devnet only. Never mainnet, never real funds, never ask for a seed phrase.
- Keep code simple, typed, short docstrings. The owner is learning to code, so pick clear names.
- Times are stored in UTC (ISO 8601).
- Every screen showing CoinGecko data carries "Data provided by CoinGecko" with a link.

## Team

| Role | Agent | Owns |
|---|---|---|
| Chief of Staff / Engineering Lead | Claude Opus 5.5 | spec, review, merge, decisions |
| Feature Agent | Antigravity (gemini-4-neon) | `web/` features, ideas |
| Bug Agent | Claude Sonnet 5.5 | `api/` correctness, fixes |
| QA + Security Agent | Grok | tests, number checks, secret and privacy scan |
| Backup | Antigravity (second worker; Codex is out of quota) | extra coding |
