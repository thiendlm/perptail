import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { SolanaProvider } from "@/components/SolanaProvider";
import { AppShell } from "@/components/AppShell";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "PerpTail — Which perp signal is telling the truth?",
  description:
    "Audit perpetual-futures trade signals with CoinGecko market data, inspect real risk and funding drag, and sign orders on Solana Drift devnet only when guardrails pass.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="dark"
      className={`${inter.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider>
          <SolanaProvider>
            <AppShell>{children}</AppShell>
          </SolanaProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
