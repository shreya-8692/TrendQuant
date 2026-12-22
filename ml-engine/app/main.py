import asyncio
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Event, Thread

from fastapi import FastAPI, Response

# Preserve both the documented script entry point and uvicorn module imports.
if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

if __name__ == "__main__":
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[1] / ".env")

from app.intelligence.api import router as intelligence_router
from app.intelligence.outcomes import observe_outcomes
from app.market.live import LiveQuotes
from app.market.provider import YahooProvider
from app.market.sync import schedule

@asynccontextmanager
async def lifespan(app):
    stopped = Event()
    url = os.getenv("DATABASE_URL")
    if url and os.getenv("DEV_MARKET_SYNC") == "true":
        Thread(target=schedule, args=(url, YahooProvider(), stopped), kwargs={"on_sync": observe_outcomes},
               name="market-sync", daemon=True).start()
    app.state.live_quotes = None
    if url and os.getenv("INTELLIGENCE_TOKEN") and os.getenv("DEV_MARKET_LIVE") == "true":
        app.state.live_quotes = LiveQuotes()
    live_task = asyncio.create_task(app.state.live_quotes.run(url)) if app.state.live_quotes else None
    try:
        yield
    finally:
        stopped.set()
        if live_task:
            live_task.cancel()
            await asyncio.gather(live_task, return_exceptions=True)


app = FastAPI(title="TrendQuant AI ML Engine", lifespan=lifespan)
app.include_router(intelligence_router)


@app.get("/health")
def health(response: Response) -> dict[str, str]:
    response.headers["Cache-Control"] = "no-store"
    return {"service": "ml-engine", "status": "ok"}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.getenv("UVICORN_HOST", "127.0.0.1"),
        port=int(os.getenv("UVICORN_PORT", "8000")),
    )
