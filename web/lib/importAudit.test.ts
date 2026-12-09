/** Offline tests for lib/importAudit.ts (all rows are invented). */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  confirmedSignals,
  inputToIso,
  parseLevels,
  toEditable,
  toSignal,
} from "./importAudit.ts";
import type { ImportRow } from "./types.ts";

function row(over: Partial<ImportRow> = {}): ImportRow {
  return {
    msg_id: 1,
    row_id: "1",
    posted_at: "2026-12-01T02:00:00Z",
    raw_excerpt: "SOL long: 72-73 sl: 70 tp: 74.5-76",
    parsed: null,
    draft: {
      symbol: "SOL",
      side: "long",
      entries: [72, 73],
      entry_now: false,
      stop: 70,
      targets: [74.5, 76],
      leverage: null,
    },
    updates: [
      {
        action: "take_profit_partial",
        at: "2026-12-01T13:15:00Z",
        pct: 50,
        price: null,
        msg_id: 4,
        confidence: 0.9,
        raw_excerpt: "chốt 50% SOL",
        note: null,
      },
    ],
    confidence: 0.92,
    source: "rules",
    issues: [],
    ...over,
  };
}

test("parseLevels reads ranges, slashes and commas", () => {
  assert.deepEqual(parseLevels("180-182"), [180, 182]);
  assert.deepEqual(parseLevels("186/190/195"), [186, 190, 195]);
  assert.deepEqual(parseLevels("0.25, 0.3"), [0.25, 0.3]);
  assert.equal(parseLevels("12abc"), null);
  assert.deepEqual(parseLevels(""), []);
});

test("time input is UTC and validated", () => {
  assert.equal(inputToIso("2026-12-01T02:00"), "2026-12-01T02:00:00Z");
  assert.equal(inputToIso(""), null);
  assert.equal(inputToIso("2026-13-01T02:00"), null);
});

test("a complete row becomes a signal with its updates", () => {
  const edit = toEditable(row({ parsed: {} as never }));
  assert.equal(edit.include, true);
  const result = toSignal(edit);
  assert.ok("signal" in result);
  if ("signal" in result) {
    assert.deepEqual(result.signal.entries, [72, 73]);
    assert.equal(result.signal.posted_at, "2026-12-01T02:00:00Z");
    assert.equal(result.signal.updates?.[0]?.action, "take_profit_partial");
    assert.equal(result.signal.updates?.[0]?.pct, 50);
    assert.equal("raw_excerpt" in (result.signal.updates?.[0] ?? {}), false);
  }
});

test("low confidence and unparsed rows start unchecked", () => {
  assert.equal(toEditable(row({ parsed: {} as never, confidence: 0.5 })).include, false);
  assert.equal(toEditable(row({ parsed: null })).include, false);
});

test("edits are validated before the audit runs", () => {
  const base = toEditable(row({ parsed: {} as never }));
  assert.deepEqual(toSignal({ ...base, stop: "75" }), { error: "stop on the wrong side" });
  assert.deepEqual(toSignal({ ...base, targets: "72" }), { error: "target on the wrong side" });
  assert.deepEqual(toSignal({ ...base, symbol: "" }), { error: "symbol" });
  assert.deepEqual(toSignal({ ...base, postedAt: "" }), { error: "time" });
  assert.deepEqual(toSignal({ ...base, entries: "", entryNow: false }), {
    error: "entry or now",
  });
  const short = toSignal({ ...base, side: "short", stop: "75", entries: "72-73", targets: "70" });
  assert.ok("signal" in short);
});

test("confirmedSignals counts only included rows and reports problems", () => {
  const good = toEditable(row({ parsed: {} as never }));
  const bad = { ...toEditable(row({ row_id: "2", parsed: {} as never })), stop: "99" };
  const off = { ...toEditable(row({ row_id: "3" })), include: false };
  const out = confirmedSignals([good, bad, off]);
  assert.equal(out.signals.length, 1);
  assert.deepEqual(Object.keys(out.errors), ["2"]);
});
