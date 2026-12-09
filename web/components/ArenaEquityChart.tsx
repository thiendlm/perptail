"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ArenaEquitySeries } from "@/lib/types";
import { formatR, formatShortDate, formatUsd } from "@/lib/format";
import { useI18n } from "@/lib/i18n";

interface ArenaEquityChartProps {
  series: ArenaEquitySeries[];
  /** Deprecated: kept so older callers still compile (the legend now filters lines). */
  tradesBySlug?: Record<string, number>;
  selectedSlug?: string | null;
  onSelectAgent?: (slug: string) => void;
}

type RangeKey = "6h" | "24h" | "7d" | "all";
const RANGE_HOURS: Record<RangeKey, number | null> = {
  "6h": 6,
  "24h": 24,
  "7d": 24 * 7,
  all: null,
};

/** Track an element's pixel width so the SVG text keeps a readable size on phones. */
function useElementWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => setWidth(Math.max(280, Math.round(node.clientWidth)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

interface LineStyle {
  stroke: string;
  strokeWidth: number;
  dashArray?: string;
  marker: "circle" | "square" | "diamond";
}

/**
 * Strictly adheres to docs/DESIGN.md monochrome + Signal Lime + Muted Red + Amber palette.
 * Guardrail-ON agents always plot as SOLID lines; Guardrail-OFF controls plot as DASHED lines.
 * Canonical slugs keep the same stroke regardless of leaderboard sort order.
 */
function getAgentLineStyle(
  slug: string,
  guardrailEnabled: boolean,
  guardedIdx: number,
  rawIdx: number
): LineStyle {
  if (slug === "confluence-guarded") {
    return { stroke: "var(--accent)", strokeWidth: 2.6, marker: "circle" };
  }
  if (slug === "limit-pullback-regime") {
    return { stroke: "var(--text-primary)", strokeWidth: 2.0, marker: "square" };
  }
  if (slug === "funding-longtail") {
    return { stroke: "var(--warn)", strokeWidth: 2.0, marker: "diamond" };
  }
  if (slug === "confluence-raw") {
    return { stroke: "var(--loss)", strokeWidth: 2.0, dashArray: "7 4", marker: "circle" };
  }
  if (slug === "limit-pullback-raw") {
    return { stroke: "var(--text-muted)", strokeWidth: 1.9, dashArray: "3 4", marker: "square" };
  }
  if (guardrailEnabled) {
    if (guardedIdx === 0) {
      return { stroke: "var(--accent)", strokeWidth: 2.6, marker: "circle" };
    }
    if (guardedIdx === 1) {
      return { stroke: "var(--text-primary)", strokeWidth: 2.0, marker: "square" };
    }
    return { stroke: "var(--warn)", strokeWidth: 2.0, marker: "diamond" };
  }
  if (rawIdx === 0) {
    return { stroke: "var(--loss)", strokeWidth: 2.0, dashArray: "7 4", marker: "circle" };
  }
  return { stroke: "var(--text-muted)", strokeWidth: 1.9, dashArray: "3 4", marker: "square" };
}

export function ArenaEquityChart({ series }: ArenaEquityChartProps) {
  const { t } = useI18n();
  const [metric, setMetric] = useState<"equity" | "r">("equity");
  const [range, setRange] = useState<RangeKey>("all");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(820);

  const styledSeries = useMemo(() => {
    let guardedIdx = 0;
    let rawIdx = 0;
    return series.map((item) => {
      const style = getAgentLineStyle(
        item.slug,
        item.guardrail_enabled,
        item.guardrail_enabled ? guardedIdx++ : guardedIdx,
        !item.guardrail_enabled ? rawIdx++ : rawIdx
      );
      return { ...item, style };
    });
  }, [series]);

  // Whole-data time span, used to pick a range cutoff and to hide ranges longer than the data.
  const { spanMs, tMaxAll } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of styledSeries) {
      for (const p of s.points) {
        const ms = Date.parse(p.t);
        if (Number.isFinite(ms)) {
          lo = Math.min(lo, ms);
          hi = Math.max(hi, ms);
        }
      }
    }
    return Number.isFinite(lo) ? { spanMs: hi - lo, tMaxAll: hi } : { spanMs: 0, tMaxAll: 0 };
  }, [styledSeries]);

  const availableRanges = (["6h", "24h", "7d", "all"] as RangeKey[]).filter((key) => {
    const h = RANGE_HOURS[key];
    return h === null || spanMs > h * 3_600_000 * (key === "6h" ? 0.9 : 1);
  });
  const activeRange: RangeKey = availableRanges.includes(range) ? range : "all";
  const cutoff =
    RANGE_HOURS[activeRange] === null
      ? -Infinity
      : tMaxAll - (RANGE_HOURS[activeRange] as number) * 3_600_000;

  // Visible slice of every series (range filter; legend filter is applied when drawing).
  const sliced = useMemo(
    () =>
      styledSeries.map((s) => ({
        ...s,
        points: s.points.filter((p) => Date.parse(p.t) >= cutoff),
      })),
    [styledSeries, cutoff]
  );
  const drawn = sliced.filter((s) => !hidden.has(s.slug) && s.points.length > 0);

  const timestamps = useMemo(() => {
    const set = new Set<number>();
    for (const s of sliced) {
      if (hidden.has(s.slug)) continue;
      for (const p of s.points) {
        const ms = Date.parse(p.t);
        if (Number.isFinite(ms)) set.add(ms);
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [sliced, hidden]);

  const hasAnyPoints = styledSeries.some((s) => s.points.length > 0);
  if (!hasAnyPoints) {
    return (
      <div className="flex h-56 items-center justify-center bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
        {t("ch.noData")}
      </div>
    );
  }

  const getValue = (pt: { equity_usd: number; cumulative_r: number }) =>
    metric === "equity" ? pt.equity_usd : pt.cumulative_r;

  const baseline = metric === "equity" ? 10000 : 0;
  const allValues: number[] = [baseline];
  for (const s of drawn) for (const p of s.points) allValues.push(getValue(p));

  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const minPad = metric === "equity" ? 150 : 1.0;
  const pad = Math.max((rawMax - rawMin) * 0.14, minPad);
  const yMin = rawMin - pad;
  const yMax = rawMax + pad;

  const height = width < 520 ? 220 : 300;
  const margin = { top: 14, right: 16, bottom: 26, left: width < 520 ? 52 : 64 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const tMin = timestamps[0] ?? 0;
  const tMax = timestamps[timestamps.length - 1] ?? 1;
  const tSpan = Math.max(tMax - tMin, 1);
  const xByMs = (ms: number) => margin.left + ((ms - tMin) / tSpan) * plotW;
  const yScale = (val: number) =>
    margin.top + ((yMax - val) / Math.max(yMax - yMin, 0.0001)) * plotH;
  const baselineY = yScale(baseline);

  const yTicks = [yMax, baseline + (yMax - baseline) / 2, baseline, baseline - (baseline - yMin) / 2, yMin].filter(
    (v, i, arr) =>
      i === 0 || Math.abs(v - (arr[i - 1] ?? v)) > (metric === "equity" ? 40 : 0.25)
  );

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (timestamps.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const frac = Math.min(1, Math.max(0, (relX - margin.left) / plotW));
    setScrubMs(tMin + frac * tSpan);
  };

  /** Last point at or before `ms` (falls back to the latest point when not scrubbing). */
  const pointAt = (s: ArenaEquitySeries, ms: number | null) => {
    if (s.points.length === 0) return null;
    if (ms === null) return s.points[s.points.length - 1] ?? null;
    let best = s.points[0] ?? null;
    for (const pt of s.points) {
      if (Date.parse(pt.t) <= ms) best = pt;
      else break;
    }
    return best;
  };

  const toggleSeries = (slug: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else if (next.size < styledSeries.length - 1) next.add(slug); // keep at least one line
      return next;
    });

  const activeFocusSlug = hoveredSlug;
  const xLabels = timestamps.length <= 2 ? timestamps : [tMin, tMin + tSpan / 2, tMax];
  const segBtn = (active: boolean) =>
    `px-2.5 py-1 font-mono text-xs transition-colors ${
      active
        ? "bg-[var(--accent-strong)] font-semibold text-black"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div className="w-full">
      {/* Controls: range buttons + unit toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={t("ch.range")}
          className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
        >
          {availableRanges.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={activeRange === key}
              onClick={() => setRange(key)}
              className={segBtn(activeRange === key)}
            >
              {key === "all" ? t("ch.all") : key.toUpperCase()}
            </button>
          ))}
        </div>
        <div
          role="group"
          aria-label={t("ch.unit")}
          className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
        >
          <button type="button" aria-pressed={metric === "equity"} onClick={() => setMetric("equity")} className={segBtn(metric === "equity")}>
            {t("ch.equity")}
          </button>
          <button type="button" aria-pressed={metric === "r"} onClick={() => setMetric("r")} className={segBtn(metric === "r")}>
            {t("ch.cumR")}
          </button>
        </div>
      </div>

      {/* Clickable legend: show or hide a series. Values follow the scrub position. */}
      <ul className="mt-3 flex flex-wrap gap-x-1 gap-y-1" aria-label={t("ch.legendHint")}>
        {styledSeries.map((s, idx) => {
          const isHidden = hidden.has(s.slug);
          const pt = pointAt(sliced.find((x) => x.slug === s.slug) ?? s, scrubMs);
          return (
            <li key={s.slug}>
              <button
                type="button"
                aria-pressed={!isHidden}
                title={t("ch.legendHint")}
                onClick={() => toggleSeries(s.slug)}
                onMouseEnter={() => setHoveredSlug(s.slug)}
                onMouseLeave={() => setHoveredSlug(null)}
                className={`inline-flex items-center gap-2 border border-transparent px-2 py-1 text-left text-xs transition-opacity hover:border-[var(--border-strong)] ${
                  isHidden ? "opacity-40" : ""
                }`}
              >
                <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
                  #{idx + 1}
                </span>
                <span
                  className="inline-block w-4 shrink-0"
                  style={{
                    borderTopWidth: s.guardrail_enabled ? 3 : 2,
                    borderTopStyle: s.guardrail_enabled ? "solid" : "dashed",
                    borderTopColor: s.style.stroke,
                  }}
                />
                <span className="font-medium text-[var(--text-primary)]">{s.name}</span>
                <span className="font-mono text-xs text-[var(--text-muted)]">
                  {s.guardrail_enabled ? t("ch.on") : t("ch.off")}
                </span>
                {pt && !isHidden && (
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      pt.cumulative_r >= 0 ? "text-[var(--profit-text)]" : "text-[var(--loss-text)]"
                    }`}
                  >
                    {metric === "equity" ? formatUsd(pt.equity_usd) : formatR(pt.cumulative_r, 1)}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <div ref={wrapRef} className="mt-1 w-full">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={t("ch.aria")}
          onMouseMove={handleMove}
          onMouseLeave={() => setScrubMs(null)}
          className="block select-none"
        >
          {yTicks.map((tick, idx) => {
            const y = yScale(tick);
            const isBase = Math.abs(tick - baseline) < (metric === "equity" ? 1 : 0.01);
            return (
              <g key={idx}>
                <line
                  x1={margin.left}
                  x2={width - margin.right}
                  y1={y}
                  y2={y}
                  stroke={isBase ? "var(--border-strong)" : "var(--border-subtle)"}
                  strokeDasharray={isBase ? undefined : "3 3"}
                />
                <text x={margin.left - 8} y={y + 3} textAnchor="end" fill="var(--text-muted)" fontSize="11" fontFamily="var(--font-mono)">
                  {metric === "equity" ? `$${Math.round(tick).toLocaleString("en-US")}` : formatR(tick, 1)}
                </text>
              </g>
            );
          })}

          <line x1={margin.left} x2={width - margin.right} y1={baselineY} y2={baselineY} stroke="var(--border-strong)" strokeWidth="1.25" />

          {scrubMs !== null && (
            <g>
              <line x1={xByMs(scrubMs)} x2={xByMs(scrubMs)} y1={margin.top} y2={height - margin.bottom} stroke="var(--border-muted)" strokeDasharray="2 3" />
              <text x={Math.min(Math.max(xByMs(scrubMs), margin.left + 60), width - margin.right - 60)} y={margin.top + 10} textAnchor="middle" fill="var(--text-secondary)" fontSize="11" fontFamily="var(--font-mono)">
                {formatShortDate(new Date(scrubMs).toISOString())} UTC
              </text>
            </g>
          )}

          {/* Draw dashed (guardrail OFF) first so solid lines stay on top */}
          {[...drawn]
            .sort((a, b) => Number(a.guardrail_enabled) - Number(b.guardrail_enabled))
            .map((s) => {
              const isFocused = activeFocusSlug === s.slug;
              const isDimmed = activeFocusSlug !== null && !isFocused;
              const pathD = s.points
                .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${xByMs(Date.parse(pt.t)).toFixed(1)} ${yScale(getValue(pt)).toFixed(1)}`)
                .join(" ");
              const lastPt = s.points[s.points.length - 1]!;
              const lastX = xByMs(Date.parse(lastPt.t));
              const lastY = yScale(getValue(lastPt));
              return (
                <g key={s.slug} opacity={isDimmed ? 0.25 : 1} style={{ transition: "opacity 150ms ease" }}>
                  <path
                    d={pathD}
                    fill="none"
                    stroke={s.style.stroke}
                    strokeWidth={isFocused ? s.style.strokeWidth + 0.9 : s.style.strokeWidth}
                    strokeDasharray={s.style.dashArray}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {s.style.marker === "square" ? (
                    <rect x={lastX - 3} y={lastY - 3} width="6" height="6" fill={s.style.stroke} />
                  ) : s.style.marker === "diamond" ? (
                    <polygon points={`${lastX},${lastY - 4} ${lastX + 4},${lastY} ${lastX},${lastY + 4} ${lastX - 4},${lastY}`} fill={s.style.stroke} />
                  ) : (
                    <circle cx={lastX} cy={lastY} r="3.5" fill={s.style.stroke} />
                  )}
                </g>
              );
            })}

          {xLabels.map((ms, idx) => (
            <text
              key={idx}
              x={xByMs(ms)}
              y={height - 6}
              textAnchor={idx === 0 ? "start" : idx === xLabels.length - 1 ? "end" : "middle"}
              fill="var(--text-muted)"
              fontSize="11"
              fontFamily="var(--font-mono)"
            >
              {formatShortDate(new Date(ms).toISOString())}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}
