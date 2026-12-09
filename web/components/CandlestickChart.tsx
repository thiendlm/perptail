"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
import {
  formatPrice,
  formatR,
  formatShortDate,
  toUnixSeconds,
} from "@/lib/format";
import { useTheme } from "@/components/ThemeProvider";
import { useI18n } from "@/lib/i18n";

interface CandlestickChartProps {
  candles: Candle[];
  signals: ConfluenceSignalMarker[];
  latest: Signal | null;
}

interface HoveredInfo {
  time: number;
  candle?: Candle;
  signal?: ConfluenceSignalMarker;
}

function normalizeConfidencePct(raw: number): number {
  return raw <= 1 ? Math.round(raw * 100) : Math.round(raw);
}

export function CandlestickChart({
  candles,
  signals,
  latest,
}: CandlestickChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const { t } = useI18n();
  const [hovered, setHovered] = useState<HoveredInfo | null>(null);

  const signalByTime = useMemo(() => {
    const map = new Map<number, ConfluenceSignalMarker>();
    for (const s of signals) {
      const ts = toUnixSeconds(s.t);
      if (ts > 0) map.set(ts, s);
    }
    return map;
  }, [signals]);

  const candleByTime = useMemo(() => {
    const map = new Map<number, Candle>();
    for (const c of candles) {
      const ts = toUnixSeconds(c.t);
      if (ts > 0) map.set(ts, c);
    }
    return map;
  }, [candles]);

  const newestSignal =
    signals.length > 0 ? signals[signals.length - 1] ?? null : null;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isLight = theme === "light";
    const upColor = isLight ? "#3f5900" : "#c5ff4a";
    const downColor = isLight ? "#c22525" : "#ff5d5d";
    const entryColor = isLight ? "#0a0a0a" : "#ffffff";

    const chart = createChart(container, {
      width: container.clientWidth,
      height: 410,
      layout: {
        background: {
          type: ColorType.Solid,
          color: isLight ? "#ffffff" : "#060606",
        },
        textColor: isLight ? "#595959" : "#8f8f8f",
        fontFamily: "var(--font-mono)",
      },
      grid: {
        vertLines: { color: isLight ? "#ebebea" : "#1a1a1a" },
        horzLines: { color: isLight ? "#ebebea" : "#1a1a1a" },
      },
      crosshair: {
        vertLine: {
          color: isLight ? "#b4b4ae" : "#525252",
          labelBackgroundColor: isLight ? "#0a0a0a" : "#252525",
        },
        horzLine: {
          color: isLight ? "#b4b4ae" : "#525252",
          labelBackgroundColor: isLight ? "#0a0a0a" : "#252525",
        },
      },
      rightPriceScale: {
        borderColor: isLight ? "#d6d6d2" : "#2e2e2e",
      },
      timeScale: {
        borderColor: isLight ? "#d6d6d2" : "#2e2e2e",
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor,
      downColor,
      borderUpColor: upColor,
      borderDownColor: downColor,
      wickUpColor: upColor,
      wickDownColor: downColor,
    });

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

    // Compact arrow-only markers prevent label collisions on 30d views;
    // full signal metadata is shown on crosshair hover in the HUD bar above.
    const markers: SeriesMarker<Time>[] = signals
      .map((s) => ({
        time: toUnixSeconds(s.t) as UTCTimestamp,
        position:
          s.side === "long" ? ("belowBar" as const) : ("aboveBar" as const),
        color: s.side === "long" ? upColor : downColor,
        shape:
          s.side === "long" ? ("arrowUp" as const) : ("arrowDown" as const),
        size: 1,
      }))
      .sort((a, b) => (a.time as number) - (b.time as number));

    if (markers.length > 0) {
      createSeriesMarkers(candleSeries, markers);
    }

    if (latest) {
      const entry = latest.entries[0];
      if (entry !== undefined) {
        candleSeries.createPriceLine({
          price: entry,
          color: entryColor,
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          axisLabelVisible: true,
          title: "ENTRY",
        });
      }

      candleSeries.createPriceLine({
        price: latest.stop,
        color: downColor,
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "SL",
      });

      latest.targets.forEach((tp, idx) => {
        candleSeries.createPriceLine({
          price: tp,
          color: upColor,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: `TP${idx + 1}`,
        });
      });
    }

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || typeof param.time !== "number") {
        setHovered(null);
        return;
      }
      const ts = param.time;
      setHovered({
        time: ts,
        candle: candleByTime.get(ts),
        signal: signalByTime.get(ts),
      });
    });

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
  }, [candles, signals, latest, theme, candleByTime, signalByTime]);

  const activeSignal = hovered?.signal ?? newestSignal;

  return (
    <div className="space-y-2">
      {/* Crosshair / Signal inspection HUD (keeps chart candles completely legible) */}
      <div className="flex min-h-[36px] flex-wrap items-center justify-between gap-2 border border-[var(--border-subtle)] bg-[var(--bg-void)] px-3 py-1.5 font-mono text-xs tabular-nums">
        {hovered?.signal ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span
              className={`font-semibold uppercase ${
                hovered.signal.side === "long"
                  ? "text-[var(--profit-text)]"
                  : "text-[var(--loss-text)]"
              }`}
            >
              {hovered.signal.side} {normalizeConfidencePct(hovered.signal.confidence)}%
            </span>
            <span className="text-[var(--text-muted)]">
              {formatShortDate(hovered.signal.t)} UTC
            </span>
            <span className="text-[var(--text-body)]">
              {t("dw.entry")} {formatPrice(hovered.signal.entry)}
            </span>
            <span className="text-[var(--loss-text)]">
              {t("dw.sl")} {formatPrice(hovered.signal.stop)}
            </span>
            {hovered.signal.outcome && (
              <span className="text-[var(--text-secondary)]">
                {hovered.signal.outcome}
                {hovered.signal.real_r !== null &&
                hovered.signal.real_r !== undefined
                  ? ` (${formatR(hovered.signal.real_r)})`
                  : ""}
              </span>
            )}
          </div>
        ) : hovered?.candle ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--text-secondary)]">
            <span className="text-[var(--text-muted)]">
              {formatShortDate(hovered.candle.t)} UTC
            </span>
            <span>O {formatPrice(hovered.candle.o)}</span>
            <span>H {formatPrice(hovered.candle.h)}</span>
            <span>L {formatPrice(hovered.candle.l)}</span>
            <span className="text-[var(--text-primary)]">
              C {formatPrice(hovered.candle.c)}
            </span>
          </div>
        ) : activeSignal ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-[var(--text-muted)]">{t("an.latestMarker")}</span>
            <span
              className={`font-semibold uppercase ${
                activeSignal.side === "long"
                  ? "text-[var(--profit-text)]"
                  : "text-[var(--loss-text)]"
              }`}
            >
              {activeSignal.side} {normalizeConfidencePct(activeSignal.confidence)}%
            </span>
            <span className="text-[var(--text-muted)]">
              {formatShortDate(activeSignal.t)} UTC
            </span>
            <span className="text-[var(--text-body)]">
              {t("dw.entry")} {formatPrice(activeSignal.entry)}
            </span>
            <span className="text-[var(--loss-text)]">
              {t("dw.sl")} {formatPrice(activeSignal.stop)}
            </span>
          </div>
        ) : (
          <span className="text-[var(--text-muted)]">
            {t("an.hoverCandles")}
          </span>
        )}
        <span className="text-[var(--text-muted)]">
          {t("an.markersCount", { n: signals.length })}
        </span>
      </div>

      <div
        ref={containerRef}
        className="h-[410px] w-full overflow-hidden border border-[var(--border-subtle)]"
      />
    </div>
  );
}
