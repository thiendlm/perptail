"""PerpTail Confluence: the signal engine (trend + momentum + volume + volatility score).

Behaviour follows the owner's Pine v6 indicator bar for bar; only the parts that decide
Buy/Sell and the trade levels are here (no drawings).

Conventions:
- A "series" is a plain ``list[float]``; ``math.nan`` plays the role of Pine's ``na``.
  Comparisons with nan are False, which matches Pine's behaviour for ``na``.
- ``ta.ema`` / ``ta.rma`` are seeded with the SMA of the first ``length`` valid values,
  like the Pine built-ins, so they are nan for the first ``length - 1`` bars.
- Higher-timeframe values (``request.security(..., lookahead_off)``) are taken from the
  last higher-timeframe bar whose close time is <= the chart bar's close time. That is
  what TradingView shows on *historical* bars. On a live chart TradingView shows the
  still-forming higher-timeframe bar instead (repaint), so live signals can differ.
"""

from __future__ import annotations

import math
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass, field

from perptail.models import INTERVAL_MS, Candle

NAN = math.nan
Series = list[float]


def nz(value: float, default: float = 0.0) -> float:
    """Pine ``nz``: replace nan by a default."""
    return default if math.isnan(value) else value


# ---------------------------------------------------------------------------
# Pine ta.* building blocks
# ---------------------------------------------------------------------------

def sma(src: Sequence[float], length: int) -> Series:
    """ta.sma: nan until ``length`` valid values are in the window."""
    out = [NAN] * len(src)
    for i in range(length - 1, len(src)):
        window = src[i - length + 1:i + 1]
        if not any(math.isnan(v) for v in window):
            out[i] = sum(window) / length
    return out


def _smoothed(src: Sequence[float], length: int, alpha: float) -> Series:
    seed = sma(src, length)
    out = [NAN] * len(src)
    prev = NAN
    for i, value in enumerate(src):
        if math.isnan(prev):
            prev = seed[i]
        else:
            prev = alpha * value + (1 - alpha) * prev
        out[i] = prev
    return out


def ema(src: Sequence[float], length: int) -> Series:
    """ta.ema with alpha 2/(length+1), seeded with an SMA."""
    return _smoothed(src, length, 2 / (length + 1))


def rma(src: Sequence[float], length: int) -> Series:
    """ta.rma (Wilder) with alpha 1/length, seeded with an SMA."""
    return _smoothed(src, length, 1 / length)


def stdev(src: Sequence[float], length: int) -> Series:
    """ta.stdev with biased=true (population standard deviation)."""
    mean = sma(src, length)
    out = [NAN] * len(src)
    for i in range(length - 1, len(src)):
        if not math.isnan(mean[i]):
            window = src[i - length + 1:i + 1]
            out[i] = math.sqrt(sum((v - mean[i]) ** 2 for v in window) / length)
    return out


def rolling_sum(src: Sequence[float], length: int) -> Series:
    """math.sum over the last ``length`` bars."""
    return [v * length if not math.isnan(v) else NAN for v in sma(src, length)]


def highest(src: Sequence[float], length: int) -> Series:
    """ta.highest including the current bar."""
    return [max(src[i - length + 1:i + 1]) if i >= length - 1 else NAN for i in range(len(src))]


def lowest(src: Sequence[float], length: int) -> Series:
    """ta.lowest including the current bar."""
    return [min(src[i - length + 1:i + 1]) if i >= length - 1 else NAN for i in range(len(src))]


def true_range(high: Sequence[float], low: Sequence[float], close: Sequence[float],
               handle_na: bool) -> Series:
    """ta.tr(handle_na). On the first bar it is high-low when handle_na, else nan."""
    out = []
    for i in range(len(high)):
        if i == 0:
            out.append(high[0] - low[0] if handle_na else NAN)
        else:
            out.append(max(high[i] - low[i], abs(high[i] - close[i - 1]),
                           abs(low[i] - close[i - 1])))
    return out


def atr(high: Sequence[float], low: Sequence[float], close: Sequence[float],
        length: int) -> Series:
    """ta.atr = rma(ta.tr(true), length)."""
    return rma(true_range(high, low, close, True), length)


def fixnan(src: Sequence[float]) -> Series:
    """Replace nan with the last valid value."""
    out, last = [], NAN
    for value in src:
        if not math.isnan(value):
            last = value
        out.append(last)
    return out


