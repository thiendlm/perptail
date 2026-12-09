"""Layer 1 of every agent: deterministic signal generators on 15m candles.

Five agents (see `AGENTS`). The same functions feed the 30-day backtest and the live forward
test, so a setup is identical in both. Nothing here fetches data or looks at the future: a
setup at bar `i` only uses bars up to `i`.

Candidates carry prices only; trades are simulated elsewhere (`perptail.arena.sim`) on
1-minute candles with the real engines. All rules below are generic technical rules written
for this project (no third-party indicator code, no channel data).
"""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, Literal

from perptail.confluence.indicator import (
    Bars,
    Settings,
    align_closed,
    atr,
    ema,
    rsi,
    run,
)
from perptail.models import Candle, resample

Side = Literal["long", "short"]
SIM_CONFLUENCE = "confluence"  # perptail.confluence.simulate.simulate
SIM_ENGINE = "engine"  # perptail.engine.simulate

DEFAULT_UNIVERSE = ("BTC", "ETH", "SOL", "JUP", "WIF", "HYPE")
# Solana tokens agent 5 may trade on GeckoTerminal breakouts (they must also pass token security).
LONGTAIL_SOLANA = ("JUP", "WIF")
BAR_MS = 15 * 60_000
COOLDOWN_BARS = 16  # one setup per side per 4h per symbol (avoids re-firing on the same move)
WARMUP_DAYS = 40  # 15m history before the window: EMA200 on 4h needs ~34 days
INITIAL_CAPITAL = 10_000.0
RISK_PCT = 0.01  # 1R = 1 % = $100


@dataclass(frozen=True)
class AgentSpec:
    """Who an agent is and which simulator / guardrail it uses."""

    slug: str
    name: str
    style: str
    description: str
    simulator: str
    guardrail_enabled: bool
    hold_hours: float  # horizon used for the funding-drag check
    config: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Candidate:
    """A setup posted at the close of a 15m bar (`signal_time_ms` = that close)."""

    agent: str
    symbol: str
    side: Side
    signal_time_ms: int
    ref_price: float  # close of the signal bar: the market price when it was posted
    entry: float  # market entry, or the average of the limit edges
    entry_edges: tuple[float, ...]  # () for a market entry
    stop: float
    targets: tuple[float, float, float]
    tp_split: tuple[float, ...] | None
    kind: str  # confluence | limit_pullback | funding_contrarian | gt_breakout
    note: str
    confidence: float | None = None
    hold_reason: str | None = None  # set when a filter says HOLD (no trade)


@dataclass
class SymbolData:
    """Everything layer 1 needs for one symbol."""

    symbol: str
    candles: list[Candle]  # closed 15m candles, oldest first
    funding_8h: list[tuple[int, float]] = field(default_factory=list)  # (time ms, rate / 8h)
    longtail_ok: bool = False  # Solana token that passed token security

    def funding_at(self, time_ms: int) -> float | None:
        """Last known funding rate (per 8h) at or before `time_ms`."""
        found = None
        for t, rate in self.funding_8h:
            if t > time_ms:
                break
            found = rate
        return found


# --- agents ---------------------------------------------------------------------------------
CONFLUENCE_RAW = Settings()  # min_conf 70, use_htf False, TP 0.75 / 1.5 / 2.25 R
CONFLUENCE_GUARDED = Settings(use_htf=True, tp1_rr=1.2, tp2_rr=2.0, tp3_rr=3.0)
PULLBACK = {"timeframe": "15m", "zone": "EMA20-EMA50", "stop_atr": 1.5, "trigger_atr": 0.75,
            "tp_r": [1.0, 2.0, 3.0], "tp_split": [0.5, 0.25, 0.25], "limit_expiry_days": 3,
            "max_hold_days": 7, "cooldown_bars": COOLDOWN_BARS}
FUNDING = {"funding_short_8h": 0.0005, "funding_long_8h": -0.0003, "rsi_overbought": 70.0,
           "rsi_oversold": 30.0, "stop_atr": 1.5, "tp_r": [1.0, 2.0, 3.0],
           "breakout_lookback": 20, "breakout_volume_x": 2.5, "cooldown_bars": COOLDOWN_BARS}


