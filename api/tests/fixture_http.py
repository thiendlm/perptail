"""Replay recorded HTTP responses (tests never touch the network).

Each fixture file stores host, path, query params and the JSON body of one response.
Request headers (where the API key lives) are never recorded.
"""

import hashlib
import json
from pathlib import Path

import httpx

HTTP_DIR = Path(__file__).parent / "fixtures" / "http"
NOW_MS = 1796601600000  # 2026-12-07T00:00:00Z, the frozen clock of the recordings


def fixture_name(request: httpx.Request) -> str:
    """Stable file name from host, path and sorted query params."""
    params = sorted(request.url.params.multi_items())
    raw = f"{request.url.host}{request.url.path}?{json.dumps(params)}"
    digest = hashlib.sha256(raw.encode()).hexdigest()[:12]
    slug = request.url.path.strip("/").replace("/", "_")[-60:]
    return f"{request.url.host.split('.')[0]}_{slug}_{digest}.json"


def replay_transport() -> httpx.MockTransport:
    """Serve fixtures; unknown requests fail loudly with 599."""
    def handler(request: httpx.Request) -> httpx.Response:
        path = HTTP_DIR / fixture_name(request)
        if not path.is_file():
            return httpx.Response(599, json={"error": f"no fixture {path.name}"})
        stored = json.loads(path.read_text())
        return httpx.Response(stored["status"], json=stored["body"])
    return httpx.MockTransport(handler)
