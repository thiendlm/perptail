"use client";

import { useCallback, useMemo, useRef, useState, type DragEvent } from "react";
import { AlertTriangle, FileJson, Upload } from "lucide-react";
import { ApiError, API_BASE_URL, postAuditImport } from "@/lib/api";
import {
  confirmedSignals,
  describeUpdate,
  isLowConfidence,
  toEditable,
  type EditableRow,
} from "@/lib/importAudit";
import type { ImportResponse, Signal } from "@/lib/types";
import demoExport from "@/fixtures/synthetic-telegram-export.json";

interface Props {
  /** Called with the confirmed signals; the page runs the audit and shows the results. */
  onRun: (signals: Signal[]) => void;
  running: boolean;
}

const DEFAULT_TZ = "Asia/Ho_Chi_Minh";

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TZ;
  } catch {
    return DEFAULT_TZ;
  }
}

export function ImportAudit({ onRun, running }: Props) {
  const [file, setFile] = useState<Blob | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [timezone, setTimezone] = useState(browserTimezone);
  const [useAi, setUseAi] = useState(true);
  const [chatId, setChatId] = useState<string>("");
  const [senderId, setSenderId] = useState<string>("");
  const [result, setResult] = useState<ImportResponse | null>(null);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (source: { file?: Blob; text?: string }, chat = "", sender = "") => {
      setBusy(true);
      setError(null);
      try {
        const res = await postAuditImport({
          file: source.file,
          text: source.text,
          timezone,
          chatId: chat || undefined,
          senderId: sender || undefined,
          useAi,
        });
        setResult(res);
        setRows(res.rows.map(toEditable));
        if (res.chat_id) setChatId(res.chat_id);
      } catch (err) {
        setResult(null);
        setRows([]);
        setError(
          err instanceof ApiError
            ? err.detail
            : `Failed to reach PerpTail API at ${API_BASE_URL}`
        );
      } finally {
        setBusy(false);
      }
    },
    [timezone, useAi]
  );

  const takeFile = (picked: File | Blob, name: string) => {
    setFile(picked);
    setFileName(name);
    setChatId("");
    setSenderId("");
    void load({ file: picked });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files?.[0];
    if (dropped) takeFile(dropped, dropped.name);
  };

  const tryDemo = () => {
    const blob = new Blob([JSON.stringify(demoExport)], { type: "application/json" });
    takeFile(blob, "synthetic-telegram-export.json (invented demo)");
  };

  const update = (rowId: string, patch: Partial<EditableRow>) =>
    setRows((current) =>
      current.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r))
    );

  const confirmed = useMemo(() => confirmedSignals(rows), [rows]);
  const problems = Object.keys(confirmed.errors).length;

  const cell = "pt-input w-full px-2 py-1 font-mono text-xs tabular-nums";

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-2 border border-dashed p-5 text-center ${
          dragging
            ? "border-[var(--accent)] bg-[var(--accent-bg)]"
            : "border-[var(--border-strong)] bg-[var(--bg-void)]"
        }`}
      >
        <FileJson className="h-6 w-6 text-[var(--accent)]" aria-hidden />
        <p className="text-sm text-[var(--text-body)]">
          Drop Telegram&apos;s <code className="font-mono text-xs">result.json</code> here
        </p>
        <p className="max-w-md text-xs text-[var(--text-muted)]">
          Telegram Desktop → chat menu → Export chat history → Format: JSON. Photos are not
          needed. The file is read in memory and never stored.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            className="pt-btn-ghost px-3 py-1.5 text-xs uppercase tracking-[0.08em]"
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="h-3 w-3" /> Choose file
          </button>
          <button
            type="button"
            className="pt-btn-outline px-3 py-1.5 text-xs"
            onClick={tryDemo}
          >
            Try the synthetic demo
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          aria-label="Telegram export file"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            if (picked) takeFile(picked, picked.name);
            e.target.value = "";
          }}
        />
        {fileName && (
          <p className="font-mono text-[11px] text-[var(--accent)]">Loaded: {fileName}</p>
        )}
      </div>

      <details className="text-xs text-[var(--text-secondary)]">
        <summary className="cursor-pointer uppercase tracking-[0.1em]">
          Or paste messages
        </summary>
        <textarea
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          rows={4}
          aria-label="Pasted messages"
          placeholder={"[01.12.2026 09:00]\nSOL long: 72-73 sl: 70 tp: 74.5-76-78"}
          className="pt-input mt-2 w-full font-mono text-xs"
        />
        <button
          type="button"
          disabled={busy || !pasted.trim()}
          className="pt-btn-ghost mt-2 px-3 py-1.5 text-xs uppercase tracking-[0.08em]"
          onClick={() => {
            setFile(null);
            setFileName(null);
            void load({ text: pasted });
          }}
        >
          Read pasted text
        </button>
        <p className="mt-1 text-[11px] text-[var(--text-muted)]">
          Pasting usually loses the post time. Add a stamp line like [01.12.2026 09:00] before
          a message, or set the time in the table.
        </p>
      </details>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-xs text-[var(--text-secondary)]">
          <span className="uppercase tracking-[0.1em]">Time zone of the export</span>
          <input
            type="text"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            list="import-timezones"
            spellCheck={false}
            className="pt-input mt-1 w-full font-mono text-xs"
          />
          <datalist id="import-timezones">
            <option value="UTC" />
            <option value="Asia/Ho_Chi_Minh" />
            <option value="Asia/Bangkok" />
            <option value="Europe/London" />
            <option value="America/New_York" />
          </datalist>
        </label>
        <label className="flex items-start gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={useAi}
            onChange={(e) => setUseAi(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            Let AI (Gemini) read messages the rules cannot. Only those message texts are
            sent, never names. Off = they come back empty for you to fill in.
          </span>
        </label>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 border border-[var(--loss-border)] bg-[var(--loss-bg)] p-3 text-xs text-[var(--loss-text)]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {busy && (
        <p className="font-mono text-xs text-[var(--text-muted)]">Reading messages…</p>
      )}

      {result && result.chats.length > 1 && (
        <label className="block text-xs text-[var(--text-secondary)]">
          <span className="uppercase tracking-[0.1em]">Chat</span>
          <select
            value={chatId}
            onChange={(e) => {
              setChatId(e.target.value);
              setSenderId("");
              if (file && e.target.value) void load({ file }, e.target.value);
            }}
            className="pt-input mt-1 w-full text-xs"
          >
            <option value="">Choose a chat…</option>
            {result.chats.map((c) => (
              <option key={c.chat_id} value={c.chat_id}>
                {c.name} ({c.messages} messages)
              </option>
            ))}
          </select>
        </label>
      )}

      {result && result.senders.length > 1 && (
        <label className="block text-xs text-[var(--text-secondary)]">
          <span className="uppercase tracking-[0.1em]">Only messages from</span>
          <select
            value={senderId}
            onChange={(e) => {
              setSenderId(e.target.value);
              if (file) void load({ file }, chatId, e.target.value);
            }}
            className="pt-input mt-1 w-full text-xs"
          >
            <option value="">Everyone</option>
            {result.senders.map((s) => (
              <option key={s.sender_id} value={s.sender_id}>
                {s.name} ({s.messages})
              </option>
            ))}
          </select>
        </label>
      )}

      {result && !result.needs_chat && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--text-secondary)]">
            <span>{result.stats.messages} messages</span>
            <span>{result.stats.signals_rules} read by rules</span>
            <span>{result.stats.signals_ai} read by AI</span>
            <span>{result.stats.unparsed} to fill in</span>
            <span>{result.stats.updates_linked} updates linked</span>
            {result.stats.updates_orphan > 0 && (
              <span>{result.stats.updates_orphan} updates not linked</span>
            )}
            {result.stats.truncated && (
              <span className="text-[var(--warn-text)]">showing the latest 200 only</span>
            )}
          </div>

          {rows.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)]">
              No signals found. Check the chat, sender and time zone, or use the Advanced tab.
            </p>
          ) : (
            <div className="overflow-x-auto border border-[var(--border-subtle)]">
              <table className="w-full min-w-[980px] border-collapse text-left text-xs">
                <thead className="bg-[var(--bg-surface-2)] text-[11px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                  <tr>
                    <th className="p-2">Use</th>
                    <th className="p-2">Posted (UTC)</th>
                    <th className="p-2">Symbol</th>
                    <th className="p-2">Side</th>
                    <th className="p-2">Entries</th>
                    <th className="p-2">Stop</th>
                    <th className="p-2">Targets</th>
                    <th className="p-2">Updates</th>
                    <th className="p-2">Message</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const low = isLowConfidence(r);
                    const err = confirmed.errors[r.rowId];
                    return (
                      <tr
                        key={r.rowId}
                        data-low-confidence={low ? "true" : undefined}
                        className={`border-t border-[var(--border-subtle)] align-top ${
                          low
                            ? "border-l-2 border-l-[var(--warn)] bg-[var(--warn-bg)]"
                            : ""
                        } ${r.include ? "" : "opacity-60"}`}
                      >
                        <td className="p-2">
                          <input
                            type="checkbox"
                            checked={r.include}
                            aria-label={`Include message ${r.msgId}`}
                            onChange={(e) => update(r.rowId, { include: e.target.checked })}
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="datetime-local"
                            value={r.postedAt}
                            aria-label="Posted at (UTC)"
                            onChange={(e) => update(r.rowId, { postedAt: e.target.value })}
                            className={cell}
                          />
                        </td>
                        <td className="p-2">
                          <input
                            value={r.symbol}
                            aria-label="Symbol"
                            onChange={(e) => update(r.rowId, { symbol: e.target.value })}
                            className={`${cell} w-20 uppercase`}
                          />
                        </td>
                        <td className="p-2">
                          <select
                            value={r.side}
                            aria-label="Side"
                            onChange={(e) =>
                              update(r.rowId, { side: e.target.value as EditableRow["side"] })
                            }
                            className={`${cell} w-[5.5rem]`}
                          >
                            <option value="">?</option>
                            <option value="long">long</option>
                            <option value="short">short</option>
                          </select>
                        </td>
                        <td className="p-2">
                          <input
                            value={r.entries}
                            aria-label="Entries"
                            onChange={(e) => update(r.rowId, { entries: e.target.value })}
                            className={`${cell} w-28`}
                          />
                          <label className="mt-1 flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                            <input
                              type="checkbox"
                              checked={r.entryNow}
                              onChange={(e) => update(r.rowId, { entryNow: e.target.checked })}
                            />
                            market now
                          </label>
                        </td>
                        <td className="p-2">
                          <input
                            value={r.stop}
                            aria-label="Stop"
                            onChange={(e) => update(r.rowId, { stop: e.target.value })}
                            className={`${cell} w-24`}
                          />
                        </td>
                        <td className="p-2">
                          <input
                            value={r.targets}
                            aria-label="Targets"
                            onChange={(e) => update(r.rowId, { targets: e.target.value })}
                            className={`${cell} w-36`}
                          />
                        </td>
                        <td className="p-2">
                          <div className="flex flex-wrap gap-1">
                            {r.updates.length === 0 && (
                              <span className="text-[var(--text-muted)]">none</span>
                            )}
                            {r.updates.map((u, i) => (
                              <span
                                key={`${u.msg_id}-${i}`}
                                title={u.note ?? u.raw_excerpt}
                                className={`pt-pill border ${
                                  u.confidence < 0.7
                                    ? "border-[var(--warn-border)] text-[var(--warn-text)]"
                                    : "border-[var(--border-strong)] text-[var(--text-secondary)]"
                                }`}
                              >
                                {describeUpdate(u)}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="max-w-[260px] p-2 text-[var(--text-secondary)]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`pt-pill border ${
                                r.source === "ai"
                                  ? "border-[var(--warn-border)] text-[var(--warn-text)]"
                                  : "border-[var(--border-strong)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {r.source === "ai" ? "AI" : "rules"} ·{" "}
                              {Math.round(r.confidence * 100)}%
                            </span>
                          </div>
                          <p className="mt-1 break-words font-mono text-[11px] leading-snug text-[var(--text-muted)]">
                            {r.rawExcerpt}
                          </p>
                          {r.issues.map((issue) => (
                            <p
                              key={issue}
                              className="mt-1 text-[11px] text-[var(--warn-text)]"
                            >
                              ⚠ {issue}
                            </p>
                          ))}
                          {err && (
                            <p className="mt-1 text-[11px] text-[var(--loss-text)]">
                              Fix before running: {err}
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {rows.length > 0 && (
            <button
              type="button"
              disabled={running || confirmed.signals.length === 0 || problems > 0}
              onClick={() => onRun(confirmed.signals)}
              className="pt-btn-primary w-full px-4 py-3 text-sm"
            >
              {running
                ? "Running Audit..."
                : problems > 0
                  ? `Fix ${problems} row${problems === 1 ? "" : "s"} to continue`
                  : `Run audit on ${confirmed.signals.length} confirmed signal${
                      confirmed.signals.length === 1 ? "" : "s"
                    }`}
            </button>
          )}
        </>
      )}
    </div>
  );
}
