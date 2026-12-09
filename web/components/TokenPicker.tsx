"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export interface TokenOption {
  symbol: string;
  /** "monitor" = symbol the API already tracks; "more" = extra well-known Binance perp. */
  group: "monitor" | "more";
}

interface TokenPickerProps {
  active: string;
  options: TokenOption[];
  onSelect: (symbol: string) => void;
}

/** Searchable combobox. Free text is always accepted: any Binance USDT-M ticker works. */
export function TokenPicker({ active, options, onSelect }: TokenPickerProps) {
  const { t } = useI18n();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);

  const typed = query.trim().toUpperCase().replace(/(USDT|-PERP)$/, "");
  const matches = useMemo(() => {
    const starts = options.filter((o) => o.symbol.startsWith(typed));
    const contains = options.filter((o) => !o.symbol.startsWith(typed) && o.symbol.includes(typed));
    return [...starts, ...contains].slice(0, 8);
  }, [options, typed]);
  const exact = options.some((o) => o.symbol === typed);
  const showTyped = typed.length > 0 && !exact;
  // Entries in display order: the typed free-text entry first, then list matches.
  const entries: string[] = [...(showTyped ? [typed] : []), ...matches.map((m) => m.symbol)];

  const choose = (symbol: string) => {
    if (!symbol) return;
    onSelect(symbol);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setCursor((c) => Math.min(c + 1, Math.max(entries.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(entries[cursor] ?? typed);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  return (
    <div className="relative w-full max-w-md">
      <label className="mb-1 block text-xs text-[var(--text-secondary)]" htmlFor={`${listId}-input`}>
        {t("an.pickerLabel")}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
        <input
          id={`${listId}-input`}
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder={`${active} · ${t("an.pickerPh")}`}
          title={t("an.searchTitle")}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          className="pt-input w-full pl-9 font-mono uppercase placeholder:normal-case"
        />
      </div>

      {open && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto border border-[var(--border-strong)] bg-[var(--bg-surface-3)] py-1 text-sm"
        >
          {showTyped && (
            <li
              role="option"
              aria-selected={cursor === 0}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(typed);
              }}
              className={`cursor-pointer px-3 py-2 ${cursor === 0 ? "bg-[var(--bg-surface-2)]" : ""}`}
            >
              <span className="font-mono font-semibold text-[var(--accent)]">{t("an.useTyped", { sym: typed })}</span>
              <span className="mt-0.5 block text-[11px] text-[var(--text-muted)]">{t("an.useTypedHint")}</span>
            </li>
          )}
          {matches.length === 0 && !showTyped && (
            <li className="px-3 py-2 text-xs text-[var(--text-muted)]">{t("an.noMatch")}</li>
          )}
          {matches.map((m, i) => {
            const idx = i + (showTyped ? 1 : 0);
            return (
              <li
                key={m.symbol}
                role="option"
                aria-selected={cursor === idx}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(m.symbol);
                }}
                className={`flex cursor-pointer items-center justify-between px-3 py-1.5 ${
                  cursor === idx ? "bg-[var(--bg-surface-2)]" : ""
                }`}
              >
                <span className="font-mono font-medium text-[var(--text-primary)]">{m.symbol}</span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  {m.group === "monitor" ? t("an.groupMonitor") : t("an.groupMore")}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
