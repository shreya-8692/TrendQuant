"""Reviewed exchange session expectations for research and collection."""
import json
import os
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path

from .normalize import INDIA

CALENDAR = json.loads((Path(__file__).resolve().parents[3] / "database/exchange_sessions.json").read_text())
NSE = CALENDAR["NSE"]
NSE_SOURCE = "NSE equity calendar CMTR59124 / CMTR71775 / CMTR76941 / CMTR77754"
NSE_HOLIDAYS = frozenset(NSE["holidays"])


def configured_days(key):
    return {date.fromisoformat(day.strip()) for day in os.getenv(key, "").split(",") if day.strip()}


def session_boundaries(exchange, day):
    config = CALENDAR.get(exchange)
    value = day.isoformat()
    special = config["special"].get(value) if config else None
    opening, closing = 13_500, 36_000
    if special:
        opening, closing = special["openUtcSeconds"], special["closeUtcSeconds"]
    elif config and day.year == config["year"] and value >= config["closingAuction"]["from"]:
        closing = config["closingAuction"]["closeUtcSeconds"]
    midnight = datetime.combine(day, time(), timezone.utc)
    return midnight + timedelta(seconds=opening), midnight + timedelta(seconds=closing)


def expected_session(exchange, at, *, ready=False):
    """Use published dates or explicit local dates and the end of the daily close process."""
    local_day = at.astimezone(INDIA).date()
    included = configured_days("MARKET_TRADING_DAYS")
    closed = configured_days("MARKET_HOLIDAYS")
    for offset in range(15):
        day = local_day - timedelta(days=offset)
        if day in closed:
            continue
        value = day.isoformat()
        known_nse = exchange == "NSE" and (value in NSE["special"] or
            day.year == NSE["year"] and day.weekday() < 5 and value not in NSE_HOLIDAYS)
        if day in included or known_nse:
            closed_at = session_boundaries(exchange, day)[1]
            if at < (max(provider_ready(day), closed_at) if ready else closed_at):
                continue
            return day, NSE_SOURCE if known_nse else "Reviewed local exchange dates"
    return None, "Exchange calendar unavailable"


def provider_ready(day):
    return datetime.combine(day, time(17), INDIA).astimezone(timezone.utc)
