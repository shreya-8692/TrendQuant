import asyncio
import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import pandas as pd
from psycopg import OperationalError, sql

from app.market.live import LiveQuotes
from app.market.normalize import FIELDS, normalize_daily, normalize_five_minute
from app.market.provider import EmptyData, YahooProvider, YFRateLimitError, RateLimited
from app.market.repository import connect, seed_metadata
from app.market.sessions import expected_session, session_boundaries
from app.market.sync import SYNC_LOCK, synchronize

NOW = datetime(2025, 2, 14, 12, 0, tzinfo=timezone.utc)


def frame():
    return pd.DataFrame(
        [[100, 102, 99, 100, 20], [101, 113, 99, 110, 30]],
        index=pd.DatetimeIndex(["2025-02-13", "2025-02-14"], tz="Asia/Kolkata"),
        columns=list(FIELDS),
    )


class LiveQuoteStreamTest(unittest.IsolatedAsyncioTestCase):
    async def test_database_failure_is_reported_before_contacting_yahoo(self):
        with (patch("app.market.live.asyncio.to_thread", side_effect=OperationalError("private connection detail")),
              patch("app.market.live.yf.AsyncWebSocket") as websocket,
              patch("app.market.live.asyncio.sleep", side_effect=asyncio.CancelledError) as sleep,
              self.assertLogs("app.market.live", level="WARNING") as logs):
            with self.assertRaises(asyncio.CancelledError):
                await LiveQuotes().run("fixture-database")
        websocket.assert_not_called()
        sleep.assert_awaited_once_with(5)
        self.assertEqual(logs.records[0].getMessage(),
                         "PostgreSQL could not load active NSE symbols for live quotes (OperationalError). Retrying in 5 seconds.")


class NormalizationTest(unittest.TestCase):
    def test_live_quotes_accept_fresh_provider_ticks_and_expire_stale_prices(self):
        feed = LiveQuotes()
        symbols = {"RELIANCE.NS"}
        timestamp = int(NOW.timestamp() * 1000)
        tick = {"id": "RELIANCE.NS", "time": str(timestamp), "price": 100}
        feed.update(symbols, tick, NOW)
        feed.update(symbols, {**tick, "id": "UNKNOWN.NS"}, NOW)
        feed.update(symbols, {**tick, "price": 99, "time": str(timestamp - 1000)}, NOW)
        feed.update(symbols, {**tick, "price": 101, "time": str(timestamp + 1000)}, NOW)
        self.assertEqual(list(feed.snapshot(NOW)), ["RELIANCE.NS"])
        self.assertEqual(feed.snapshot(NOW)["RELIANCE.NS"]["price"], 100)
        self.assertEqual(feed.snapshot(NOW + timedelta(seconds=61)), {})

    def test_reviewed_sessions_include_auction_holiday_and_special_close(self):
        with patch.dict(os.environ, {"MARKET_TRADING_DAYS": "", "MARKET_HOLIDAYS": ""}):
            expectation = lambda value: str(expected_session("NSE", datetime.fromisoformat(value))[0])
            self.assertEqual(expectation("2026-12-07T10:05:00+00:00"), "2026-12-04")
            self.assertEqual(expectation("2026-12-07T10:10:00+00:00"), "2026-12-07")
            self.assertEqual(expectation("2026-12-26T10:10:00+00:00"), "2026-12-24")
            self.assertEqual(expectation("2026-11-08T10:04:59+00:00"), "2026-11-06")
            self.assertEqual(expectation("2026-11-08T10:05:00+00:00"), "2026-11-08")
            start, end = session_boundaries("NSE", datetime.fromisoformat("2026-11-08").date())
            self.assertEqual(start.isoformat(), "2026-11-08T08:50:00+00:00")
            self.assertEqual(end.isoformat(), "2026-11-08T10:05:00+00:00")

    def test_validates_candles_normalizes_session_dates_and_deduplicates(self):
        valid = frame()
        invalid = valid.copy()
        invalid.loc[invalid.index[0], "High"] = 90
        invalid.loc[invalid.index[1], "Volume"] = -1
        missing = valid.astype(float)
        missing.loc[missing.index[0], "Close"] = None
        missing.loc[missing.index[1], "Low"] = float("inf")
        combined = pd.concat([valid, valid, invalid, missing]).iloc[::-1]
        actual = normalize_daily(combined, "RELIANCE.NS", NOW)
        self.assertEqual([item.timestamp.isoformat() for item in actual],
                         ["2025-02-13T00:00:00+00:00", "2025-02-14T00:00:00+00:00"])
        self.assertEqual(actual[-1].close, 110)
        self.assertEqual(len(normalize_daily(valid, "RELIANCE.NS", NOW.replace(hour=8))), 1)

    def test_selects_matching_multilevel_symbol_and_handles_empty_data(self):
        multiple = pd.concat({"RELIANCE.NS": frame(), "TCS.NS": frame() * 2}, axis=1)
        self.assertEqual(normalize_daily(multiple.swaplevel(axis=1), "TCS.NS", NOW)[0].close, 200)
        self.assertEqual(normalize_daily(multiple, "MISSING.NS", NOW), [])
        self.assertEqual(normalize_daily(pd.DataFrame(), "RELIANCE.NS", NOW), [])

    def test_intraday_requires_completed_provider_bars_aligned_to_regular_session(self):
        index = pd.DatetimeIndex(["2026-12-09 09:10", "2026-12-09 09:15", "2026-12-09 09:18",
                                 "2026-12-09 09:20", "2026-12-09 09:25", "2026-12-09 09:35"],
                                tz="Asia/Kolkata")
        prices = pd.DataFrame([[100, 102, 98, 101, 20]] * len(index), index=index, columns=FIELDS)
        fetched = datetime.fromisoformat("2026-12-09T09:32:00+05:30")
        bars = list(normalize_five_minute(prices, "RELIANCE.NS", fetched))
        self.assertEqual([start.isoformat() for start, _, _, _ in bars],
                         ["2026-12-09T03:45:00+00:00", "2026-12-09T03:50:00+00:00"])
        self.assertEqual(bars[-1][1].isoformat(), "2026-12-09T03:55:00+00:00")
        self.assertEqual(bars[-1][3].close, 101)

    @patch("app.market.provider.time.sleep")
    @patch("app.market.provider.yf.Ticker")
    def test_provider_retries_empty_data_and_rate_limits(self, ticker, sleep):
        history = ticker.return_value.history
        history.return_value = pd.DataFrame()
        with self.assertRaises(EmptyData):
            YahooProvider().history("INVALID.NS", "5d")
        self.assertEqual(history.call_count, 3)
        history.reset_mock()
        history.side_effect = YFRateLimitError()
        with self.assertRaises(RateLimited):
            YahooProvider(attempts=2).history("INVALID.NS", "5d")
        self.assertEqual(history.call_count, 2)
        self.assertTrue(any(call.args[0] >= 8 for call in sleep.call_args_list))


