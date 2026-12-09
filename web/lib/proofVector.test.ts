/**
 * Cross-language check: the shared vector in api/tests/fixtures/proof_vector.json must hash
 * to the same canonical JSON and SHA-256 here as in Python (`perptail.arena.proof`).
 * The fixture was produced by this file's functions; the Python test re-derives it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { canonicalizeJson, sha256Hex } from "./proofOfCheck.ts";

const vector = JSON.parse(
  readFileSync(new URL("../../api/tests/fixtures/proof_vector.json", import.meta.url), "utf8"),
) as { payload: unknown; canonical: string; sha256: string };

test("arena proof vector: canonical JSON matches the shared fixture", () => {
  assert.equal(canonicalizeJson(vector.payload), vector.canonical);
});

test("arena proof vector: SHA-256 matches the shared fixture", async () => {
  assert.equal(await sha256Hex(vector.canonical), vector.sha256);
});