def _settings(s: Settings) -> dict[str, Any]:
    return {"min_conf": s.min_conf, "use_htf": s.use_htf, "tp_rr": [s.tp1_rr, s.tp2_rr, s.tp3_rr]}


AGENTS: tuple[AgentSpec, ...] = (
    AgentSpec(
        "confluence-raw", "Confluence Baseline", "Trend / momentum confluence, no filters",
        "PerpTail Confluence with its default settings (score >= 70, 15m + 30m, TP 0.75 / 1.5 / "
        "2.25R). Guardrail off: the control group; setups the guardrail would have blocked "
        "are logged.", SIM_CONFLUENCE, False, 24,
        {**_settings(CONFLUENCE_RAW), "htf": ["30m"]}),
    AgentSpec(
        "confluence-guarded", "Confluence HTF + AI", "Confluence + 1h/4h filter + AI + guardrail",
        "PerpTail Confluence with the 1h / 4h trend filter on (use_htf), TP 1.2 / 2.0 / 3.0R, a "
        "grounded AI gate (live only) and the hard risk guardrail.", SIM_CONFLUENCE, True, 24,
        {**_settings(CONFLUENCE_GUARDED), "htf": ["30m", "1h", "4h"], "ai_gate": "forward only"}),
    AgentSpec(
        "limit-pullback-raw", "Limit-Zone Pullback (Raw)", "Two limits in the EMA20-EMA50 zone",
        "When the 15m price pulls back toward EMA20, rest two limit orders at EMA20 and EMA50, "
        "stop 1.5 ATR beyond EMA50, TP 1R / 2R / 3R (50/25/25), both directions, no trend "
        "filter. Guardrail off.", SIM_ENGINE, False, 72, dict(PULLBACK)),
    AgentSpec(
        "limit-pullback-regime", "Limit-Zone + Regime", "Same limits, only with the 4h regime",
        "The same setups as the raw pullback agent, but LONG only when 4h EMA50 > EMA200 and "
        "SHORT only when 4h EMA50 < EMA200 (otherwise HOLD), plus the AI gate (live only) and "
        "the hard risk guardrail.", SIM_ENGINE, True, 72,
        {**PULLBACK, "regime": "4h EMA50 vs EMA200 of the asset", "ai_gate": "forward only"}),
    AgentSpec(
        "funding-longtail", "Funding & Long-Tail Native", "Funding contrarian + Solana breakouts",
        "(a) Funding contrarian: SHORT when funding > +0.05 % per 8h and 15m RSI(14) > 70, LONG "
        "when < -0.03 % per 8h and RSI < 30. (b) GeckoTerminal breakout on Solana long-tail "
        "tokens that pass token security: 15m close above the 20-bar high on > 2.5x average "
        "volume. Guardrail on.", SIM_CONFLUENCE, True, 24, {**FUNDING, "ai_gate": "forward only"}),
)
AGENT_BY_SLUG = {a.slug: a for a in AGENTS}


# --- helpers --------------------------------------------------------------------------------
def _levels(side: Side, entry: float, risk: float, rs: Sequence[float]) -> tuple[
        float, float, float]:
    sign = 1 if side == "long" else -1
    a, b, c = (entry + sign * risk * r for r in rs)
    return a, b, c


def _bars(candles: Sequence[Candle], interval: str = "15m") -> Bars:
    return Bars.from_candles(list(candles), interval)


# --- agents 1 and 2: PerpTail Confluence -----------------------------------------------------
def confluence_candidates(agent: str, data: SymbolData, settings: Settings,
                          htf: Sequence[str]) -> list[Candidate]:
    """Every Confluence signal on the 15m chart (`htf` are the extra timeframes)."""
    bars = _bars(data.candles)
    htf_bars = {i: _bars(resample(data.candles, i), i) for i in htf}
    result = run(bars, htf_bars, settings, chart_interval="15m")
    out = []
    for s in result.signals:
        side: Side = "long" if s.side == "LONG" else "short"
        out.append(Candidate(
            agent, data.symbol, side, s.close_time_ms, s.entry, s.entry, (), s.stop,
            (s.tp1, s.tp2, s.tp3), None, "confluence",
            f"Confluence {side} score {s.confidence:.0f}, ADX {s.adx:.1f}", s.confidence))
    return out