class FixtureProvider:
    source = "TEST FIXTURE"
    adjustment = "provider_ohlc"

    def __init__(self, error=None):
        self.error = error

    def history(self, symbol, period):
        if self.error:
            raise self.error
        return frame()


@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "Set TEST_DATABASE_URL for PostgreSQL integration.")
class PersistenceTest(unittest.TestCase):
    def test_idempotent_ingestion_quote_math_and_failed_update(self):
        schema = "tq_test_" + uuid.uuid4().hex
        with connect(os.environ["TEST_DATABASE_URL"]) as connection:
            connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
            original = Path(__file__).resolve().parents[2]
            try:
                connection.execute(sql.SQL("SET search_path TO {}").format(sql.Identifier(schema)))
                connection.execute((original / "database/migrations/001_market.sql").read_text())
                seed_metadata(connection)
                self.assertEqual(connection.execute("SELECT count(*) FROM stocks WHERE is_active").fetchone()[0], 0)
                selected = ["RELIANCE.NS", "^NSEI"]
                with connect(os.environ["TEST_DATABASE_URL"]) as lock_holder:
                    lock_holder.execute("SELECT pg_advisory_lock(%s)", (SYNC_LOCK,))
                    self.assertEqual(synchronize(connection, FixtureProvider(), "quotes", "5d", selected)["status"], "skipped")
                    lock_holder.execute("SELECT pg_advisory_unlock(%s)", (SYNC_LOCK,))
                with patch("app.market.sync.now", return_value=NOW):
                    result = synchronize(connection, FixtureProvider(), "backfill", "5y", selected)
                    self.assertEqual(result["records_processed"], 4)
                    self.assertEqual(synchronize(connection, FixtureProvider(), "incremental", "1mo", selected)["status"], "success")
                    self.assertEqual(synchronize(connection, FixtureProvider(EmptyData("empty")), "quotes", "5d", selected)["status"], "failed")
                quote = connection.execute("SELECT last_price, previous_close, change_percent FROM stock_quotes").fetchone()
                self.assertEqual(quote, (Decimal(110), Decimal(100), Decimal(10)))
                self.assertEqual(connection.execute("SELECT count(*) FROM stock_prices").fetchone()[0], 2)
                self.assertEqual(connection.execute("SELECT count(*) FROM market_index_prices").fetchone()[0], 2)
                self.assertEqual(connection.execute("SELECT status FROM market_sync_logs ORDER BY id DESC LIMIT 1").fetchone()[0], "failed")
            finally:
                connection.execute("RESET search_path")
                connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


if __name__ == "__main__":
    unittest.main()
