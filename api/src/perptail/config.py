"""Settings read from the environment (and a `.env` file, never committed)."""

import os
from pathlib import Path

from dotenv import load_dotenv

API_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = API_DIR.parent
_loaded = False


def load_env() -> None:
    """Load `.env` once: from PERPTAIL_ENV_FILE if set, else the repo root."""
    global _loaded
    if _loaded:
        return
    path = os.environ.get("PERPTAIL_ENV_FILE") or str(REPO_ROOT / ".env")
    if Path(path).is_file():
        load_dotenv(path, override=False)
    _loaded = True


def setting(name: str, default: str = "") -> str:
    """Read one setting after loading `.env`."""
    load_env()
    return os.environ.get(name, default)


def cache_dir() -> Path | None:
    """Disk cache folder (api/.cache by default); PERPTAIL_DISK_CACHE=0 turns it off."""
    if setting("PERPTAIL_DISK_CACHE", "1") == "0":
        return None
    return Path(setting("PERPTAIL_CACHE_DIR") or API_DIR / ".cache")
