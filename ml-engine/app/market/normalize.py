from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

INDIA = ZoneInfo("Asia/Kolkata")
FIELDS = ("Open", "High", "Low", "Close", "Volume")


@dataclass(frozen=True)
class Candle:
    timestamp: datetime
    open: float
    high: float
    low: float
    close: float
    volume: int


def valid_rows(frame: pd.DataFrame, symbol: str):
    if frame.empty:
        return
    if isinstance(frame.columns, pd.MultiIndex):
        for level in range(frame.columns.nlevels):
            if symbol in frame.columns.get_level_values(level):
                frame = frame.xs(symbol, axis=1, level=level)
                break
    if not set(FIELDS).issubset(frame.columns) or not frame.columns.is_unique:
        return

    for stamp, *values in frame.loc[:, list(FIELDS)].itertuples():
        if not isinstance(stamp, (pd.Timestamp, datetime)) or pd.isna(stamp):
            continue
        try:
            open_price, high, low, close, volume = map(float, values)
        except (ValueError, TypeError, OverflowError):
            continue
        if not np.isfinite([open_price, high, low, close, volume]).all():
            continue
        if not (0 < low <= min(open_price, close) <= max(open_price, close) <= high < 1e12):
            continue
        if not (0 <= volume < 2**63 and volume.is_integer()):
            continue
        yield Candle(stamp, open_price, high, low, close, int(volume))


def normalize_daily(frame: pd.DataFrame, symbol: str, now: datetime) -> list[Candle]:
    """Use exchange session dates for daily bars. UTC midnight encodes the date."""
    local_now = now.astimezone(INDIA)
    candles = {}
    for candle in valid_rows(frame, symbol):
        stamp = candle.timestamp
        session = (stamp.astimezone(INDIA) if stamp.tzinfo else stamp).date()
        if session > local_now.date() or (
            session == local_now.date() and local_now.time() < time(17)
        ):
            continue
        timestamp = datetime.combine(session, time(), tzinfo=timezone.utc)
        candles[timestamp] = Candle(timestamp, candle.open, candle.high, candle.low, candle.close, candle.volume)
    return [candles[timestamp] for timestamp in sorted(candles)]


def normalize_five_minute(frame: pd.DataFrame, symbol: str, fetched: datetime):
    """Return completed five-minute observations from regular equity hours."""
    span = timedelta(minutes=5)
    candles = {}
    for candle in valid_rows(frame, symbol):
        if candle.timestamp.tzinfo is None or candle.volume == 0:
            continue
        start = candle.timestamp.astimezone(INDIA)
        day = start.date()
        open_at = datetime.combine(day, time(9, 15), INDIA)
        close_at = datetime.combine(day, time(15, 30), INDIA)
        end = start + span
        if day.weekday() >= 5 or not open_at <= start < close_at or (start - open_at) % span:
            continue
        if start <= fetched:
            candles[start] = (end, day, candle)

    latest = {}
    for start in sorted(candles):
        latest[start.date()] = start
    for start, (end, day, candle) in sorted(candles.items()):
        # The newest provider row may still be forming or delayed in transit.
        close_at = datetime.combine(day, time(15, 30), INDIA)
        last_bar_settled = end == close_at and close_at + timedelta(minutes=15) <= fetched
        if end <= fetched and (start < latest[day] or last_bar_settled):
            yield start.astimezone(timezone.utc), end.astimezone(timezone.utc), day, candle