# --- agents 3 and 4: limit-zone pullback ------------------------------------------------------
def pullback_candidates(agent: str, data: SymbolData,
                        cfg: dict[str, Any] | None = None) -> list[Candidate]:
    """Two limits at EMA20 / EMA50 when the 15m close first comes back within 0.75 ATR of EMA20.

    Trend side by the EMAs themselves (EMA20 > EMA50 = long pullback, else short): this is a
    local 15m rule, the macro filter belongs to the regime agent.
    """
    cfg = cfg or PULLBACK
    c = data.candles
    close = [x.close for x in c]
    e20, e50 = ema(close, 20), ema(close, 50)
    a14 = atr([x.high for x in c], [x.low for x in c], close, 14)
    out: list[Candidate] = []
    last_bar = {"long": -10**9, "short": -10**9}
    for i in range(1, len(c)):
        vals = (e20[i], e50[i], a14[i], e20[i - 1], a14[i - 1])
        if any(math.isnan(v) for v in vals) or e20[i] == e50[i]:
            continue
        side: Side = "long" if e20[i] > e50[i] else "short"
        sign = 1 if side == "long" else -1
        now = sign * (close[i] - e20[i])
        before = sign * (close[i - 1] - e20[i - 1])
        near = cfg["trigger_atr"]
        if not (0 < now <= near * a14[i] and before > near * a14[i - 1]):
            continue
        if i - last_bar[side] < cfg["cooldown_bars"]:
            continue
        last_bar[side] = i
        edges = (e20[i], e50[i])
        average = sum(edges) / 2
        stop = e50[i] - sign * cfg["stop_atr"] * a14[i]
        risk = abs(average - stop)
        targets = _levels(side, average, risk, cfg["tp_r"])
        out.append(Candidate(
            agent, data.symbol, side, c[i].close_time_ms + 1, close[i], average, edges, stop,
            targets, tuple(cfg["tp_split"]), "limit_pullback",
            f"{side} pullback to EMA20 {e20[i]:.6g} / EMA50 {e50[i]:.6g}, ATR14 {a14[i]:.6g}"))
    return out


def regime_series(candles: Sequence[Candle]) -> list[str | None]:
    """'up' / 'down' / None for every 15m bar from the last closed 4h EMA50 vs EMA200."""
    h4 = _bars(resample(candles, "4h"), "4h")
    fast, slow = ema(h4.close, 50), ema(h4.close, 200)
    chart = _bars(candles)
    f = align_closed(chart.close_time_ms, h4.close_time_ms, fast)
    s = align_closed(chart.close_time_ms, h4.close_time_ms, slow)
    return [None if math.isnan(a) or math.isnan(b) or a == b else ("up" if a > b else "down")
            for a, b in zip(f, s, strict=True)]


def regime_filter(candidates: list[Candidate], data: SymbolData) -> list[Candidate]:
    """Agent 4: keep a setup only when the 4h regime agrees, else mark it HOLD."""
    regimes = regime_series(data.candles)
    index = {c.close_time_ms + 1: i for i, c in enumerate(data.candles)}
    out = []
    for cand in candidates:
        regime = regimes[index[cand.signal_time_ms]]
        wanted = "up" if cand.side == "long" else "down"
        if regime == wanted:
            out.append(cand)
            continue
        why = ("4h EMA50 and EMA200 not ready or equal" if regime is None else
               f"4h regime is {regime} (EMA50 {'>' if regime == 'up' else '<'} EMA200), "
               f"a {cand.side} setup is against it")
        out.append(replace(cand, hold_reason=why))
    return out


