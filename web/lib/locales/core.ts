/** Pure i18n helpers (no React, so `node --test` can load them). */
import { en } from "./en.ts";
import { vi } from "./vi.ts";
import { zh } from "./zh.ts";

export type Lang = "en" | "vi" | "zh";
export type TranslationKey = keyof typeof en;
export type Dictionary = Record<TranslationKey, string>;

export const DICTIONARIES: Record<Lang, Dictionary> = { en, vi, zh };

/** Fill `{name}` placeholders; unknown names are left as-is. */
export function interpolate(
  template: string,
  params?: Record<string, string | number>
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match
  );
}

/** Translate with English fallback. */
export function translate(
  lang: Lang,
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  return interpolate(DICTIONARIES[lang][key] ?? en[key], params);
}
