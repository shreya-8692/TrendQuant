"""Separate exchange expectations, stored candles and quote eligibility."""
from datetime import datetime, time, timedelta, timezone

from psycopg.rows import dict_row

from .normalize import INDIA
from .sessions import expected_session, provider_ready, session_boundaries


def market_freshness(db, listing, at, *, retrospective=False):
    expected, calendar = expected_session(listing["exchange"], at)
    current = at.astimezone(INDIA).date()
    last_day = current if session_boundaries(listing["exchange"], current)[1] <= at else current - timedelta(days=1)
    date_bound = datetime.combine(last_day + timedelta(days=1), time(), timezone.utc)
    with db.cursor(row_factory=dict_row) as cursor:
        row = cursor.execute("""
            SELECT p.timestamp, p.available_at, p.close, p.data_source, p.price_adjustment,
                   q.quote_timestamp, q.fetched_at, q.last_price, q.data_source AS quote_source
            FROM stock_prices p LEFT JOIN stock_quotes q ON q.stock_id=p.stock_id
            WHERE p.stock_id=%s AND p.candle_interval='1d' AND p.volume>0
              AND p.timestamp<%s AND (%s OR p.available_at<=%s)
            ORDER BY p.timestamp DESC LIMIT 1
        """, (listing["id"], date_bound, retrospective, at)).fetchone()
    actual = row["timestamp"].astimezone(timezone.utc).date() if row else None
    fetched = row["fetched_at"] if row else None
    quote_matches = bool(row and row["quote_timestamp"] == row["timestamp"] and row["last_price"] == row["close"] and
                         row["quote_source"] == row["data_source"] == "Yahoo Finance (yfinance)" and
                         row["price_adjustment"] == "provider_ohlc")
    if actual is None:
        status, reason = "unavailable", "No completed daily observation is available at the assessment time."
    elif expected is not None and actual != expected:
        pending = at < provider_ready(expected)
        status = "awaiting_provider" if pending else "stale"
        reason = f"Expected {expected.isoformat()}, latest available {actual.isoformat()}."
    elif expected is None:
        status, reason = "unverified", "A reviewed session expectation is unavailable for this exchange and date."
    elif retrospective:
        status, reason = "as_of", "Assessed at the selected historical candle or replay clock using stored revisions."
    else:
        status, reason = "recent", "The expected completed daily candle is available."
    quote_eligible = bool(not retrospective and quote_matches and fetched and at - timedelta(hours=36) <= fetched <= at)
    if retrospective:
        quote_reason = "Historical coverage is assessed independently of today's quote."
    elif not quote_matches or not fetched or fetched > at:
        quote_reason = "The stored quote does not match the completed provider OHLC candle at this time."
    elif not quote_eligible:
        quote_reason = "The matching provider quote was fetched over 36 hours ago."
    else:
        quote_reason = "The stored provider quote matches the candle and is within 36 hours."
    return {"status": status, "reason": reason, "assessedAt": at.isoformat(), "calendar": calendar,
            "expectedSession": expected.isoformat() if expected else None,
            "availableSession": actual.isoformat() if actual else None,
            "quoteFetchedAt": fetched.isoformat() if fetched and fetched <= at else None,
            "source": row["data_source"] if row else None, "historical": retrospective,
            "quoteEligible": quote_eligible, "quoteReason": quote_reason,
            "eligible": status == "recent" and quote_eligible}
