"use client";

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { clusterApiUrl } from "@solana/web3.js";

/** Hard-coded Solana devnet cluster — never mainnet, never real funds. */
export const SOLANA_CLUSTER = "devnet" as const;
export const SOLANA_DEVNET_ENDPOINT = clusterApiUrl(SOLANA_CLUSTER);

export function SolanaProvider({ children }: { children: ReactNode }) {
  // Empty array automatically discovers Phantom, Solflare, Backpack via Wallet Standard.
  const wallets = useMemo(() => [], []);

  return (
    <ConnectionProvider endpoint={SOLANA_DEVNET_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
