import os
import time
from typing import Protocol

import pandas as pd
import yfinance as yf
from yfinance.exceptions import YFRateLimitError


class ProviderUnavailable(Exception):
    pass


class EmptyData(ProviderUnavailable):
    pass


class RateLimited(ProviderUnavailable):
    pass


class MarketProvider(Protocol):
    source: str
    adjustment: str

    def history(self, symbol: str, period: str) -> pd.DataFrame: ...


class YahooProvider:
    source = "Yahoo Finance (yfinance)"
    adjustment = "provider_ohlc"

    def __init__(self, pause: float = 1, attempts: int = 3):
        self.pause = pause
        self.attempts = attempts
        self.next_request = 0.0
        if directory := os.getenv("YFINANCE_CACHE_DIR"):
            yf.set_tz_cache_location(directory)

    def history(self, symbol: str, period: str, *, interval: str = "1d") -> pd.DataFrame:
        for attempt in range(self.attempts):
            time.sleep(max(0, self.next_request - time.monotonic()))
            try:
                frame = yf.Ticker(symbol).history(
                    period=period, interval=interval, auto_adjust=False,
                    actions=False, repair=False, raise_errors=True, timeout=10,
                )
            except YFRateLimitError:
                failure = RateLimited("provider rate limit")
            except Exception as error:
                failure = ProviderUnavailable(type(error).__name__)
            else:
                if not frame.empty:
                    return frame
                failure = EmptyData("empty provider response")
            finally:
                self.next_request = time.monotonic() + self.pause
            if attempt + 1 < self.attempts:
                self.next_request += min(15, 2 ** (attempt + (3 if isinstance(failure, RateLimited) else 0)))
        raise failure
