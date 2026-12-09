"""Simple per-IP in-memory token bucket rate limiter for public API deploys."""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Callable

from fastapi import Request

from perptail.config import setting

DEFAULT_RATE_LIMIT_RPM = 120.0
DEFAULT_RATE_LIMIT_BURST = 60.0
MAX_TRACKED_IPS = 10_000


def _parse_float_setting(name: str, default: float) -> float:
    raw = setting(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return value if math.isfinite(value) and value >= 0 else default


class TokenBucketLimiter:
    """Thread-safe per-IP in-memory token bucket rate limiter."""

    def __init__(
        self,
        rate_per_min: float = DEFAULT_RATE_LIMIT_RPM,
        burst: float = DEFAULT_RATE_LIMIT_BURST,
        *,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = MAX_TRACKED_IPS,
    ) -> None:
        self.rate_per_min = max(0.0, float(rate_per_min))
        self.burst = max(0.0, float(burst))
        self._rate_per_sec = self.rate_per_min / 60.0
        self._clock = clock
        self._max_keys = max(1, max_keys)
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[float, float]] = {}

    @property
    def enabled(self) -> bool:
        return self.rate_per_min > 0 and self.burst > 0

    def allow(self, key: str) -> tuple[bool, float]:
        """Consume one token for ``key``; return ``(allowed, retry_after_seconds)``."""
        if not self.enabled:
            return True, 0.0
        now = self._clock()
        with self._lock:
            if key in self._buckets:
                tokens, last_ts = self._buckets[key]
                elapsed = max(0.0, now - last_ts)
                tokens = min(self.burst, tokens + elapsed * self._rate_per_sec)
            else:
                if len(self._buckets) >= self._max_keys:
                    self._prune_oldest()
                tokens = self.burst

            if tokens >= 1.0:
                self._buckets[key] = (tokens - 1.0, now)
                return True, 0.0

            self._buckets[key] = (tokens, now)
            retry_after = (1.0 - tokens) / self._rate_per_sec
            return False, max(retry_after, 0.0)

    def _prune_oldest(self) -> None:
        """Drop the oldest half of tracked buckets to cap memory under IP churn."""
        drop_count = max(1, len(self._buckets) // 2)
        oldest = sorted(self._buckets.items(), key=lambda item: item[1][1])[:drop_count]
        for key, _ in oldest:
            self._buckets.pop(key, None)


def limiter_from_env() -> TokenBucketLimiter:
    """Build a ``TokenBucketLimiter`` from ``API_RATE_LIMIT_RPM`` / ``API_RATE_LIMIT_BURST``."""
    rpm = _parse_float_setting("API_RATE_LIMIT_RPM", DEFAULT_RATE_LIMIT_RPM)
    burst = _parse_float_setting("API_RATE_LIMIT_BURST", DEFAULT_RATE_LIMIT_BURST)
    return TokenBucketLimiter(rate_per_min=rpm, burst=burst)


def client_ip(request: Request) -> str:
    """Extract client IP; only trusts X-Forwarded-For when TRUST_PROXY_HEADERS=1."""
    if setting("TRUST_PROXY_HEADERS", "0").strip() == "1":
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            first = forwarded.split(",")[0].strip()
            if first:
                return first
    return request.client.host if request.client and request.client.host else "unknown"
