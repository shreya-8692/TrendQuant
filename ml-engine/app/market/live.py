"""Opt-in Yahoo Finance NSE quote stream for display in the local workspace."""
import asyncio
import logging
from datetime import datetime, timedelta, timezone
from math import isfinite

import yfinance as yf
from psycopg import Error as PostgresError

from .repository import connect

SOURCE = "Yahoo Finance (yfinance)"
MAX_QUOTE_AGE = timedelta(minutes=1)
logger = logging.getLogger(__name__)


def active_nse_symbols(database_url):
    with connect(database_url) as db:
        return {symbol for (symbol,) in db.execute(
            "SELECT provider_symbol FROM stocks WHERE is_active AND exchange='NSE' AND currency='INR'"
        )}


class LiveQuotes:
    def __init__(self):
        self.quotes = {}

    def update(self, symbols, message, received):
        symbol = message.get("id")
        if symbol not in symbols or message.get("currency") not in (None, "INR"):
            return
        try:
            price = float(message["price"])
            observed = datetime.fromtimestamp(int(message["time"]) / 1000, timezone.utc)
        except (KeyError, ValueError, TypeError, OverflowError, OSError):
            return
        if not isfinite(price) or price <= 0 or not received - MAX_QUOTE_AGE <= observed <= received:
            return
        previous = self.quotes.get(symbol)
        if previous and previous["observedAt"] > observed:
            return
        self.quotes[symbol] = {"price": price, "currency": "INR", "observedAt": observed,
                               "receivedAt": received, "source": SOURCE}

    def snapshot(self, at):
        return {symbol: quote for symbol, quote in self.quotes.items()
                if at - MAX_QUOTE_AGE <= quote["observedAt"] <= at}

    async def run(self, database_url):
        retry = 5
        while True:
            try:
                symbols = await asyncio.to_thread(active_nse_symbols, database_url)
                self.quotes = {symbol: quote for symbol, quote in self.quotes.items() if symbol in symbols}
                if symbols:
                    async with yf.AsyncWebSocket(verbose=False) as stream:
                        await stream.subscribe(sorted(symbols))

                        def receive(message):
                            self.update(symbols, message, datetime.now(timezone.utc))

                        listener = asyncio.create_task(stream.listen(receive))
                        try:
                            done, _ = await asyncio.wait({listener}, timeout=300)
                            if done:
                                listener.result()
                            else:
                                retry = 5
                                continue
                        finally:
                            listener.cancel()
                            await asyncio.gather(listener, return_exceptions=True)
                else:
                    await asyncio.sleep(60)
                    continue
            except PostgresError as error:
                logger.warning("PostgreSQL could not load active NSE symbols for live quotes (%s). Retrying in %s seconds.",
                               error.sqlstate or type(error).__name__, retry)
            except Exception as error:
                logger.warning("Yahoo quote stream interrupted (%s). Retrying in %s seconds.", type(error).__name__, retry)
            await asyncio.sleep(retry)
            retry = min(retry * 2, 60)
