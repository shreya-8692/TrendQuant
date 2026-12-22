import csv
from dataclasses import dataclass, astuple
from pathlib import Path

import psycopg
from psycopg import sql

MASTER = Path(__file__).resolve().parents[3] / "database/seeds/instruments.csv"
TABLES = {
    "stock": ("stocks", "stock_prices", "stock_id"),
    "index": ("market_indices", "market_index_prices", "index_id"),
}


@dataclass(frozen=True)
class Instrument:
    kind: str
    symbol: str
    provider_symbol: str
    name: str
    exchange: str
    sector: str
    industry: str
    currency: str


def connect(database_url: str):
    return psycopg.connect(database_url, autocommit=True, connect_timeout=5,
                           options="-c statement_timeout=20000 -c timezone=UTC")


def seed_metadata(connection, path: Path = MASTER) -> None:
    with path.open(newline="", encoding="utf-8") as handle, connection.transaction():
        for row in csv.DictReader(handle):
            instrument = Instrument(**row)
            if instrument.kind == "stock":
                connection.execute("""
                    INSERT INTO stocks (symbol, provider_symbol, company_name, exchange, sector, industry, currency)
                    VALUES (%s,%s,%s,%s,%s,%s,%s)
                    ON CONFLICT (exchange, symbol) DO UPDATE SET
                        company_name = EXCLUDED.company_name, sector = EXCLUDED.sector,
                        industry = EXCLUDED.industry, currency = EXCLUDED.currency, updated_at = now()
                    WHERE stocks.provider_symbol = EXCLUDED.provider_symbol
                """, astuple(instrument)[1:])
            elif instrument.kind == "index":
                connection.execute("""
                    INSERT INTO market_indices (symbol, provider_symbol, index_name, exchange)
                    VALUES (%s,%s,%s,%s)
                    ON CONFLICT (symbol) DO UPDATE SET index_name = EXCLUDED.index_name
                    WHERE market_indices.provider_symbol = EXCLUDED.provider_symbol
                """, astuple(instrument)[1:5])
            else:
                raise ValueError("Unexpected instrument kind in master.")


def instruments(connection, kinds):
    for kind in kinds:
        table = sql.Identifier(TABLES[kind][0])
        for key, symbol in connection.execute(sql.SQL("SELECT id, provider_symbol FROM {} ORDER BY id").format(table)):
            yield kind, key, symbol


def persist_research_candles(db, records):
    with db.transaction(), db.cursor() as cursor:
        cursor.executemany("""
            INSERT INTO ml_imported_candles(stock_id,candle_interval,timestamp,end_at,available_at,session_date,
                open,high,low,close,volume,source,price_adjustment)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (stock_id,candle_interval,timestamp) DO NOTHING
        """, records)
        return cursor.rowcount


def persist(connection, kind, key, candles, source, adjustment, fetched_at):
    owner_table, price_table, foreign_key = map(sql.Identifier, TABLES[kind])
    with connection.transaction(), connection.cursor() as cursor:
        cursor.executemany(sql.SQL("""
            INSERT INTO {table} ({key}, timestamp, candle_interval, open, high, low, close, volume, price_adjustment, data_source)
            VALUES (%s,%s,'1d',%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT ({key}, candle_interval, timestamp) DO UPDATE SET
                open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close,
                volume = EXCLUDED.volume, price_adjustment = EXCLUDED.price_adjustment, data_source = EXCLUDED.data_source
        """).format(table=price_table, key=foreign_key),
            [(key, *astuple(candle), adjustment, source) for candle in candles])

        latest = connection.execute(sql.SQL("""
            SELECT timestamp, close, volume, data_source FROM {table}
            WHERE {key} = %s AND candle_interval = '1d' AND data_source = %s AND price_adjustment = %s
            ORDER BY timestamp DESC LIMIT 2
        """).format(table=price_table, key=foreign_key), (key, source, adjustment)).fetchall()
        stamp, close, volume, _ = latest[0]
        previous_stamp, previous_close = latest[1][:2] if len(latest) > 1 else (None, None)
        change = close - previous_close if previous_close is not None else None
        percent = change * 100 / previous_close if change is not None else None
        if stamp > candles[-1].timestamp:
            return
        if kind == "stock":
            connection.execute("""
                INSERT INTO stock_quotes (stock_id, last_price, previous_close, previous_timestamp, price_change,
                    change_percent, volume, quote_timestamp, fetched_at, data_source)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT (stock_id) DO UPDATE SET last_price = EXCLUDED.last_price,
                    previous_close = EXCLUDED.previous_close, previous_timestamp = EXCLUDED.previous_timestamp,
                    price_change = EXCLUDED.price_change, change_percent = EXCLUDED.change_percent,
                    volume = EXCLUDED.volume, quote_timestamp = EXCLUDED.quote_timestamp,
                    fetched_at = EXCLUDED.fetched_at, data_source = EXCLUDED.data_source
                WHERE EXCLUDED.quote_timestamp >= stock_quotes.quote_timestamp
            """, (key, close, previous_close, previous_stamp, change, percent, volume, stamp, fetched_at, source))
            connection.execute(sql.SQL("""
                UPDATE {} SET is_active = true, updated_at = now() WHERE id = %s AND NOT is_active
            """).format(owner_table), (key,))
        else:
            connection.execute("""
                UPDATE market_indices SET latest_value = %s, previous_close = %s, change_percent = %s,
                    quote_timestamp = %s, fetched_at = %s, data_source = %s, updated_at = now()
                WHERE id = %s AND (quote_timestamp IS NULL OR quote_timestamp <= %s)
            """, (close, previous_close, percent, stamp, fetched_at, source, key, stamp))
