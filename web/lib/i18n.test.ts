import { test } from "node:test";
import assert from "node:assert/strict";
import { DICTIONARIES, interpolate, translate } from "./locales/core.ts";

test("every language defines exactly the English keys", () => {
  const keys = Object.keys(DICTIONARIES.en).sort();
  for (const lang of ["vi", "zh"] as const) {
    assert.deepEqual(Object.keys(DICTIONARIES[lang]).sort(), keys, lang);
  }
});

test("translations keep the same {placeholders} as English", () => {
  const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
  for (const [key, en] of Object.entries(DICTIONARIES.en)) {
    for (const lang of ["vi", "zh"] as const) {
      const value = (DICTIONARIES[lang] as Record<string, string>)[key] ?? "";
      assert.ok(value.length > 0, `${lang}:${key} is empty`);
      assert.equal(placeholders(value), placeholders(en), `${lang}:${key}`);
    }
  }
});

test("interpolate fills known names and keeps unknown ones", () => {
  assert.equal(interpolate("{a} and {b}", { a: 1 }), "1 and {b}");
  assert.equal(translate("vi", "a.h1b"), "BẬT");
});
