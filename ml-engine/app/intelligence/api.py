import importlib.util
import os
import secrets
import subprocess
from datetime import date, datetime
from threading import BoundedSemaphore
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from psycopg import Error

from app.market.freshness import market_freshness
from app.market.provider import YahooProvider
from app.market.sync import refresh_intraday, synchronize

from .data import HORIZONS, INTERVALS, clock, coverage, database, read_rows
from .inference import analyze, history
from .outcomes import observe_outcomes, signal_performance
from .registry import ArtifactError, metrics, models

busy = BoundedSemaphore(1)
refreshing = BoundedSemaphore(1)


def authenticated(x_trendquant_ml_key: str = Header(default="")):
    key = os.getenv("INTELLIGENCE_TOKEN")
    if not key or not secrets.compare_digest(key.encode(), x_trendquant_ml_key.encode()):
        raise HTTPException(404, "Intelligence endpoint is unavailable.")


router = APIRouter(prefix="/internal/intelligence", dependencies=[Depends(authenticated)])


class AnalysisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    symbol: str = Field(min_length=1, max_length=30, pattern=r"^[A-Z0-9^][A-Z0-9.^=&-]*$")
    exchange: Literal["NSE", "BSE"]
    interval: str
    startDate: date
    endDate: date
    startTime: int | None = Field(default=None, strict=True, ge=-62135596800, le=253402300799)
    endTime: int | None = Field(default=None, strict=True, ge=-62135596800, le=253402300799)
    comparisonTimeframes: list[str] = Field(default_factory=list, max_length=3)
    indicatorFeatures: list[dict[str, Any]] = Field(default_factory=list, max_length=8)
    forecastHorizon: int = 5
    minimumConfidence: float = Field(default=0, ge=0, le=1)
    cooldownBars: int = Field(default=3, ge=0, le=20, strict=True)
    accountId: int | None = Field(default=None, ge=1)
    hasHolding: bool = False
    marketObservation: datetime | None = None
    replayTime: datetime | None = None

    @model_validator(mode="after")
    def valid_configuration(self):
        if self.interval not in INTERVALS or self.forecastHorizon not in HORIZONS or self.startDate > self.endDate:
            raise ValueError("Unsupported interval, horizon or date order.")
        if 0 < self.minimumConfidence < .55:
            raise ValueError("Choose the validated threshold or a confidence floor of at least 55%.")
        if len(set(self.comparisonTimeframes)) != len(self.comparisonTimeframes) or any(
            interval not in INTERVALS or interval == self.interval for interval in self.comparisonTimeframes
        ):
            raise ValueError("Invalid comparison intervals.")
        if (self.endDate - self.startDate).days > 366 * 60:
            raise ValueError("Select no more than 60 years of history.")
        if ((self.startTime is None) != (self.endTime is None) or self.startTime is not None and
                not 0 <= self.endTime - self.startTime <= 60 * 366 * 86400):
            raise ValueError("Use ordered viewport bounds in Unix seconds.")
        if self.replayTime is not None and (self.replayTime.tzinfo is None or self.replayTime > clock() or self.accountId or self.marketObservation):
            raise ValueError("Use a historical replay clock without a current-market account.")
        if self.marketObservation is not None and (self.marketObservation.tzinfo is None or not self.accountId):
            raise ValueError("An eligible paper observation requires a current-market account and timezone.")
        return self


def market_listing(db, symbol):
    rows = read_rows(db, "SELECT id, exchange, provider_symbol, currency FROM stocks WHERE provider_symbol=%s", (symbol,))
    if not rows:
        raise HTTPException(404, "The stock is unavailable.")
    return rows[0]


def market_snapshot(db, listing, at):
    market = market_freshness(db, listing, at)
    intraday = read_rows(db, """
        SELECT close::float8 AS price, end_at AS "observedAt", available_at AS "fetchedAt", source
        FROM ml_imported_candles
        WHERE stock_id=%s AND candle_interval='5m' AND source=%s AND price_adjustment=%s AND available_at<=%s
        ORDER BY timestamp DESC LIMIT 1
    """, (listing["id"], YahooProvider.source, YahooProvider.adjustment, at))
    market["intraday"] = ({
        **intraday[0], "currency": listing["currency"],
        "delayMinutes": 15 if listing["exchange"] == "BSE" else None,
    } if intraday else None)
    return market


@router.get("/live-quotes")
async def live_quotes(request: Request):
    if not request.client or request.client.host not in ("127.0.0.1", "::1"):
        raise HTTPException(404, "Intelligence endpoint is unavailable.")
    feed = getattr(request.app.state, "live_quotes", None)
    return {"enabled": feed is not None, "quotes": feed.snapshot(clock()) if feed else {}}


