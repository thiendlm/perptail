import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: [
    "@drift-labs/sdk",
    "@coral-xyz/anchor",
    "@solana/web3.js",
    "@solana/spl-token",
    "@grpc/grpc-js",
    "helius-laserstream",
    "solana-bankrun",
    "anchor-bankrun",
  ],
};

export default nextConfig;
