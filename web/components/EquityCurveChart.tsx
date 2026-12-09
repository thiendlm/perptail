"use client";

import type { AuditedTrade } from "@/lib/types";
import { formatR } from "@/lib/format";
import { useI18n } from "@/lib/i18n";

interface EquityCurveChartProps {
  trades: AuditedTrade[];
}

export function EquityCurveChart({ trades }: EquityCurveChartProps) {
  const { t: tr } = useI18n();
  // Match backend summary ordering: closed trades with settled real_r sorted by exit_at
  const closedTrades = trades
    .filter((t) => t.filled && t.real_r !== null)
    .sort((a, b) => {
      const ta = a.exit_at ? Date.parse(a.exit_at) : 0;
      const tb = b.exit_at ? Date.parse(b.exit_at) : 0;
      return ta - tb;
    });

  if (closedTrades.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
        {tr("eq.none")}
      </div>
    );
  }

  const claimedPoints: number[] = [0];
  const realPoints: number[] = [0];
  let claimedAcc = 0;
  let realAcc = 0;

  for (const t of closedTrades) {
    claimedAcc += t.claimed_r ?? 0;
    realAcc += t.real_r ?? 0;
    claimedPoints.push(Number(claimedAcc.toFixed(3)));
    realPoints.push(Number(realAcc.toFixed(3)));
  }

  const allValues = [...claimedPoints, ...realPoints];
  const minVal = Math.min(0, ...allValues);
  const maxVal = Math.max(0, ...allValues);
  const pad = Math.max((maxVal - minVal) * 0.15, 0.5);
  const yMin = minVal - pad;
  const yMax = maxVal + pad;

  const width = 680;
  const height = 220;
  const margin = { top: 18, right: 20, bottom: 28, left: 52 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const xScale = (idx: number) =>
    margin.left + (idx / Math.max(claimedPoints.length - 1, 1)) * plotW;
  const yScale = (val: number) =>
    margin.top + ((yMax - val) / Math.max(yMax - yMin, 0.0001)) * plotH;

  const toPath = (pts: number[]) =>
    pts
      .map(
        (v, i) =>
          `${i === 0 ? "M" : "L"} ${xScale(i).toFixed(1)} ${yScale(v).toFixed(1)}`
      )
      .join(" ");

  const zeroY = yScale(0);
  const realFinal = realPoints[realPoints.length - 1] ?? 0;
  const claimedFinal = claimedPoints[claimedPoints.length - 1] ?? 0;

  // Per docs/DESIGN.md: Claimed R in gray dashed, Real R in Signal Lime
  const claimedStroke = "var(--text-muted)";
  const realStroke = "var(--accent)";

  const yTicks = [yMax, (yMax + 0) / 2, 0, (yMin + 0) / 2, yMin].filter(
    (v, i, arr) => i === 0 || Math.abs(v - (arr[i - 1] ?? v)) > 0.2
  );

  return (
    <div className="w-full">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-5">
          <span className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
            <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-[var(--text-muted)]" />
            <span className="font-mono tabular-nums">
              {tr("au.claimedR")} ({formatR(claimedFinal)})
            </span>
          </span>
          <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
            <span className="inline-block h-0.5 w-5 bg-[var(--accent)]" />
            <span className="font-mono tabular-nums text-[var(--accent)]">
              {tr("au.realR")} ({formatR(realFinal)})
            </span>
          </span>
        </div>
        <span className="font-mono text-[11px] text-[var(--text-muted)]">
          {tr("eq.closed", { n: closedTrades.length })}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={tr("eq.aria")}
        className="h-56 w-full select-none"
      >
        {yTicks.map((tick, idx) => {
          const y = yScale(tick);
          return (
            <g key={idx}>
              <line
                x1={margin.left}
                x2={width - margin.right}
                y1={y}
                y2={y}
                stroke={
                  Math.abs(tick) < 0.01
                    ? "var(--border-strong)"
                    : "var(--border-subtle)"
                }
                strokeDasharray={Math.abs(tick) < 0.01 ? undefined : "3 3"}
                strokeWidth={Math.abs(tick) < 0.01 ? 1.25 : 1}
              />
              <text
                x={margin.left - 8}
                y={y + 3}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
                fontFamily="var(--font-mono)"
              >
                {formatR(tick, 1)}
              </text>
            </g>
          );
        })}

        <line
          x1={margin.left}
          x2={width - margin.right}
          y1={zeroY}
          y2={zeroY}
          stroke="var(--border-strong)"
          strokeWidth="1.25"
        />

        {/* Claimed R line (dashed gray) */}
        <path
          d={toPath(claimedPoints)}
          fill="none"
          stroke={claimedStroke}
          strokeWidth="2"
          strokeDasharray="6 4"
        />

        {/* Real R line (solid Signal Lime) */}
        <path
          d={toPath(realPoints)}
          fill="none"
          stroke={realStroke}
          strokeWidth="2.5"
        />

        <circle
          cx={xScale(claimedPoints.length - 1)}
          cy={yScale(claimedFinal)}
          r="3.5"
          fill={claimedStroke}
        />
        <circle
          cx={xScale(realPoints.length - 1)}
          cy={yScale(realFinal)}
          r="4"
          fill={realStroke}
        />

        <text
          x={margin.left}
          y={height - 6}
          textAnchor="start"
          fill="var(--text-muted)"
          fontSize="10"
          fontFamily="var(--font-mono)"
        >
          Trade #0
        </text>
        <text
          x={width - margin.right}
          y={height - 6}
          textAnchor="end"
          fill="var(--text-muted)"
          fontSize="10"
          fontFamily="var(--font-mono)"
        >
          Trade #{closedTrades.length}
        </text>
      </svg>
    </div>
  );
}