def dmi(high: Sequence[float], low: Sequence[float], close: Sequence[float],
        di_length: int, adx_smoothing: int) -> tuple[Series, Series, Series]:
    """ta.dmi -> (+DI, -DI, ADX), following the reference Pine implementation."""
    plus_dm, minus_dm = [NAN], [NAN]
    for i in range(1, len(high)):
        up = high[i] - high[i - 1]
        down = low[i - 1] - low[i]
        plus_dm.append(up if up > down and up > 0 else 0.0)
        minus_dm.append(down if down > up and down > 0 else 0.0)
    trur = rma(true_range(high, low, close, False), di_length)
    rp, rm = rma(plus_dm, di_length), rma(minus_dm, di_length)
    plus = fixnan([100 * p / t if t else NAN for p, t in zip(rp, trur, strict=True)])
    minus = fixnan([100 * m / t if t else NAN for m, t in zip(rm, trur, strict=True)])
    ratio = []
    for p, m in zip(plus, minus, strict=True):
        total = p + m
        ratio.append(abs(p - m) / (1 if total == 0 else total))
    adx = [100 * v for v in rma(ratio, adx_smoothing)]
    return plus, minus, adx


def rsi(src: Sequence[float], length: int) -> Series:
    """ta.rsi with Wilder smoothing."""
    gains, losses = [NAN], [NAN]
    for i in range(1, len(src)):
        change = src[i] - src[i - 1]
        gains.append(max(change, 0.0))
        losses.append(max(-change, 0.0))
    up, down = rma(gains, length), rma(losses, length)
    out = []
    for u, d in zip(up, down, strict=True):
        if math.isnan(u) or math.isnan(d):
            out.append(NAN)
        else:
            out.append(100.0 if d == 0 else 0.0 if u == 0 else 100 - 100 / (1 + u / d))
    return out


def crossover(a: Sequence[float], b: Sequence[float]) -> list[bool]:
    """ta.crossover: a > b now and a[1] <= b[1]."""
    return [i > 0 and a[i] > b[i] and a[i - 1] <= b[i - 1] for i in range(len(a))]


def crossunder(a: Sequence[float], b: Sequence[float]) -> list[bool]:
    """ta.crossunder: a < b now and a[1] >= b[1]."""
    return [i > 0 and a[i] < b[i] and a[i - 1] >= b[i - 1] for i in range(len(a))]


# ---------------------------------------------------------------------------
# Bars and multi-timeframe helpers
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Bars:
    """OHLCV columns for one timeframe, oldest first."""

    open_time_ms: list[int]
    close_time_ms: list[int]
    open: list[float]
    high: list[float]
    low: list[float]
    close: list[float]
    volume: list[float]

    @classmethod
    def from_candles(cls, candles: Sequence[Candle], interval: str) -> Bars:
        """Build columns; close time is the open of the next bar (exclusive)."""
        size = INTERVAL_MS[interval]
        return cls(
            [c.open_time_ms for c in candles], [c.open_time_ms + size for c in candles],
            [c.open for c in candles], [c.high for c in candles], [c.low for c in candles],
            [c.close for c in candles], [c.volume for c in candles],
        )

    def __len__(self) -> int:
        return len(self.close)


@dataclass(frozen=True)
class MtfValues:
    """Values of ``f_mtf()`` on one timeframe: EMA9, EMA21, RSI14, ADX14, spread."""

    fast: Series
    slow: Series
    rsi: Series
    adx: Series
    spread: Series


def mtf_values(bars: Bars, mintick: float = 0.0) -> MtfValues:
    """Compute ``f_mtf()`` on the bars of one timeframe."""
    fast, slow = ema(bars.close, 9), ema(bars.close, 21)
    _, _, adx = dmi(bars.high, bars.low, bars.close, 14, 14)
    atr14 = atr(bars.high, bars.low, bars.close, 14)
    tick = max(mintick, 1e-12)
    spread = [abs(f - s) / max(a, tick) if not math.isnan(a) else NAN
              for f, s, a in zip(fast, slow, atr14, strict=True)]
    return MtfValues(fast, slow, rsi(bars.close, 14), adx, spread)


def align_closed(chart_close_ms: Sequence[int], htf_close_ms: Sequence[int],
                 values: Sequence[float]) -> Series:
    """For each chart bar pick the last HTF bar closed at or before the chart bar closed."""
    out = []
    for close in chart_close_ms:
        index = bisect_right(htf_close_ms, close) - 1
        out.append(values[index] if index >= 0 else NAN)
    return out


def align_mtf(chart: Bars, htf: Bars, values: MtfValues) -> MtfValues:
    """Map an HTF ``MtfValues`` onto chart bars without lookahead."""
    def pick(series: Series) -> Series:
        return align_closed(chart.close_time_ms, htf.close_time_ms, series)
    return MtfValues(pick(values.fast), pick(values.slow), pick(values.rsi),
                     pick(values.adx), pick(values.spread))


