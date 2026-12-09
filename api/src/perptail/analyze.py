"""Analyzer: run PerpTail Confluence on recent candles and audit its own past signals.

- Chart candles: the CandleService (CoinGecko first). 15m bars are fetched once and merged
  into the chart timeframe and the 15m/30m bars the confidence score needs.
- Warm-up: 300 bars before the window so EMAs/ADX are settled at the first shown bar.
- Track record: every signal inside the window is replayed on 1-minute candles with the
  Confluence management (TP1 50 % + stop to entry, TP2 25 % + stop to TP1, TP3 25 %,
  24h time stop) and closed early when the opposite signal fires (the indicator flips).
  Fees maker 0.02 % / taker 0.05 %; funding from Binance settlement history if available.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from perptail.binance import Binance
from perptail.candles import CandleService
from perptail.confluence.indicator import Bars, Signal, run
from perptail.confluence.simulate import DAY_MS, Outcome, Plan, simulate
from perptail.http import UpstreamError
from perptail.markout import compute_markouts
from perptail.models import INTERVAL_MS, Candle, boundary, now_ms, resample, to_iso
from perptail.stats import TradeStat, summarise

TIMEFRAMES = ("5m", "15m", "30m", "1h", "4h")
WARMUP_BARS = 300
TP_SPLIT = [0.5, 0.25, 0.25]


def _num(value: float) -> float | None:
    return None if math.isnan(value) else value


def candle_json(c: Candle) -> dict[str, Any]:
    return {"t": to_iso(c.open_time_ms), "o": c.open, "h": c.high, "l": c.low, "c": c.close,
            "v": _num(c.volume)}


@dataclass
class Analyzer:
    candles: CandleService
    binance: Binance

    def analyze(self, symbol: str, tf: str, lookback_days: int) -> dict[str, Any]:
        if tf not in TIMEFRAMES:
            raise ValueError(f"tf must be one of {', '.join(TIMEFRAMES)}")
        symbol = symbol.strip().upper()
        end = boundary(now_ms(), tf)
        start = end - lookback_days * DAY_MS
        base = "5m" if tf == "5m" else "15m"
        warmup = WARMUP_BARS * max(INTERVAL_MS[tf], INTERVAL_MS["30m"])
        data = self.candles.get(symbol, base, start - warmup, end)
        series = {base: data.candles}
        for interval in {tf, "15m", "30m"} - {base}:
            series[interval] = resample(data.candles, interval)
        chart = series[tf]
        bars = Bars.from_candles(chart, tf)
        htf = {i: Bars.from_candles(series[i], i) for i in ("15m", "30m") if i != tf}
        result = run(bars, htf, chart_interval=tf)
        signals = [s for s in result.signals if s.open_time_ms >= start]
        outcomes, history_source, markouts = self.track_record(symbol, signals, end)
        shown = [c for c in chart if c.open_time_ms >= start]
        items = []
        for signal, outcome, marks in zip(signals, outcomes, markouts, strict=True):
            items.append({
                "t": to_iso(signal.open_time_ms), "entry_at": to_iso(signal.close_time_ms),
                "side": signal.side.lower(), "entry": signal.entry, "stop": signal.stop,
                "targets": [signal.tp1, signal.tp2, signal.tp3],
                "confidence": signal.confidence,
                "outcome": outcome.outcome if outcome else None,
                "real_r": outcome.net_r if outcome else None,
                "claimed_r": outcome.claimed_r if outcome else None,
                "markout_15m_r": marks["15m"], "markout_1h_r": marks["1h"],
                "markout_4h_r": marks["4h"],
            })
        latest = None
        if signals and outcomes[-1] is not None and outcomes[-1].outcome == "open":
            latest = to_signal(symbol, signals[-1])
        stats = [_stat(o, m) for o, m in zip(outcomes, markouts, strict=True) if o is not None]
        return {
            "symbol": symbol, "tf": tf, "lookback_days": lookback_days,
            "candles": [candle_json(c) for c in shown],
            "signals": items, "latest": latest, "history": summarise(stats),
            "source": data.source, "source_detail": data.detail,
            "history_candles": history_source,
        }

    def track_record(self, symbol: str, signals: list[Signal],
                     end: int) -> tuple[list[Outcome | None], str, list[dict[str, float | None]]]:
        """Replay each signal on 1-minute candles; also the 15m/1h/4h markouts in R."""
        if not signals:
            return [], "none", []
        first = signals[0].close_time_ms
        try:
            minutes = self.candles.get(symbol, "1m", first, end)
            candles, source = minutes.candles, f"1m:{minutes.detail}"
        except UpstreamError:
            return [None] * len(signals), "unavailable", [_NO_MARKOUT] * len(signals)
        try:
            funding = self.binance.funding_history(symbol, first, end)
        except UpstreamError:
            funding = []
        outcomes: list[Outcome | None] = []
        markouts: list[dict[str, float | None]] = []
        for i, signal in enumerate(signals):
            plan = Plan(signal.side, signal.entry, signal.stop, signal.tp1, signal.tp2,
                        signal.tp3)
            opposite = next((s for s in signals[i + 1:] if s.side != signal.side), None)
            reversal = (opposite.close_time_ms, opposite.entry) if opposite else None
            outcomes.append(simulate(plan, candles, signal.close_time_ms, reversal=reversal,
                                     funding=funding))
            if outcomes[-1].outcome == "no_data":
                markouts.append(_NO_MARKOUT)
                continue
            marks = compute_markouts(signal.side, signal.entry, signal.stop,
                                     signal.close_time_ms, candles)
            markouts.append({k: m.r for k, m in marks.items()})
        return outcomes, source, markouts


def to_signal(symbol: str, signal: Signal) -> dict[str, Any]:
    """A Confluence signal in the audit Signal format."""
    return {
        "symbol": symbol, "side": signal.side.lower(), "posted_at": to_iso(signal.close_time_ms),
        "entries": [signal.entry], "entry_now": False, "stop": signal.stop,
        "targets": [signal.tp1, signal.tp2, signal.tp3], "tp_split": TP_SPLIT,
        "leverage": None,
    }


_NO_MARKOUT: dict[str, float | None] = {"15m": None, "1h": None, "4h": None}


def _stat(outcome: Outcome, marks: dict[str, float | None]) -> TradeStat:
    filled = outcome.outcome != "no_data"
    closed = outcome.outcome not in {"open", "no_data"}
    return TradeStat(filled, closed, outcome.tp1_hit, outcome.net_r if closed else None,
                     outcome.claimed_r if closed else None, outcome.fees_r, outcome.funding_r,
                     outcome.exit_time_ms, marks["15m"], marks["1h"], marks["4h"])