@router.get("/market-data/{symbol}")
def market_data(symbol: str):
    try:
        with database() as db:
            return market_snapshot(db, market_listing(db, symbol), clock())
    except (Error, ValueError) as error:
        raise HTTPException(503, "Market data status is unavailable.") from error


@router.post("/market-data/{symbol}/refresh")
def refresh_market_data(symbol: str, intraday_only: bool = False):
    if not refreshing.acquire(blocking=False):
        raise HTTPException(429, "A market data refresh is already running.")
    try:
        with database() as db:
            listing = market_listing(db, symbol)
            provider = YahooProvider(attempts=2)
            result = ({"status": "skipped"} if intraday_only else
                      synchronize(db, provider, "quotes", "5d", (listing["provider_symbol"],)))
            intraday = ({"status": "skipped", "message": "Intraday refresh paused after the provider rate limit."}
                        if result.get("rate_limited") else refresh_intraday(db, provider, listing["id"], listing["provider_symbol"]))
            outcomes = observe_outcomes(db, limit=50) if not intraday_only and result["status"] == "success" else None
            return {"run": result, "intradayRun": intraday, "market": market_snapshot(db, listing, clock()), "outcomes": outcomes}
    except (Error, ValueError, OSError) as error:
        raise HTTPException(503, "Market data refresh is unavailable.") from error
    finally:
        refreshing.release()


@router.post("/analyze")
def analyze_candles(request: AnalysisRequest):
    inference_available = all(importlib.util.find_spec(name) for name in ("torch", "scipy"))
    if not busy.acquire(blocking=False):
        raise HTTPException(429, "An analysis is already running.")
    try:
        with database() as db:
            try:
                return analyze(db, request, inference_available=inference_available)
            except ArtifactError as error:
                raise HTTPException(503, "A trusted local model artifact could not be loaded.") from error
            except (OSError, subprocess.SubprocessError) as error:
                raise HTTPException(503, "The local research feature service is unavailable.") from error
            except ValueError as error:
                raise HTTPException(422, "The selected model inputs could not be validated.") from error
    except (Error, ValueError) as error:
        raise HTTPException(503, "The research database is unavailable.") from error
    finally:
        busy.release()


@router.get("/models")
def registry_status():
    try:
        with database() as db:
            entries = models(db)
            summary = [{key: info[key] for key in ("id", "architecture", "task", "interval", "sequenceLength", "datasetVersion",
                       "validationStatus", "selectionScore", "trainedAt", "featureVersion", "retrospective")} for info in entries]
            return {"items": summary, "coverage": coverage(db), "horizons": HORIZONS, "registeredIntervals": INTERVALS}
    except (Error, ValueError) as error:
        raise HTTPException(503, "The research registry is unavailable.") from error


@router.get("/signal-performance")
def performance(account_id: int = Query(ge=1)):
    try:
        with database() as db:
            return {"items": signal_performance(db, account_id)}
    except (Error, ValueError) as error:
        raise HTTPException(503, "Signal evaluation is unavailable.") from error


@router.get("/model-metrics/{identifier}")
def registry_metrics(identifier: str):
    try:
        with database() as db:
            rows = metrics(db, identifier)
            if rows is None:
                raise HTTPException(404, "Model metrics are unavailable.")
            return rows
    except (Error, ValueError) as error:
        raise HTTPException(503, "The research registry is unavailable.") from error


@router.get("/{kind}/{symbol}")
def recorded(kind: Literal["patterns", "signals", "predictions"], symbol: str, interval: str | None = None,
             before: int | None = Query(None, ge=1), limit: int = Query(40, ge=1, le=200),
             account_id: int | None = Query(None, ge=1), horizon: int | None = None,
             from_time: int | None = Query(None, ge=-62135596800, le=253402300799),
             to_time: int | None = Query(None, ge=-62135596800, le=253402300799)):
    if interval is not None and interval not in INTERVALS:
        raise HTTPException(422, "Unsupported interval.")
    if horizon is not None and (kind == "patterns" or horizon not in HORIZONS):
        raise HTTPException(422, "Unsupported horizon.")
    if (from_time is None) != (to_time is None) or from_time is not None and not 0 <= to_time - from_time <= 60 * 366 * 86400:
        raise HTTPException(422, "Unsupported time range.")
    try:
        with database() as db:
            return history(db, kind, symbol, interval, before, limit, account_id, from_time, to_time, horizon)
    except (Error, ValueError) as error:
        raise HTTPException(503, "The research history is unavailable.") from error
