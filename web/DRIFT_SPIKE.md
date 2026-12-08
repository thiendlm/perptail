# Drift Devnet Integration Spike Findings

Date: 2026-12-08  
Package tested: `@drift-labs/sdk@2.156.0` (stable tag) + `@solana/web3.js@1.99.0` + Next.js `15.5.29`

## 1. Bundling Findings (Client vs Server-Side Unsigned Tx Builder)

- **Why direct browser bundling of `@drift-labs/sdk@2.156.0` breaks / bloats the client:**
  - `@drift-labs/sdk@2.156.0` directly depends on Node-only / native packages: `@grpc/grpc-js`, `@triton-one/yellowstone-grpc`, `helius-laserstream`, `solana-bankrun`, `anchor-bankrun`, `yargs`, and `node-cache`.
  - Bundling it client-side requires extensive Webpack Node polyfills (`fs: false`, `net: false`, `tls: false`, `crypto`, `buffer`, `stream`) and risks shipping several megabytes of server/test dependencies to the browser.
- **Recommended architecture (implemented in `web/app/api/drift/route.ts`):**
  - Keep `@drift-labs/sdk` strictly server-side inside a Next.js App Router Node runtime route (`serverExternalPackages: ["@drift-labs/sdk", ...]`).
  - The route uses a read-only wallet stub (public key only — **zero private keys on the server**) to construct unsigned Solana `Transaction` objects serialized as base64.
  - The browser deserializes the transaction and signs + sends it directly through the user's connected Wallet Standard wallet (Phantom, Solflare, or Backpack) via `@solana/wallet-adapter-react`.

## 2. Live Solana Devnet Verification Results

Verified against live `https://api.devnet.solana.com` (`solana-core 4.5.0-rc.1`):

- **macOS Node 22 IPv6 pitfall (fixed):** Node 22's `undici` `fetch` timed out after 10s hitting `api.devnet.solana.com:443` over IPv6 while IPv4 responded in < 1s. Calling `dns.setDefaultResultOrder("ipv4first")` in `web/app/api/drift/route.ts` resolved the timeout immediately.
- **Verified live on-chain devnet accounts:**
  - Drift Program ID: `dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH` (active)
  - Devnet `SOL-PERP` (`marketIndex: 0`): status `{ active: {} }`, oracle `3m6i4RFWEDw2Ft4tFHPJtYgmpPe21k56M3FHeWYrgGBz`
  - Devnet USDC mint: `8zGuJQqwhZafTah7Uc7Z4tXRnguqkn5KLFAP8oV6PHe2` (exists)
  - Drift `TokenFaucet` program: `V4v1mQiAdLz4qwckEb45WqHYceYizoib39cDBHSWfaB` (exists, executable)
- **Unsigned transaction builders verified against live devnet:**
  1. `faucet_usdc` (`TokenFaucet.createAssociatedTokenAccountAndMintToInstructions`): serialized cleanly (423 bytes).
  2. `init_and_deposit` (`getInitializeUserAccountIxs` + `getDepositInstruction` with `userInitialized: false`): serialized cleanly (586 bytes).
  3. `place_order` (`getPlacePerpOrderIx` with `getMarketOrderParams` for `SOL-PERP` `marketIndex: 0`): requires the user's Drift PDA to exist on-chain first (checked explicitly before building).
- **Devnet SOL Faucet limitation observed:**
  - Programmatic `connection.requestAirdrop` against `https://api.devnet.solana.com` returned `410 Gone: The RPC faucet is closed on this cluster. Request test SOL at https://faucet.solana.com`.
  - Therefore, automated end-to-end transaction broadcast from an unfunded ephemeral keypair could not get devnet SOL without manual faucet funding. The Trade page documents `https://faucet.solana.com` for devnet SOL and includes a 1-click button for Drift's devnet USDC `TokenFaucet`.