# ---------------------------------------------------------------------------
# The signal engine
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Settings:
    """Crypto defaults of the Pine inputs that affect signals (gold mode off)."""

    fast_len: int = 9
    slow_len: int = 21
    adx_thresh: float = 18.0
    min_conf: float = 70.0
    use_squeeze: bool = True
    use_htf: bool = False
    sl_lookback: int = 10
    sl_atr_buf: float = 0.25
    tp1_rr: float = 0.75
    tp2_rr: float = 1.5
    tp3_rr: float = 2.25
    mintick: float = 0.0


@dataclass(frozen=True)
class Signal:
    """One Buy/Sell label with the levels the indicator draws."""

    index: int
    open_time_ms: int
    close_time_ms: int
    side: str  # "LONG" or "SHORT"
    entry: float
    stop: float
    tp1: float
    tp2: float
    tp3: float
    confidence: float
    adx: float
    squeeze: bool


@dataclass
class Result:
    """Per-bar engine series plus the signals."""

    conf_buy: Series = field(default_factory=list)
    conf_sell: Series = field(default_factory=list)
    raw_buy: list[bool] = field(default_factory=list)
    raw_sell: list[bool] = field(default_factory=list)
    noise_ok: list[bool] = field(default_factory=list)
    squeeze: list[bool] = field(default_factory=list)
    adx: Series = field(default_factory=list)
    signals: list[Signal] = field(default_factory=list)
    htf: dict[str, MtfValues] = field(default_factory=dict)


def confidence(
    long_side: bool, *, fast_bull: bool, fast_bear: bool, tf1_bull: bool, tf1_bear: bool,
    tf2_bull: bool, tf2_bear: bool, di_plus: float, di_minus: float, adx: float,
    vol_delta: float, vol_ema: float, bar_vol: float, vol_ma20: float, squeeze: bool,
) -> float:
    """``f_conf`` for one bar (crypto mode), including the chop cap at 49."""
    c_fast = fast_bull if long_side else fast_bear
    c_tf1 = tf1_bull if long_side else tf1_bear
    c_tf2 = tf2_bull if long_side else tf2_bear
    trend_pts = (12.0 if c_fast else 0.0) + (9.0 if c_tf1 else 0.0) + (9.0 if c_tf2 else 0.0)
    di_ok = di_plus > di_minus if long_side else di_minus > di_plus
    mom_pts = 25.0 * min(nz(adx) / 40.0, 1.0) * (1.0 if di_ok else 0.4)
    flow_ok = (vol_delta > 0 or vol_ema > 0) if long_side else (vol_delta < 0 or vol_ema < 0)
    surge = min(bar_vol / vol_ma20, 1.0) if vol_ma20 > 0 else 0.0
    vol_pts = (12.5 if flow_ok else 0.0) + 12.5 * surge
    sq_pts = 5.0 if squeeze else 20.0
    total = trend_pts + mom_pts + vol_pts + sq_pts
    return min(total, 49.0) if nz(adx) < 20.0 and bar_vol < vol_ma20 else total


