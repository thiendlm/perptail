import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTokenOptions, normalizeSymbol, suggestBinanceAlias } from "./analyzerSymbols.ts";

test("normalizeSymbol strips quote suffixes", () => {
  assert.equal(normalizeSymbol(" doge "), "DOGE");
  assert.equal(normalizeSymbol("dogeusdt"), "DOGE");
  assert.equal(normalizeSymbol("avax-perp"), "AVAX");
});

test("suggestBinanceAlias maps memecoins to the 1000 prefix and back", () => {
  assert.equal(suggestBinanceAlias("pepe"), "1000PEPE");
  assert.equal(suggestBinanceAlias("BONK"), "1000BONK");
  assert.equal(suggestBinanceAlias("1000SHIB"), "SHIB");
  assert.equal(suggestBinanceAlias("DOGE"), null);
});

test("buildTokenOptions puts monitor symbols first and removes duplicates", () => {
  const options = buildTokenOptions(["SOL", "jup", "SOL"]);
  assert.deepEqual(options.slice(0, 2), [
    { symbol: "SOL", group: "monitor" },
    { symbol: "JUP", group: "monitor" },
  ]);
  assert.equal(options.filter((o) => o.symbol === "SOL").length, 1);
  assert.ok(options.some((o) => o.symbol === "DOGE" && o.group === "more"));
});
