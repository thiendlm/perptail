"""Record the HTTP fixtures used by the tests (manual, needs network and a CoinGecko key).

    cd api && PERPTAIL_ENV_FILE=/path/to/.env uv run python tests/record_fixtures.py
    # only fetch requests that have no fixture yet (existing files are replayed, unchanged):
    cd api && PERPTAIL_ENV_FILE=/path/to/.env uv run python tests/record_fixtures.py --missing

Only bodies are saved; headers (and so the API key) are not. Big ticker lists are trimmed
to BTC/ETH/SOL/WIF to keep the files small.
"""

import json
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).parent))
from fixture_http import HTTP_DIR, NOW_MS, fixture_name  # noqa: E402

KEEP = {"BTC", "ETH", "SOL", "WIF"}


def trim(request: httpx.Request, body):
    path = request.url.path
    if path.endswith("/derivatives") and isinstance(body, list):
        return [r for r in body if r.get("index_id") in KEEP]
    if "/derivatives/exchanges/" in path and isinstance(body, dict):
        body = {**body, "tickers": [t for t in body.get("tickers", [])
                                    if str(t.get("base", "")).upper() in KEEP]}
        body.pop("description", None)
        return body
    if path.endswith("/fundingInfo"):
        return [r for r in body if r["symbol"].removesuffix("USDT") in KEEP | {"LPT", "GTC"}]
    if path.count("/") == 4 and path.startswith("/api/v3/coins/") and isinstance(body, dict):
        return {k: body.get(k) for k in ("id", "symbol", "name", "platforms")}
    if path.endswith("/pools") and isinstance(body, dict):
        return {"data": body.get("data", [])[:8]}
    if path.endswith("/info") and isinstance(body, dict):
        attributes = dict(body.get("data", {}).get("attributes", {}))
        for key in ("description", "image", "image_url", "banner_image_url", "websites",
                    "discord_url", "farcaster_url", "zora_url", "telegram_handle",
                    "twitter_handle"):
            attributes.pop(key, None)
        return {"data": {**body.get("data", {}), "attributes": attributes}}
    return body


class Recorder(httpx.BaseTransport):
    def __init__(self, missing_only: bool = False) -> None:
        self.inner = httpx.HTTPTransport()
        self.missing_only = missing_only

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        existing = HTTP_DIR / fixture_name(request)
        if self.missing_only and existing.is_file():
            stored = json.loads(existing.read_text())
            return httpx.Response(stored["status"], json=stored["body"])
        response = self.inner.handle_request(request)
        response.read()
        body = response.json()
        HTTP_DIR.mkdir(parents=True, exist_ok=True)
        stored = {"host": request.url.host, "path": request.url.path,
                  "params": sorted(request.url.params.multi_items()),
                  "status": response.status_code, "body": trim(request, body)}
        text = json.dumps(stored, separators=(",", ":"))
        assert "api-key" not in text.lower()
        (HTTP_DIR / fixture_name(request)).write_text(text)
        return httpx.Response(response.status_code, json=body)


def main() -> None:
    import scenarios  # noqa: PLC0415

    client = httpx.Client(transport=Recorder(missing_only="--missing" in sys.argv), timeout=30)
    scenarios.run_all(client, NOW_MS, api_key=None)
    print("recorded", len(list(HTTP_DIR.glob("*.json"))), "fixtures")


if __name__ == "__main__":
    main()
