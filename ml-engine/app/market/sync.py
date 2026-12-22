import argparse
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from time import monotonic, sleep

import psycopg

from .normalize import normalize_daily, normalize_five_minute
from .provider import EmptyData, ProviderUnavailable, RateLimited, YahooProvider
from .repository import MASTER, connect, instruments, persist, persist_research_candles, seed_metadata
from .sessions import expected_session

SYNC_LOCK = 976143922
PERIODS = ("5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "10y", "max")


def now():
    return datetime.now(timezone.utc)


def synchronize(connection, provider, mode, period, selected=()):
    if not connection.execute("SELECT pg_try_advisory_lock(%s)", (SYNC_LOCK,)).fetchone()[0]:
        return {"status": "skipped", "reason": "another synchronization is running"}
    try:
        connection.execute("""
            UPDATE market_sync_logs SET status = 'failed', completed_at = now(),
                error_message = 'Previous process exited before completion'
            WHERE status = 'running'
        """)
        log_id = connection.execute("""
            INSERT INTO market_sync_logs (sync_type, status) VALUES (%s, 'running') RETURNING id
        """, (mode,)).fetchone()[0]
        processed = 0
        succeeded = 0
        failures = []
        fatal = False
        rate_limited = False
        kinds = ("index",) if mode == "indices" else ("stock",) if mode == "quotes" else ("stock", "index")
        try:
            targets = [target for target in instruments(connection, kinds) if not selected or target[2] in selected]
            if not targets:
                failures.append("No matching instruments. Seed the instrument master first.")
            for kind, key, symbol in targets:
                try:
                    frame = provider.history(symbol, period)
                    fetched = now()
                    candles = normalize_daily(frame, symbol, fetched)
                    if not candles:
                        raise EmptyData("no valid completed daily candles")
                    persist(connection, kind, key, candles, provider.source, provider.adjustment, fetched)
                    processed += len(candles)
                    succeeded += 1
                except (ProviderUnavailable, psycopg.DataError, psycopg.IntegrityError) as error:
                    reason = str(error) if isinstance(error, ProviderUnavailable) else type(error).__name__
                    failures.append(f"{symbol}: {reason}")
                    if isinstance(error, RateLimited):
                        rate_limited = True
                        break
        except Exception as error:
            failures.append(f"Synchronization error: {type(error).__name__}")
            fatal = True
        status = "failed" if fatal or not succeeded else "partial" if failures else "success"
        connection.execute("""
            UPDATE market_sync_logs SET status = %s, records_processed = %s, error_message = %s,
                completed_at = now() WHERE id = %s
        """, (status, processed, "; ".join(failures)[:3000] or None, log_id))
        return {"status": status, "instruments_succeeded": succeeded,
                "records_processed": processed, "errors": failures, "rate_limited": rate_limited}
    finally:
        connection.execute("SELECT pg_advisory_unlock(%s)", (SYNC_LOCK,))


def refresh_intraday(connection, provider, stock_id, symbol, period="5d"):
    if not connection.execute("SELECT pg_try_advisory_lock(%s)", (SYNC_LOCK,)).fetchone()[0]:
        return {"status": "skipped", "message": "Another market data refresh is running."}
    try:
        frame = provider.history(symbol, period, interval="5m")
        fetched = now()
        records = [
            (stock_id, "5m", start, end, fetched, session, candle.open, candle.high, candle.low, candle.close,
             candle.volume, provider.source, provider.adjustment)
            for start, end, session, candle in normalize_five_minute(frame, symbol, fetched)
        ]
        if not records:
            return {"status": "unavailable", "message": "The provider returned no completed five-minute candles."}
        return {"status": "success", "recordsStored": persist_research_candles(connection, records)}
    except ProviderUnavailable as error:
        return {"status": "unavailable", "message": f"Intraday provider: {error}."}
    finally:
        connection.execute("SELECT pg_advisory_unlock(%s)", (SYNC_LOCK,))


def status_report(connection):
    active = connection.execute("SELECT count(*) FROM stocks WHERE is_active").fetchone()[0]
    counts = connection.execute("""
        SELECT (SELECT count(*) FROM stocks), (SELECT count(*) FROM stock_prices),
               (SELECT count(*) FROM market_indices WHERE quote_timestamp IS NOT NULL),
               (SELECT count(*) FROM market_index_prices)
    """).fetchone()
    logs = connection.execute("""
        SELECT sync_type, status, records_processed, started_at, completed_at, error_message
        FROM market_sync_logs ORDER BY id DESC LIMIT 10
    """).fetchall()
    return {"database": "ok", "stock_candidates": counts[0], "active_stocks": active,
            "stock_candles": counts[1], "available_indices": counts[2], "index_candles": counts[3],
            "recent_runs": logs}


def due_instruments(connection, at):
    rows = connection.execute("""
        SELECT 'stock', s.provider_symbol, s.exchange, q.quote_timestamp FROM stocks s
          LEFT JOIN stock_quotes q ON q.stock_id=s.id WHERE s.is_active
        UNION ALL
        SELECT 'index', provider_symbol, exchange, quote_timestamp FROM market_indices
    """).fetchall()
    expected = {exchange: expected_session(exchange, at, ready=True)[0] for exchange in {row[2] for row in rows}}
    return [symbol for _, symbol, exchange, latest in rows if expected.get(exchange) and
            (latest is None or latest.astimezone(timezone.utc).date() < expected[exchange])]


def schedule(database_url, provider, stopped=None, on_sync=None):
    refresh = max(60, int(os.getenv("MARKET_QUOTE_SECONDS", "900")))
    incremental = max(refresh, int(os.getenv("MARKET_INCREMENTAL_SECONDS", "86400")))
    next_incremental = monotonic()
    while stopped is None or not stopped.is_set():
        due = monotonic() >= next_incremental
        try:
            with connect(database_url) as connection:
                targets = due_instruments(connection, now())
                if targets:
                    result = synchronize(connection, provider, "incremental", "1mo" if due else "5d", targets)
                    print(json.dumps(result), flush=True)
                    if on_sync and result["status"] in ("success", "partial"):
                        on_sync(connection)
                    if due and result["status"] in ("success", "partial"):
                        next_incremental = monotonic() + incremental
        except psycopg.Error as error:
            print(json.dumps({"status": "failed", "error": type(error).__name__}), flush=True)
        if stopped is None:
            sleep(refresh)
        else:
            stopped.wait(refresh)


def main():
    parser = argparse.ArgumentParser(description="Local market data collection and status")
    parser.add_argument("command", choices=("seed", "status", "backfill", "incremental", "quotes", "indices", "schedule"))
    parser.add_argument("--period", choices=PERIODS)
    parser.add_argument("--symbol", action="append", default=[], help="Restrict runs to these provider symbols")
    parser.add_argument("--master", type=Path, default=MASTER)
    args = parser.parse_args()
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        parser.error("Set DATABASE_URL in the collector environment.")
    defaults = {"backfill": os.getenv("MARKET_BACKFILL_PERIOD", "5y"),
                "incremental": "1mo", "quotes": "5d", "indices": "5d"}
    if args.command in defaults and (args.period or defaults[args.command]) not in PERIODS:
        parser.error("Invalid collection period.")
    try:
        if args.command == "schedule":
            schedule(database_url, YahooProvider())
            return 0
        with connect(database_url) as connection:
            if args.command == "seed":
                seed_metadata(connection, args.master)
                result = status_report(connection)
            elif args.command == "status":
                result = status_report(connection)
            else:
                result = synchronize(connection, YahooProvider(), args.command,
                                     args.period or defaults[args.command], args.symbol)
        print(json.dumps(result, default=str))
        return int(result.get("status") in ("failed", "partial", "skipped"))
    except (psycopg.Error, OSError, ValueError) as error:
        print(json.dumps({"status": "failed", "error": type(error).__name__}))
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
