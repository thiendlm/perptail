"use client";

import type { AuditedTrade } from "@/lib/types";
import { formatR } from "@/lib/format";

interface EquityCurveChartProps {
  trades: AuditedTrade[];
}

export function EquityCurveChart({ trades }: EquityCurveChartProps) {
  const filledTrades = trades.filter((t) => t.filled);

  if (filledTrades.length === 0) {
    return (
      <div className="flex h-52 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-xs text-[var(--text-muted)]">
        No filled trades to plot.
      </div>
    );
  }

  // Build cumulative Claimed R and Real R series starting at 0R
  const claimedPoints: number[] = [0];
  const realPoints: number[] = [0];
  let claimedAcc = 0;
  let realAcc = 0;

  for (const t of filledTrades) {
    claimedAcc += t.claimed_r;
    realAcc += t.real_r;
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
  const realStroke = realFinal >= 0 ? "var(--profit)" : "var(--loss)";

  const yTicks = [yMax, (yMax + 0) / 2, 0, (yMin + 0) / 2, yMin].filter(
    (v, i, arr) => i === 0 || Math.abs(v - (arr[i - 1] ?? v)) > 0.2
  );

  return (
    <div className="w-full">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-[var(--warn)]" />
            Claimed R ({formatR(claimedFinal)})
          </span>
          <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)] font-medium">
            <span
              className="inline-block h-0.5 w-4"
              style={{ backgroundColor: realStroke }}
            />
            Real R ({formatR(realFinal)})
          </span>
        </div>
        <span className="font-mono text-[11px] text-[var(--text-muted)]">
          {filledTrades.length} filled trades
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Equity curve comparing Claimed R versus Real R"
        className="h-56 w-full select-none"
      >
        {/* Horizontal gridlines + Y labels */}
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

        {/* Zero line emphasis */}
        <line
          x1={margin.left}
          x2={width - margin.right}
          y1={zeroY}
          y2={zeroY}
          stroke="var(--border-strong)"
          strokeWidth="1.25"
        />

        {/* Claimed R line (dashed amber) */}
        <path
          d={toPath(claimedPoints)}
          fill="none"
          stroke="var(--warn)"
          strokeWidth="2"
          strokeDasharray="6 4"
        />

        {/* Real R line (solid profit/loss) */}
        <path
          d={toPath(realPoints)}
          fill="none"
          stroke={realStroke}
          strokeWidth="2.5"
        />

        {/* End dots */}
        <circle
          cx={xScale(claimedPoints.length - 1)}
          cy={yScale(claimedFinal)}
          r="3.5"
          fill="var(--warn)"
        />
        <circle
          cx={xScale(realPoints.length - 1)}
          cy={yScale(realFinal)}
          r="4"
          fill={realStroke}
        />

        {/* X axis labels */}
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
          Trade #{filledTrades.length}
        </text>
      </svg>
    </div>
  );
}
