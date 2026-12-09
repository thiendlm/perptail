import { test } from "node:test";
import assert from "node:assert/strict";
import { computeGuardrailEdge } from "./arenaKpi.ts";

const row = (on: boolean, netR: number, n: number) => ({
  guardrail_enabled: on,
  net_r: netR,
  trades_count: n,
});

test("edge is hidden until both groups have 30+ settled trades", () => {
  const small = computeGuardrailEdge([row(true, 1, 10), row(false, 0.5, 40)]);
  assert.equal(small.enough, false);
  assert.equal(small.value, null);
  assert.equal(small.nOn, 10);
});

test("edge = mean net R ON minus mean net R OFF when both groups are big enough", () => {
  const edge = computeGuardrailEdge([
    row(true, 4, 20),
    row(true, 2, 15),
    row(false, -1, 30),
    row(false, 1, 5),
  ]);
  assert.equal(edge.enough, true);
  assert.equal(edge.value, 3 - 0);
});

test("a missing group never yields an edge", () => {
  assert.equal(computeGuardrailEdge([row(true, 1, 100)]).value, null);
});
