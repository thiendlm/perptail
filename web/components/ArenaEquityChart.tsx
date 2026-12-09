"use client";

import { useMemo, useState } from "react";
import type { ArenaEquitySeries } from "@/lib/types";
import { formatR, formatShortDate, formatUsd } from "@/lib/format";

interface ArenaEquityChartProps {
  series: ArenaEquitySeries[];
  tradesBySlug?: Record<string, number>;
  selectedSlug?: string | null;
  onSelectAgent?: (slug: string) => void;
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
 */
function getAgentLineStyle(
  slug: string,
  guardrailEnabled: boolean,
  guardedIdx: number,
  rawIdx: number
): LineStyle {
  if (guardrailEnabled) {
    if (slug === "confluence-guarded" || guardedIdx === 0) {
      return { stroke: "var(--accent)", strokeWidth: 2.6, marker: "circle" };
    }
    if (slug === "limit-pullback-regime" || guardedIdx === 1) {
      return {
        stroke: "var(--text-primary)",
        strokeWidth: 2.0,
        marker: "square",
      };
    }
    return { stroke: "var(--warn)", strokeWidth: 2.0, marker: "diamond" };
  }
  if (slug === "confluence-raw" || rawIdx === 0) {
    return {
      stroke: "var(--loss)",
      strokeWidth: 2.0,
      dashArray: "7 4",
      marker: "circle",
    };
  }
  return {
    stroke: "var(--text-muted)",
    strokeWidth: 1.9,
    dashArray: "3 4",
    marker: "square",
  };
}

export function ArenaEquityChart({
  series,
  tradesBySlug,
  selectedSlug = null,
  onSelectAgent,
}: ArenaEquityChartProps) {
  const [metric, setMetric] = useState<"equity" | "r">("equity");
  const [hoveredSlug, setHoveredSlug] = useState<string | null>(null);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);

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

  // Unified sorted timeline across all 5 agents
  const timestamps = useMemo(() => {
    const set = new Set<string>();
    for (const s of styledSeries) {
      for (const p of s.points) {
        if (p.t) set.add(p.t);
      }
    }
    return Array.from(set).sort((a, b) => Date.parse(a) - Date.parse(b));
  }, [styledSeries]);

  const hasPoints =
    timestamps.length > 0 && styledSeries.some((s) => s.points.length > 0);

  if (!hasPoints) {
    return (
      <div className="flex h-56 items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
        No equity curve snapshots recorded yet for this mode.
      </div>
    );
  }

  const getValue = (pt: { equity_usd: number; cumulative_r: number }) =>
    metric === "equity" ? pt.equity_usd : pt.cumulative_r;

  const baseline = metric === "equity" ? 10000 : 0;
  const allValues: number[] = [baseline];
  for (const s of styledSeries) {
    for (const p of s.points) {
      allValues.push(getValue(p));
    }
  }

  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const spread = rawMax - rawMin;
  const minPad = metric === "equity" ? 150 : 1.0;
  const pad = Math.max(spread * 0.14, minPad);
  const yMin = rawMin - pad;
  const yMax = rawMax + pad;