# --- agent 5: funding contrarian + long-tail breakout ----------------------------------------
def funding_candidates(agent: str, data: SymbolData,
                       cfg: dict[str, Any] | None = None) -> list[Candidate]:
    """(a) funding contrarian with RSI extreme, (b) 20-bar breakout on volume (Solana tokens)."""
    cfg = cfg or FUNDING
    c = data.candles
    close = [x.close for x in c]
    high = [x.high for x in c]
    volume = [x.volume for x in c]
    a14 = atr(high, [x.low for x in c], close, 14)
    r14 = rsi(close, 14)
    out: list[Candidate] = []
    last_bar = {("fund", "long"): -10**9, ("fund", "short"): -10**9, ("brk", "long"): -10**9}

    def fire(kind: str, side: Side, i: int, note: str) -> None:
        key = ("fund" if kind == "funding_contrarian" else "brk", side)
        if i - last_bar[key] < cfg["cooldown_bars"] or math.isnan(a14[i]):
            return
        last_bar[key] = i
        sign = 1 if side == "long" else -1
        entry = close[i]
        risk = cfg["stop_atr"] * a14[i]
        out.append(Candidate(
            agent, data.symbol, side, c[i].close_time_ms + 1, entry, entry, (),
            entry - sign * risk, _levels(side, entry, risk, cfg["tp_r"]), None, kind, note))

    def funding_state(i: int) -> Side | None:
        rate = data.funding_at(c[i].close_time_ms + 1)
        if rate is None or math.isnan(r14[i]):
            return None
        if rate > cfg["funding_short_8h"] and r14[i] > cfg["rsi_overbought"]:
            return "short"
        if rate < cfg["funding_long_8h"] and r14[i] < cfg["rsi_oversold"]:
            return "long"
        return None

    window = cfg["breakout_lookback"]
    for i in range(1, len(c)):
        state = funding_state(i)
        if state and state != funding_state(i - 1):  # first bar of the extreme, not every bar
            rate = data.funding_at(c[i].close_time_ms + 1) or 0.0
            fire("funding_contrarian", state, i,
                 f"funding {rate:+.4%} per 8h with RSI(14) {r14[i]:.1f}: contrarian {state}")
        if data.longtail_ok and i >= window and not math.isnan(volume[i]):
            average = sum(volume[i - window:i]) / window  # the 20 bars before this one
            if (close[i] > max(high[i - window:i]) and average > 0
                    and volume[i] > cfg["breakout_volume_x"] * average):
                fire("gt_breakout", "long", i,
                     f"close {close[i]:.6g} above the {window}-bar high on "
                     f"{volume[i] / average:.1f}x average volume")
    out.sort(key=lambda x: x.signal_time_ms)
    return out


# --- entry point ------------------------------------------------------------------------------
def generate(spec: AgentSpec, data: SymbolData) -> list[Candidate]:
    """All candidates of one agent on one symbol (oldest first)."""
    if spec.slug == "confluence-raw":
        return confluence_candidates(spec.slug, data, CONFLUENCE_RAW, ("30m",))
    if spec.slug == "confluence-guarded":
        return confluence_candidates(spec.slug, data, CONFLUENCE_GUARDED, ("30m", "1h", "4h"))
    if spec.slug == "limit-pullback-raw":
        return pullback_candidates(spec.slug, data)
    if spec.slug == "limit-pullback-regime":
        return regime_filter(pullback_candidates(spec.slug, data), data)
    if spec.slug == "funding-longtail":
        return funding_candidates(spec.slug, data)
    raise KeyError(spec.slug)


def evaluate_agent_at_bar(spec: AgentSpec, data: SymbolData, as_of_ms: int) -> list[Candidate]:
    """Candidates whose signal bar closed at or before as_of_ms, using only bars closed <= as_of_ms.

    The single decision entry point of the Arena: the backtest and the live daemon both call it,
    so live = backtest. Pure: no network, no clock. The history is cut to the bars closed at
    `as_of_ms` BEFORE any indicator runs, so nothing can see a later bar. Regime filters (4h
    EMA50/200, 1h/4h confluence trend, funding thresholds, token security) are inside
    `generate` and read only `data`.
    """
    closed = [c for c in data.candles if c.close_time_ms <= as_of_ms]
    funding = [(t, rate) for t, rate in data.funding_8h if t <= as_of_ms]
    cut = SymbolData(data.symbol, closed, funding, data.longtail_ok)
    return [c for c in generate(spec, cut) if c.signal_time_ms <= as_of_ms + 1]


Generator = Callable[[AgentSpec, SymbolData], list[Candidate]]