def run(chart: Bars, htf_bars: dict[str, Bars] | None = None,
        settings: Settings | None = None, chart_interval: str = "15m") -> Result:
    """Run the engine over chart bars. ``htf_bars`` maps intervals like '30m' to Bars.

    tf_1 is 15m and tf_2 is 30m in the Pine inputs. When an interval equals the chart's,
    the chart bars themselves are used (request.security on the same timeframe).
    """
    s = settings or Settings()
    htf_bars = dict(htf_bars or {})
    htf_bars.setdefault(chart_interval, chart)
    hi, lo, cl = chart.high, chart.low, chart.close
    n = len(chart)
    tick = max(s.mintick, 1e-12)

    ema_fast, ema_slow = ema(cl, s.fast_len), ema(cl, s.slow_len)
    atr14 = atr(hi, lo, cl, 14)
    bar_vol = [nz(v, 1.0) for v in chart.volume]
    vol_delta = [v * ((c - lo_) - (hi_ - c)) / max(hi_ - lo_, tick)
                 for v, c, hi_, lo_ in zip(bar_vol, cl, hi, lo, strict=True)]
    vol_ema = ema(vol_delta, 10)
    vol_ma20 = sma(bar_vol, 20)
    di_plus, di_minus, adx = dmi(hi, lo, cl, 14, 14)
    bb_basis = sma(cl, 20)
    bb_dev = [2.0 * v for v in stdev(cl, 20)]
    kc_basis = ema(cl, 20)
    kc_range = [1.5 * v for v in atr(hi, lo, cl, 20)]
    squeeze = [
        (b - d > k - r) and (b + d < k + r)
        for b, d, k, r in zip(bb_basis, bb_dev, kc_basis, kc_range, strict=True)
    ]

    aligned: dict[str, MtfValues] = {}
    for interval, bars in htf_bars.items():
        values = mtf_values(bars, s.mintick)
        aligned[interval] = values if bars is chart else align_mtf(chart, bars, values)

    def bull(interval: str, i: int) -> tuple[bool, bool]:
        values = aligned.get(interval)
        if values is None:
            return False, False
        return values.fast[i] > values.slow[i], values.fast[i] < values.slow[i]

    cross_up, cross_down = crossover(ema_fast, ema_slow), crossunder(ema_fast, ema_slow)
    price_up, price_down = crossover(cl, ema_fast), crossunder(cl, ema_fast)
    sl_low, sl_high = lowest(lo, s.sl_lookback), highest(hi, s.sl_lookback)

    result = Result(adx=adx, squeeze=squeeze, htf=aligned)
    pos, entry_index = 0, -1
    entry = stop_trail = tp1 = tp2 = tp3 = NAN
    for i in range(n):
        fast_bull, fast_bear = ema_fast[i] > ema_slow[i], ema_fast[i] < ema_slow[i]
        tf1 = bull("15m", i)
        tf2 = bull("30m", i)
        common = dict(
            fast_bull=fast_bull, fast_bear=fast_bear, tf1_bull=tf1[0], tf1_bear=tf1[1],
            tf2_bull=tf2[0], tf2_bear=tf2[1], di_plus=di_plus[i], di_minus=di_minus[i],
            adx=adx[i], vol_delta=vol_delta[i], vol_ema=vol_ema[i], bar_vol=bar_vol[i],
            vol_ma20=vol_ma20[i], squeeze=squeeze[i],
        )
        conf_buy, conf_sell = confidence(True, **common), confidence(False, **common)
        raw_buy = cross_up[i] or (fast_bull and price_up[i])
        raw_sell = cross_down[i] or (fast_bear and price_down[i])
        noise_ok = adx[i] >= s.adx_thresh and (not s.use_squeeze or not squeeze[i])
        h1, h4 = bull("1h", i), bull("4h", i)
        htf_buy = not s.use_htf or h1[0] or h4[0]
        htf_sell = not s.use_htf or h1[1] or h4[1]
        buy = raw_buy and noise_ok and htf_buy and conf_buy >= s.min_conf and pos <= 0
        sell = raw_sell and noise_ok and htf_sell and conf_sell >= s.min_conf and pos >= 0
        result.conf_buy.append(conf_buy)
        result.conf_sell.append(conf_sell)
        result.raw_buy.append(raw_buy)
        result.raw_sell.append(raw_sell)
        result.noise_ok.append(noise_ok)

        # Exits run before entries, exactly as in the Pine script.
        if pos == 1 and i > entry_index:
            if hi[i] >= tp1:
                stop_trail = max(stop_trail, entry)
            if hi[i] >= tp2:
                stop_trail = max(stop_trail, tp1)
            if lo[i] <= stop_trail or hi[i] >= tp3:
                pos = 0
        elif pos == -1 and i > entry_index:
            if lo[i] <= tp1:
                stop_trail = min(stop_trail, entry)
            if lo[i] <= tp2:
                stop_trail = min(stop_trail, tp1)
            if hi[i] >= stop_trail or lo[i] <= tp3:
                pos = 0

        min_risk = max(atr14[i] * 0.25, tick)
        for side, fired in (("LONG", buy), ("SHORT", sell)):
            if not fired:
                continue
            sign = 1 if side == "LONG" else -1
            if side == "LONG":
                risk = max(cl[i] - (sl_low[i] - atr14[i] * s.sl_atr_buf), min_risk)
            else:
                risk = max((sl_high[i] + atr14[i] * s.sl_atr_buf) - cl[i], min_risk)
            pos, entry_index, entry = sign, i, cl[i]
            stop_trail = entry - sign * risk
            tp1, tp2, tp3 = (entry + sign * risk * r for r in (s.tp1_rr, s.tp2_rr, s.tp3_rr))
            result.signals.append(Signal(
                i, chart.open_time_ms[i], chart.close_time_ms[i], side, entry, stop_trail,
                tp1, tp2, tp3, conf_buy if sign == 1 else conf_sell, adx[i], squeeze[i],
            ))
    return result
