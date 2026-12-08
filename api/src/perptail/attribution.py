"""Data-source credits for every API response (`attributions` list).

Wording follows the CoinGecko hackathon Builder Kit and attribution guide:
- aggregated and derivatives data (coins, OHLC, /derivatives): "Data by CoinGecko API";
- on-chain data (GeckoTerminal pools, pool OHLCV, token info):
  "On-chain data provided by GeckoTerminal" with a link to geckoterminal.com;
- anything that is not CoinGecko (Binance klines and funding, venue APIs) is labelled with
  its real source, never as CoinGecko. No wording implies a partnership or endorsement.
"""

from collections.abc import Iterable
from typing import Any

COINGECKO = {"source": "coingecko", "text": "Data by CoinGecko API",
             "url": "https://www.coingecko.com/en/api"}
GECKOTERMINAL = {"source": "geckoterminal", "text": "On-chain data provided by GeckoTerminal",
                 "url": "https://www.geckoterminal.com"}
BINANCE = {"source": "binance",
           "text": "Complementary data from the Binance public futures API (not CoinGecko)",
           "url": "https://developers.binance.com/docs/derivatives/usds-margined-futures"}
VENUE_APIS = {"source": "venue-api",
              "text": "Funding intervals from the Binance, Bybit and OKX public APIs "
                      "(not CoinGecko)",
              "url": None}

ORDER = [COINGECKO, GECKOTERMINAL, BINANCE, VENUE_APIS]


def attributions(sources: Iterable[str]) -> list[dict[str, Any]]:
    """Credits for the given source names ('coingecko', 'geckoterminal', ...), fixed order."""
    wanted = set(sources)
    return [dict(item) for item in ORDER if item["source"] in wanted]


def sources_from_detail(detail: str) -> set[str]:
    """Source names behind a candle `detail` string from `perptail.candles`.

    'coingecko-onchain:...' is GeckoTerminal pool data found through a CoinGecko coin lookup,
    'coingecko-ohlc:...' is CoinGecko, 'binance-usdm:...' is Binance.
    """
    if detail.startswith("1m:"):
        detail = detail[3:]
    if detail.startswith("coingecko-onchain"):
        return {"coingecko", "geckoterminal"}
    if detail.startswith("coingecko"):
        return {"coingecko"}
    if detail.startswith("binance"):
        return {"binance"}
    return set()


def with_attributions(payload: dict[str, Any], sources: Iterable[str]) -> dict[str, Any]:
    """Add `attributions` (list) and the older single `attribution` (its first item)."""
    items = attributions(sources)
    return {**payload, "attributions": items, "attribution": items[0] if items else None}
