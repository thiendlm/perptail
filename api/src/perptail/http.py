"""JSON over HTTP with caching and retry. Error messages never contain keys or query strings."""

import json
import time
from collections.abc import Callable
from typing import Any

import httpx

from perptail.cache import Cache

RETRY_STATUS = {429, 500, 502, 503, 504}


class UpstreamError(RuntimeError):
    """A data provider failed or answered with an error.

    `status` is the HTTP status of the last answer (None for timeouts / network errors) and
    `provider` the client name (e.g. "binance"), so callers can tell "unknown symbol" (a 400
    from Binance) from an outage.
    """

    def __init__(self, message: str, status: int | None = None, provider: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.provider = provider


class JsonHttp:
    """GET JSON from one base URL with secret headers kept out of logs and cache keys."""

    def __init__(self, name: str, base_url: str, headers: dict[str, str] | None = None, *,
                 cache: Cache | None = None, client: httpx.Client | None = None,
                 retries: int = 4, sleep: Callable[[float], None] = time.sleep) -> None:
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.headers = headers or {}
        self.cache = cache if cache is not None else Cache()
        self.client = client or httpx.Client(timeout=20.0)
        self.retries = retries
        self.sleep = sleep

    def cache_key(self, path: str, params: dict[str, Any] | None) -> str:
        """Key from base URL, path and sorted params (no headers, so no key)."""
        return f"{self.base_url}{path}?{json.dumps(params or {}, sort_keys=True)}"

    def get(self, path: str, params: dict[str, Any] | None = None,
            ttl: float | None = 60.0) -> Any:
        """GET `path`; cached for `ttl` seconds (None = forever)."""
        key = self.cache_key(path, params)
        cached = self.cache.get(key)
        if cached is not None:
            return cached
        data = self._fetch(path, params)
        self.cache.set(key, data, ttl)
        return data

    def _fetch(self, path: str, params: dict[str, Any] | None) -> Any:
        last, status = "no response", None
        for attempt in range(self.retries):
            try:
                response = self.client.get(f"{self.base_url}{path}", params=params,
                                           headers=self.headers)
            except httpx.HTTPError as error:
                last, status = type(error).__name__, None
            else:
                if response.status_code == 200:
                    return response.json()
                last, status = f"HTTP {response.status_code}", response.status_code
                if response.status_code not in RETRY_STATUS:
                    break
                wait = response.headers.get("retry-after")
                if wait and wait.isdigit():
                    self.sleep(min(float(wait), 10.0))
                    continue
            if attempt < self.retries - 1:
                self.sleep(0.5 * 2 ** attempt)
        raise UpstreamError(f"{self.name} {path}: {last}", status, self.name)
