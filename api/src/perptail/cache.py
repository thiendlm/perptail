"""Small TTL cache: in memory, plus JSON files on disk for long-lived entries."""

import hashlib
import json
import time
from pathlib import Path
from typing import Any

from perptail.config import cache_dir


class Cache:
    """Key/value cache. `ttl=None` means the value never expires (closed history)."""

    def __init__(self, folder: Path | None = None, use_disk: bool = True) -> None:
        self.memory: dict[str, tuple[float | None, Any]] = {}
        self.folder = (folder or cache_dir()) if use_disk else None

    def _path(self, key: str) -> Path | None:
        if self.folder is None:
            return None
        digest = hashlib.sha256(key.encode()).hexdigest()
        return self.folder / digest[:2] / f"{digest}.json"

    def get(self, key: str) -> Any | None:
        """Return a fresh value or None."""
        hit = self.memory.get(key)
        if hit is not None:
            expires, value = hit
            if expires is None or expires > time.time():
                return value
            del self.memory[key]
        path = self._path(key)
        if path is not None and path.is_file():
            try:
                stored = json.loads(path.read_text())
            except (OSError, ValueError):
                return None
            expires = stored.get("expires")
            if expires is None or expires > time.time():
                self.memory[key] = (expires, stored["value"])
                return stored["value"]
        return None

    def set(self, key: str, value: Any, ttl: float | None) -> None:
        """Store a value; entries that live 10 minutes or more also go to disk."""
        expires = None if ttl is None else time.time() + ttl
        self.memory[key] = (expires, value)
        path = self._path(key)
        if path is not None and (ttl is None or ttl >= 600):
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps({"expires": expires, "value": value}))
            except OSError:
                pass

    def clear(self) -> None:
        """Forget in-memory entries (disk entries stay)."""
        self.memory.clear()