  const width = 820;
  const height = 250;
  const margin = { top: 16, right: 20, bottom: 28, left: 66 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const tMin = Date.parse(timestamps[0] ?? "");
  const tMax = Date.parse(timestamps[timestamps.length - 1] ?? "");
  const tSpan = Math.max(tMax - tMin, 1);

  const xByTime = (iso: string, fallbackIdx: number, total: number) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || tMax === tMin) {
      return margin.left + (fallbackIdx / Math.max(total - 1, 1)) * plotW;
    }
    return margin.left + ((ms - tMin) / tSpan) * plotW;
  };

  const yScale = (val: number) =>
    margin.top + ((yMax - val) / Math.max(yMax - yMin, 0.0001)) * plotH;

  const baselineY = yScale(baseline);

  const yTicks = [
    yMax,
    baseline + (yMax - baseline) / 2,
    baseline,
    baseline - (baseline - yMin) / 2,
    yMin,
  ].filter(
    (v, i, arr) =>
      i === 0 ||
      Math.abs(v - (arr[i - 1] ?? v)) > (metric === "equity" ? 40 : 0.25)
  );

  const activeFocusSlug = hoveredSlug ?? selectedSlug;
  const activeTimestamp =
    scrubIdx !== null ? timestamps[scrubIdx] ?? null : null;

  const handleSvgPointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (timestamps.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * width;
    const frac = Math.min(1, Math.max(0, (relX - margin.left) / plotW));
    const idx = Math.round(frac * (timestamps.length - 1));
    setScrubIdx(idx);
  };

  const getPointAtTimestamp = (s: ArenaEquitySeries, iso: string | null) => {
    if (!iso || s.points.length === 0) {
      return s.points[s.points.length - 1] ?? null;
    }
    const targetMs = Date.parse(iso);
    let best = s.points[0] ?? null;
    for (const pt of s.points) {
      if (Date.parse(pt.t) <= targetMs) best = pt;
      else break;
    }
    return best;
  };

  const xLabelIndices =
    timestamps.length <= 2
      ? timestamps.map((_, i) => i)
      : [0, Math.floor((timestamps.length - 1) / 2), timestamps.length - 1];

  return (
    <div className="w-full space-y-3">
      {/* Chart header: legend key (Solid vs Dashed) + Equity/R toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-mono uppercase tracking-[0.12em] text-[var(--accent)]">
            <span className="inline-block h-[2.5px] w-5 bg-[var(--accent)]" />
            <span>Solid = Guardrail ON</span>
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono uppercase tracking-[0.12em] text-[var(--loss-text)]">
            <span className="inline-block h-0 w-5 border-t-2 border-dashed border-[var(--loss)]" />
            <span>Dashed = Guardrail OFF</span>
          </span>
          {activeTimestamp && (
            <span className="font-mono text-[var(--text-secondary)]">
              @ {formatShortDate(activeTimestamp)} UTC
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="Equity curve y-axis unit"
          className="inline-flex border border-[var(--border-strong)] bg-[var(--bg-surface-2)] p-0.5"
        >
          <button
            type="button"
            onClick={() => setMetric("equity")}
            aria-pressed={metric === "equity"}
            className={`px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] transition-colors ${
              metric === "equity"
                ? "bg-[var(--accent-strong)] font-semibold text-black"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            Equity ($)
          </button>
          <button
            type="button"
            onClick={() => setMetric("r")}
            aria-pressed={metric === "r"}
            className={`px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] transition-colors ${
              metric === "r"
                ? "bg-[var(--accent-strong)] font-semibold text-black"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            Cumulative R
          </button>
        </div>
      </div>

      {/* Interactive 5-agent HUD strip (updates on hover scrub; click focuses/opens agent) */}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-5">
        {styledSeries.map((s) => {
          const pt = getPointAtTimestamp(s, activeTimestamp);
          const isFocused = activeFocusSlug === s.slug;
          const isDimmed = activeFocusSlug !== null && !isFocused;
          return (
            <button
              key={s.slug}
              type="button"
              onMouseEnter={() => setHoveredSlug(s.slug)}
              onMouseLeave={() => setHoveredSlug(null)}
              onClick={() => onSelectAgent?.(s.slug)}
              className={`flex items-center justify-between gap-2 border px-2.5 py-1.5 text-left transition-colors ${
                isFocused
                  ? "border-[var(--accent)] bg-[var(--bg-surface-3)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] hover:border-[var(--border-strong)]"
              } ${isDimmed ? "opacity-55" : "opacity-100"}`}
            >
              <span className="min-w-0">
                <span className="flex items-center gap-1.5">
                  <span
                    className="inline-block w-3.5 shrink-0"
                    style={{
                      borderTopWidth: s.guardrail_enabled ? 2.5 : 2,
                      borderTopStyle: s.guardrail_enabled ? "solid" : "dashed",
                      borderTopColor: s.style.stroke,
                    }}
                  />
                  <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                    {s.name}
                  </span>
                </span>
                <span className="mt-0.5 block font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  {s.guardrail_enabled ? "Guardrail ON" : "Guardrail OFF"}
                </span>
              </span>
              <span className="shrink-0 text-right font-mono text-[11px] font-semibold tabular-nums">
                {pt ? (
                  <>
                    <span
                      className={
                        pt.cumulative_r >= 0
                          ? "text-[var(--profit-text)]"
                          : "text-[var(--loss-text)]"
                      }
                    >
                      {metric === "equity"
                        ? formatUsd(pt.equity_usd)
                        : formatR(pt.cumulative_r, 1)}
                    </span>
                    <span className="block text-[10px] font-normal text-[var(--text-muted)]">
                      {metric === "equity"
                        ? formatR(pt.cumulative_r, 1)
                        : formatUsd(pt.equity_usd)}
                      {tradesBySlug && tradesBySlug[s.slug] !== undefined
                        ? ` · n=${tradesBySlug[s.slug]}`
                        : ""}
                    </span>
                  </>
                ) : (
                  "—"
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Multi-agent SVG plot */}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Multi-agent equity curves comparing 3 guardrailed agents (solid lines) against 2 unfiltered control agents (dashed lines)"
        onMouseMove={handleSvgPointerMove}
        onMouseLeave={() => setScrubIdx(null)}
        className="h-44 w-full select-none sm:h-52"
      >
        {/* Y-axis gridlines + labels */}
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
                strokeWidth={isBase ? 1.25 : 1}
              />
              <text
                x={margin.left - 8}
                y={y + 3}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
                fontFamily="var(--font-mono)"
              >
                {metric === "equity"
                  ? `$${Math.round(tick).toLocaleString("en-US")}`
                  : formatR(tick, 1)}
              </text>
            </g>
          );
        })}

        {/* Baseline ($10,000 or 0R) */}
        <line
          x1={margin.left}
          x2={width - margin.right}
          y1={baselineY}
          y2={baselineY}
          stroke="var(--border-strong)"
          strokeWidth="1.25"
        />

        {/* Scrub crosshair */}
        {activeTimestamp && (
          <line
            x1={xByTime(activeTimestamp, scrubIdx ?? 0, timestamps.length)}
            x2={xByTime(activeTimestamp, scrubIdx ?? 0, timestamps.length)}
            y1={margin.top}
            y2={height - margin.bottom}
            stroke="var(--border-muted)"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
        )}

        {/* Draw dashed (Guardrail OFF) lines first, then solid (Guardrail ON) lines on top */}
        {[...styledSeries]
          .sort((a, b) => Number(a.guardrail_enabled) - Number(b.guardrail_enabled))
          .map((s) => {
            if (s.points.length === 0) return null;
            const isFocused = activeFocusSlug === s.slug;
            const isDimmed = activeFocusSlug !== null && !isFocused;
            const pathD = s.points
              .map((pt, idx) => {
                const x = xByTime(pt.t, idx, s.points.length);
                const y = yScale(getValue(pt));
                return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
              })
              .join(" ");
            const lastPt = s.points[s.points.length - 1]!;
            const lastX = xByTime(lastPt.t, s.points.length - 1, s.points.length);
            const lastY = yScale(getValue(lastPt));

            return (
              <g
                key={s.slug}
                opacity={isDimmed ? 0.25 : 1}
                style={{ transition: "opacity 150ms ease" }}
              >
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
                  <rect
                    x={lastX - 3}
                    y={lastY - 3}
                    width="6"
                    height="6"
                    fill={s.style.stroke}
                  />
                ) : s.style.marker === "diamond" ? (
                  <polygon
                    points={`${lastX},${lastY - 4} ${lastX + 4},${lastY} ${lastX},${lastY + 4} ${lastX - 4},${lastY}`}
                    fill={s.style.stroke}
                  />
                ) : (
                  <circle cx={lastX} cy={lastY} r="3.5" fill={s.style.stroke} />
                )}
              </g>
            );
          })}

        {/* X-axis UTC timestamps */}
        {xLabelIndices.map((idx) => {
          const iso = timestamps[idx];
          if (!iso) return null;
          const x = xByTime(iso, idx, timestamps.length);
          const anchor =
            idx === 0
              ? "start"
              : idx === timestamps.length - 1
                ? "end"
                : "middle";
          return (
            <text
              key={idx}
              x={x}
              y={height - 6}
              textAnchor={anchor}
              fill="var(--text-muted)"
              fontSize="10"
              fontFamily="var(--font-mono)"
            >
              {formatShortDate(iso)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
