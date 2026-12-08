"use client";

import { useEffect, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Candle, ConfluenceSignalMarker, Signal } from "@/lib/types";
import { toUnixSeconds } from "@/lib/format";
import { useTheme } from "@/components/ThemeProvider";

interface CandlestickChartProps {
  candles: Candle[];
  signals: ConfluenceSignalMarker[];
  latest: Signal | null;
}

export function CandlestickChart({
  candles,
  signals,
  latest,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isLight = theme === "light";
    const chart = createChart(container, {
      width: container.clientWidth,
      height: 400,
      layout: {
        background: {
          type: ColorType.Solid,
          color: isLight ? "#ffffff" : "#10151e",
        },
        textColor: isLight ? "#394861" : "#9aa7bd",
        fontFamily: "var(--font-mono)",
      },
      grid: {
        vertLines: { color: isLight ? "#edf1f7" : "#1a2232" },
        horzLines: { color: isLight ? "#edf1f7" : "#1a2232" },
      },
      rightPriceScale: {
        borderColor: isLight ? "#d5dfec" : "#232d3f",
      },
      timeScale: {
        borderColor: isLight ? "#d5dfec" : "#232d3f",
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: isLight ? "#15803d" : "#22c55e",
      downColor: isLight ? "#dc2626" : "#ef4444",
      borderUpColor: isLight ? "#15803d" : "#22c55e",
      borderDownColor: isLight ? "#dc2626" : "#ef4444",
      wickUpColor: isLight ? "#15803d" : "#22c55e",
      wickDownColor: isLight ? "#dc2626" : "#ef4444",
    });

    // Sort and deduplicate timestamps (lightweight-charts requires strictly ascending times)
    const candleMap = new Map<
      number,
      { time: UTCTimestamp; open: number; high: number; low: number; close: number }
    >();
    for (const c of candles) {
      const ts = toUnixSeconds(c.t);
      if (ts > 0) {
        candleMap.set(ts, {
          time: ts as UTCTimestamp,
          open: c.o,
          high: c.h,
          low: c.l,
          close: c.c,
        });
      }
    }
    const formattedCandles = Array.from(candleMap.values()).sort(
      (a, b) => a.time - b.time
    );

    if (formattedCandles.length > 0) {
      candleSeries.setData(formattedCandles);
    }

    // Plot PerpTail Confluence signal markers (API returns confidence on 0-100 scale)
    const markers: SeriesMarker<Time>[] = signals
      .map((s) => {
        const confPct =
          s.confidence <= 1
            ? Math.round(s.confidence * 100)
            : Math.round(s.confidence);
        return {
          time: toUnixSeconds(s.t) as UTCTimestamp,
          position:
            s.side === "long" ? ("belowBar" as const) : ("aboveBar" as const),
          color:
            s.side === "long"
              ? isLight
                ? "#15803d"
                : "#4ade80"
              : isLight
                ? "#dc2626"
                : "#f87171",
          shape:
            s.side === "long" ? ("arrowUp" as const) : ("arrowDown" as const),
          text: `${s.side.toUpperCase()} ${confPct}%`,
        };
      })
      .sort((a, b) => (a.time as number) - (b.time as number));

    if (markers.length > 0) {
      createSeriesMarkers(candleSeries, markers);
    }

    // Plot Entry / Stop / TP price lines for the latest active signal
    if (latest) {
      const entry = latest.entries[0];
      if (entry !== undefined) {
        candleSeries.createPriceLine({
          price: entry,
          color: isLight ? "#0284c7" : "#38bdf8",
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: "ENTRY",
        });
      }

      candleSeries.createPriceLine({
        price: latest.stop,
        color: isLight ? "#dc2626" : "#f87171",
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "SL",
      });

      latest.targets.forEach((tp, idx) => {
        candleSeries.createPriceLine({
          price: tp,
          color: isLight ? "#15803d" : "#4ade80",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `TP${idx + 1}`,
        });
      });
    }

    chart.timeScale().fitContent();

    const resizeObserver = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
    };
  }, [candles, signals, latest, theme]);

  return (
    <div
      ref={containerRef}
      className="h-[400px] w-full overflow-hidden rounded-md border border-[var(--border-subtle)]"
    />
  );
}
