"use client";

/**
 * Tiny typed i18n: one dictionary per language, no library.
 * - English is the source of truth; VI and ZH must define every key (TypeScript enforces it).
 * - Only UI chrome is translated. Data values, token names and API text stay as they are.
 * - Use `{name}` placeholders and pass values: t("a.agents", { n: 5 }).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DICTIONARIES,
  interpolate,
  type Dictionary,
  type Lang,
  type TranslationKey,
} from "@/lib/locales/core";

export type { Dictionary, Lang, TranslationKey };

export const LANGUAGES: ReadonlyArray<{ code: Lang; label: string; html: string }> = [
  { code: "en", label: "EN", html: "en" },
  { code: "vi", label: "VI", html: "vi" },
  { code: "zh", label: "中文", html: "zh-Hans" },
];

const STORAGE_KEY = "perptail-lang";

export type TFunction = (
  key: TranslationKey,
  params?: Record<string, string | number>
) => string;

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: TFunction;
}

const I18nContext = createContext<I18nValue>({
  lang: "en",
  setLang: () => {},
  t: (key, params) => interpolate(DICTIONARIES.en[key], params),
});

function isLang(value: string | null): value is Lang {
  return value === "en" || value === "vi" || value === "zh";
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  // Start with "en" on server and first client render (no hydration mismatch), then read storage.
  const [lang, setLangState] = useState<Lang>("en");

  useEffect(() => {
    try {
      // A ?lang=vi link wins over the saved choice (handy for sharing a preview)
      const fromUrl = new URLSearchParams(window.location.search).get("lang");
      const saved = isLang(fromUrl) ? fromUrl : window.localStorage.getItem(STORAGE_KEY);
      if (isLang(saved)) setLangState(saved);
    } catch {
      // storage can be blocked: stay on English
    }
  }, []);

  useEffect(() => {
    const entry = LANGUAGES.find((l) => l.code === lang);
    document.documentElement.lang = entry?.html ?? "en";
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const t = useCallback<TFunction>(
    (key, params) => interpolate(DICTIONARIES[lang][key] ?? DICTIONARIES.en[key], params),
    [lang]
  );

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  return useContext(I18nContext);
}
