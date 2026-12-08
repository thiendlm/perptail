/** Offline tests for lib/carryOver.ts. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { carryHistoricalSetup, stopOnCorrectSide } from "./carryOver.ts";

test("owner case: stale BTC short (entry 60,007.3, SL 61,500) re-anchored at 47,600", () => {
  const carried = carryHistoricalSetup({
    side: "short",
    originalEntry: 60007.3,
    stop: 61500,
    targets: [59000, 57000, 55000],
    marketPrice: 47600,
  });
  assert.equal(carried.entry, 47600);
  // The stop is still above the price (correct side for a short) but every target is now a loss.
  assert.equal(carried.stopOk, true);
  assert.deepEqual(carried.targets, []);
  assert.deepEqual(carried.droppedTargets, [59000, 57000, 55000]);
});

test("long whose stop is now above the market is flagged", () => {
  const carried = carryHistoricalSetup({
    side: "long",
    originalEntry: 72.5,
    stop: 70,
    targets: [74.5, 76, 78],
    marketPrice: 59.3,
  });
  assert.equal(carried.stopOk, false);
  assert.deepEqual(carried.targets, [74.5, 76, 78]);
});

test("stopOnCorrectSide", () => {
  assert.ok(stopOnCorrectSide("long", 100, 95));
  assert.ok(!stopOnCorrectSide("long", 100, 105));
  assert.ok(stopOnCorrectSide("short", 100, 105));
  assert.ok(!stopOnCorrectSide("short", 100, 100));
});
