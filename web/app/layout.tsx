import type { Metadata } from "next";
import { Inter_Tight, JetBrains_Mono, PT_Serif } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import { SolanaProvider } from "@/components/SolanaProvider";
import { LanguageProvider } from "@/lib/i18n";
import { AppShell } from "@/components/AppShell";

const ptSerif = PT_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-pt-serif",
  display: "swap",
});

const interTight = Inter_Tight({
  subsets: ["latin"],
  variable: "--font-inter-tight",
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
      className={`${ptSerif.variable} ${interTight.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider>
          <LanguageProvider>
            <SolanaProvider>
              <AppShell>{children}</AppShell>
            </SolanaProvider>
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
