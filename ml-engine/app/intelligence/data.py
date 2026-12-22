"""Read genuine completed observations and use the shared chart calculation engine."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import subprocess
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from zipfile import BadZipFile, ZipFile

import numpy as np
import pandas as pd
from psycopg.rows import dict_row

from app.market.repository import connect, persist_research_candles
from app.market.sessions import NSE, session_boundaries

ROOT = Path(__file__).resolve().parents[3]
BRIDGE = ROOT / "backend/src/market/researchBridge.js"
ARTIFACTS = Path(os.getenv("TRENDQUANT_ARTIFACTS", ROOT / "ml-engine/artifacts")).resolve()
INTERVALS = ("1m", "3m", "5m", "10m", "15m", "30m", "45m", "1h", "2h", "4h",
             "1d", "2d", "3d", "1w", "2w", "1mo", "3mo", "6mo", "1y")
INTRADAY = dict(zip(INTERVALS[:10], (1, 3, 5, 10, 15, 30, 45, 60, 120, 240), strict=True))
LEGACY_HORIZONS = (1, 3, 5, 10)
HORIZONS = (*LEGACY_HORIZONS, 20)
DIRECTIONS = ("bearish", "sideways", "bullish")
KNOWN_SOURCE = "Yahoo Finance (yfinance)"
NSE_BHAVCOPY = "NSE UDiFF CM Bhavcopy (unadjusted)"
DAILY_GAP_POLICY = "nse-yahoo-one-missing-session-v1"


def database():
    url = os.getenv("DATABASE_URL")
    if not url:
        raise ValueError("Set DATABASE_URL for the intelligence service.")
    return connect(url)


def clock():
    return datetime.now(timezone.utc)


def iso(value):
    return datetime.fromtimestamp(float(value), timezone.utc).isoformat()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()).hexdigest()


def read_rows(db, query, params=()):
    with db.cursor(row_factory=dict_row) as cursor:
        return cursor.execute(query, params).fetchall()


def coverage(db):
    return read_rows(db, """
        SELECT s.id AS stock_id,s.provider_symbol AS symbol,s.exchange,s.sector,p.interval,
               count(*)::int AS candles,min(p.session_date)::text AS first,max(p.session_date)::text AS last
        FROM stocks s JOIN (
            SELECT stock_id,'1d' AS interval,(timestamp AT TIME ZONE 'UTC')::date AS session_date FROM stock_prices
              WHERE candle_interval='1d' AND data_source=%s AND volume>0
                AND greatest(available_at,timestamp+interval '10 hours')<=now()
            UNION ALL
            SELECT i.stock_id,i.candle_interval,i.session_date FROM ml_imported_candles i
            WHERE i.volume>0 AND i.available_at<=now() AND (i.candle_interval <> '1d' OR NOT EXISTS (
              SELECT 1 FROM stock_prices p WHERE p.stock_id=i.stock_id AND p.timestamp=i.timestamp
                AND p.candle_interval='1d' AND p.data_source=%s AND p.volume>0 AND p.available_at<=now()))
        ) p ON p.stock_id=s.id GROUP BY s.id,p.interval ORDER BY symbol,p.interval
    """, (KNOWN_SOURCE, KNOWN_SOURCE))


def load_inputs(db, *, cutoff, interval, symbols=(), exchange=None, comparisons=(), indicators=(), retrospective=False, active_only=False):
    listings = read_rows(db, """
        SELECT id,provider_symbol AS symbol,exchange,sector,currency FROM stocks
        WHERE (%s::text[] IS NULL OR provider_symbol=ANY(%s) OR symbol=ANY(%s))
          AND (%s::text IS NULL OR exchange=%s::text) AND (NOT %s OR is_active) ORDER BY provider_symbol
    """, (list(symbols) or None, list(symbols), list(symbols), exchange, exchange, active_only))
    if not listings:
        return [], {}, {}
    ids = [row["id"] for row in listings]
    daily = read_rows(db, """
        SELECT stock_id,extract(epoch FROM timestamp)::float8 AS time,
            extract(epoch FROM available_at)::float8 AS "storedAt",open::float8,high::float8,low::float8,
            close::float8,volume::float8,data_source AS source,price_adjustment AS "priceAdjustment"
        FROM stock_prices WHERE stock_id=ANY(%s) AND candle_interval='1d' AND data_source=%s AND volume>0
          AND available_at<=%s AND timestamp+interval '10 hours'<=%s ORDER BY stock_id,timestamp
    """, (ids, KNOWN_SOURCE, cutoff, cutoff))
    imported = read_rows(db, """
        SELECT stock_id,candle_interval AS interval,extract(epoch FROM timestamp)::float8 AS time,
            extract(epoch FROM end_at)::float8 AS "endTime",extract(epoch FROM available_at)::float8 AS "storedAt",
            session_date::text AS "sessionDate",open::float8, high::float8,low::float8,close::float8,volume::float8,
            source, price_adjustment AS "priceAdjustment"
        FROM ml_imported_candles WHERE stock_id=ANY(%s) AND volume>0 AND end_at<=%s AND available_at<=%s
          ORDER BY stock_id,candle_interval,timestamp
    """, (ids, cutoff, cutoff))
    references = read_rows(db, """
        SELECT exchange,extract(epoch FROM timestamp)::float8 AS time,
          extract(epoch FROM min(known))::float8 AS "storedAt"
        FROM (
            SELECT s.exchange,p.timestamp,p.available_at AS known FROM stock_prices p JOIN stocks s ON s.id=p.stock_id
            WHERE p.candle_interval='1d' AND p.data_source=%s AND p.available_at<=%s AND p.volume>0
            UNION ALL
            SELECT i.exchange,p.timestamp,p.available_at FROM market_index_prices p JOIN market_indices i ON i.id=p.index_id
            WHERE p.candle_interval='1d' AND p.data_source=%s AND p.available_at<=%s
            UNION ALL
            SELECT s.exchange,p.timestamp,p.available_at FROM ml_imported_candles p JOIN stocks s ON s.id=p.stock_id
            WHERE p.candle_interval='1d' AND p.available_at<=%s AND p.volume>0
        ) observations GROUP BY exchange,timestamp ORDER BY timestamp
    """, (KNOWN_SOURCE, cutoff, KNOWN_SOURCE, cutoff, cutoff))
    benchmark_rows = read_rows(db, """
        SELECT i.symbol,extract(epoch FROM p.timestamp)::float8 AS time,
            extract(epoch FROM p.available_at)::float8 AS "storedAt",p.close::float8,
            p.price_adjustment AS "priceAdjustment"
        FROM market_index_prices p JOIN market_indices i ON i.id=p.index_id
        WHERE p.candle_interval='1d' AND p.available_at<=%s AND p.timestamp + interval '10 hours' <= %s
          AND p.data_source=%s ORDER BY i.symbol,p.timestamp
    """, (cutoff, cutoff, KNOWN_SOURCE))
    references_by_exchange = {}
    for row in references:
        references_by_exchange.setdefault(row["exchange"], []).append([row["time"], row["storedAt"]])
    benchmarks = {}
    for row in benchmark_rows:
        benchmarks.setdefault(row.pop("symbol"), []).append(row)
    raw = {row["id"]: {"daily": [], "native": {}, "exchange": row["exchange"], "reference": references_by_exchange.get(row["exchange"], []),
        "cutoff": cutoff.timestamp(), "interval": interval, "comparisons": list(comparisons),
        "indicators": list(indicators), "retrospective": retrospective} for row in listings}
    for row in daily:
        raw[row.pop("stock_id")]["daily"].append(row)
    for row in imported:
        group = raw[row.pop("stock_id")]
        stored_interval = row.pop("interval")
        if stored_interval == "1d":
            group["daily"].append(row)
        else:
            group["native"].setdefault(stored_interval, []).append(row)
    for group in raw.values():
        # Existing collector rows precede authorized imports at a duplicate
        # session. The latter cannot override existing brokerage data.
        unique = {}
        for bar in group["daily"]:
            unique.setdefault(bar["time"], bar)
        group["daily"] = [unique[key] for key in sorted(unique)]
    return listings, raw, benchmarks


def bridge(inputs):
    results = subprocess.run(["node", str(BRIDGE)], input=json.dumps(inputs, allow_nan=False),
                             capture_output=True, text=True, timeout=35, check=True)
    return json.loads(results.stdout)


def gap_input(group, *, stress_offset=None):
    """Use one provider/adjustment regime; an imported candle can establish a session but never fill this tensor."""
    daily = [row for row in group["daily"] if row["source"] == KNOWN_SOURCE and row["priceAdjustment"] == "provider_ohlc"]
    return {**group, "daily": daily, "gapAware": True, "stressOffset": stress_offset}


def missing_in_window(bars, start, end):
    first, last = bars[start], bars[end]
    return last["sessionOrdinal"] - first["sessionOrdinal"] - (end - start) + len(first["missingSessions"])


def align_benchmark(clock_values, bars, retrospective, end_times=None):
    """Preserve unavailable values. A past correction cannot replace a newer session."""
    ordered = sorted((bar["time"] + 36000 if retrospective else max(bar["time"] + 36000, bar["storedAt"]), i)
                     for i, bar in enumerate(bars))
    result = np.full(len(clock_values), np.nan)
    closed = (np.searchsorted([bar["time"] + 36000 for bar in bars], end_times, side="right") - 1
              if end_times is not None else None)
    seen = set()
    cursor = 0
    latest = -1
    for pos in np.argsort(clock_values, kind="stable"):
        cutoff = clock_values[pos]
        while cursor < len(ordered) and ordered[cursor][0] <= cutoff:
            latest = max(latest, ordered[cursor][1])
            seen.add(ordered[cursor][1])
            cursor += 1
        candidate = latest if closed is None else min(latest, closed[pos])
        if (candidate > 0 and candidate in seen and candidate - 1 in seen and
                cutoff - bars[candidate]["time"] < 5 * 86400 and
                bars[candidate].get("priceAdjustment") == bars[candidate - 1].get("priceAdjustment")):
            result[pos] = bars[candidate]["close"] / bars[candidate - 1]["close"] - 1
    return result


def imported_schedule(interval, start, end, session, exchange=None):
    midnight = datetime.combine(session, datetime.min.time(), tzinfo=timezone.utc)
    if interval in INTRADAY:
        close = midnight.replace(hour=10)
        offset = (start - midnight).total_seconds() - 13500
        duration = INTRADAY[interval] * 60
        return (session.weekday() < 5 and 0 <= offset < 22500 and offset % duration == 0 and
                end == min(start + timedelta(seconds=duration), close))
    _, close = session_boundaries(exchange, session)
    if interval == "1d":
        return start == midnight and end == close
    if start.time() != datetime.min.time() or start.date() > session:
        return False
    if interval in ("2d", "3d"):
        days = (session - start.date()).days
        return int(interval[0]) - 1 <= days <= 6 - start.weekday() and end == close
    if interval in ("1w", "2w"):
        width = 7 if interval == "1w" else 14
        boundary = start + timedelta(days=width)
        aligned = (start.date() - date(1970, 1, 5)).days % width == 0
    else:
        width = {"1mo": 1, "3mo": 3, "6mo": 6, "1y": 12}[interval]
        month = start.month - 1 + width
        boundary = start.replace(year=start.year + month // 12, month=month % 12 + 1, day=1)
        aligned = start.day == 1 and (start.month - 1) % width == 0
    return aligned and close < boundary and end == boundary


def import_authorized(db, path, source, adjustment, interval, symbol):
    source = source.strip()
    if not source or len(source) > 120 or source.casefold() == KNOWN_SOURCE.casefold():
        raise ValueError("Provide the authorized dataset's distinct source name.")
    if interval not in INTERVALS or adjustment not in ("provider_ohlc", "corporate_action_adjusted"):
        raise ValueError("Select a registered interval and price adjustment.")
    suffix = path.suffix.lower()
    if suffix not in (".csv", ".parquet"):
        raise ValueError("Use an authorized CSV or Parquet file.")
    table = pd.read_parquet(path) if suffix == ".parquet" else pd.read_csv(path, dtype={"volume": str})
    columns = ["timestamp", "end_at", "available_at", "session_date", "open", "high", "low", "close", "volume"]
    if len(table) == 0 or set(columns) - set(table):
        raise ValueError("The input file is empty or missing necessary OHLCV and availability fields.")
    listing = db.execute("SELECT id,exchange FROM stocks WHERE provider_symbol=%s", (symbol,)).fetchone()
    if listing is None:
        raise ValueError("Use a provider-qualified symbol from the instrument master.")
    records = []
    now = clock()
    for stamp, close_time, known, session, opening, high, low, close, volume in table[columns].itertuples(index=False, name=None):
        raw_times = tuple(pd.Timestamp(value) for value in (stamp, close_time, known))
        if any(pd.isna(value) or value.tzinfo is None for value in raw_times):
            raise ValueError("Every timestamp must have an explicit timezone.")
        start, end, availability = (value.tz_convert("UTC").to_pydatetime() for value in raw_times)
        session = pd.Timestamp(session).date()
        if pd.isna(session):
            raise ValueError("Every candle needs its observed exchange session date.")
        if not start < end <= availability <= now:
            raise ValueError("Import only completed bars with ordered availability timestamps.")
        if not imported_schedule(interval, start, end, session, listing[1]):
            raise ValueError("The candle does not match its registered interval and exchange session bounds.")
        prices = np.array([opening, high, low, close], dtype=float)
        if not np.isfinite(prices).all() or min(prices) <= 0 or not (low <= min(opening, close) <= max(opening, close) <= high):
            raise ValueError("Invalid OHLC geometry.")
        try:
            size = Decimal(str(volume))
        except InvalidOperation as error:
            raise ValueError("Invalid volume.") from error
        if not size.is_finite() or not 0 <= size < 2**63 or size != size.to_integral_value():
            raise ValueError("Invalid volume.")
        records.append((listing[0], interval, start, end, availability, session, *map(float, prices), int(size), source, adjustment))
    records.sort(key=lambda record: record[2])
    if any(left[3] > right[2] for left, right in zip(records, records[1:])):
        raise ValueError("Duplicate or overlapping candles in this file.")
    return persist_research_candles(db, records)


def import_nse_bhavcopy(db, path, session):
    """Import an official, unadjusted cash-market report for a reviewed special session."""
    if session.isoformat() not in NSE["special"]:
        raise ValueError("Select a reviewed NSE special session.")
    now = clock()
    midnight = datetime.combine(session, datetime.min.time(), tzinfo=timezone.utc)
    _, end = session_boundaries("NSE", session)
    if end > now:
        raise ValueError("Import only completed NSE sessions.")
    name = f"BhavCopy_NSE_CM_0_0_0_{session:%Y%m%d}_F_0000.csv"
    listings = dict(db.execute("SELECT symbol,id FROM stocks WHERE exchange='NSE' AND is_active").fetchall())
    records = {}
    try:
        with ZipFile(path) as archive:
            if archive.namelist() != [name] or archive.getinfo(name).file_size > 20_000_000:
                raise ValueError("The archive must contain the matching NSE UDiFF CM report.")
            with archive.open(name) as member, io.TextIOWrapper(member, encoding="utf-8-sig", newline="") as report:
                reader = csv.DictReader(report)
                price_fields = ("OpnPric", "HghPric", "LwPric", "ClsPric")
                if not {"TckrSymb", "SctySrs", "TradDt", "BizDt", "Sgmt", "Src", "TtlTradgVol", *price_fields} <= set(reader.fieldnames or []):
                    raise ValueError("The NSE report is missing required UDiFF fields.")
                for row in reader:
                    symbol = row["TckrSymb"].strip()
                    if row["SctySrs"].strip() != "EQ" or symbol not in listings:
                        continue
                    if (symbol in records or row["TradDt"] != session.isoformat() or row["BizDt"] != session.isoformat()
                            or row["Sgmt"] != "CM" or row["Src"] != "NSE"):
                        raise ValueError(f"Unexpected NSE report row for {symbol}.")
                    opening, high, low, closing = (Decimal(row[key]) for key in price_fields)
                    volume = int(row["TtlTradgVol"])
                    prices = (opening, high, low, closing)
                    if (not all(value.is_finite() for value in prices) or low <= 0 or
                            not low <= min(opening, closing) <= max(opening, closing) <= high or not 0 < volume < 2**63):
                        raise ValueError(f"Invalid NSE OHLCV for {symbol}.")
                    records[symbol] = (listings[symbol], "1d", midnight, end, now, session, *prices, volume,
                                       NSE_BHAVCOPY, "provider_ohlc")
    except (BadZipFile, InvalidOperation, TypeError, AttributeError) as error:
        raise ValueError("Invalid NSE UDiFF CM report.") from error
    if not records:
        raise ValueError("The report contains no eligible active NSE listings.")
    with path.open("rb") as archive:
        checksum = hashlib.file_digest(archive, "sha256").hexdigest()
    return {"source": NSE_BHAVCOPY, "session": session.isoformat(), "report": name, "sha256": checksum,
            "matched": len(records), "imported": persist_research_candles(db, list(records.values()))}
