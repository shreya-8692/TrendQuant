# Market data collection

The starter master in `database/seeds/instruments.csv` contains 53 equity candidates across NSE and BSE and three index candidates. It includes the Nifty 50 constituents from the exchange file reviewed on 9 December 2026, Wipro, the BSE listing for Reliance, and the legacy `TATAMOTORS.NS` symbol. The collector activates equities after validating daily provider candles. [Nifty 50 constituent CSV](https://archives.nseindia.com/content/indices/ind_nifty50list.csv)

| Index | Provider symbol |
| --- | --- |
| NIFTY 50 | `^NSEI` |
| SENSEX | `^BSESN` |
| BANK NIFTY | `^NSEBANK` |

## Commands

Run from `ml-engine/`, with the project's virtual environment installed and `DATABASE_URL` configured in `.env`.

```bash
set -a
source .env
set +a
.venv/bin/python -m app.market.sync seed
.venv/bin/python -m app.market.sync backfill --period 5y
.venv/bin/python -m app.market.sync incremental
.venv/bin/python -m app.market.sync quotes --symbol RELIANCE.NS
.venv/bin/python -m app.market.sync indices
.venv/bin/python -m app.market.sync status
.venv/bin/python -m app.market.sync schedule
```

You can also inject the environment through the invoking process in place of sourcing `.env`. Use `--symbol` repeatedly to limit a one-off run to exact provider symbols. The scheduled process refreshes the latest stored closed daily candles and quotes every `MARKET_QUOTE_SECONDS` (default 900), with a one-month overlap every `MARKET_INCREMENTAL_SECONDS` (default 86,400). The backfill defaults to about five years through `MARKET_BACKFILL_PERIOD`. One PostgreSQL advisory lock covers concurrent collectors. Batches are transactional per instrument and upsert each candle's natural key. Successful, partial and failed runs are recorded. Failed instrument updates keep the previous valid data.

The Yahoo adapter makes sequential requests with at least one second between calls, a request timeout and bounded retries. It stops the current synchronization on persistent rate limiting. The collector is a local CLI and exposes no network endpoints that trigger jobs.

## Data quality

- Quotes are derived from the latest two stored daily closes of the same provider and adjustment mode. The quote timestamp is the trading session date. The fetch timestamp records when the collector last confirmed that observation.
- Same-day bars are eligible after 17:00 IST. Missing or invalid bars, including missing trading sessions, create no synthetic rows.
- The adapter requests `auto_adjust=False` and stores adjustment metadata as `provider_ohlc`. Yahoo's underlying historical prices can still reflect split adjustments or corrections. [yfinance history options](https://ranaroussi.github.io/yfinance/reference/yfinance.price_history.html)
- The UI shows the source, trading date and fetch timestamp in Indian time. Quotes are stale when the trading date is older than `MARKET_STALE_HOURS` (default 96 hours), or the provider observation has gone unconfirmed for more than 36 hours.
- Normal weekends are treated as closed. Set `MARKET_HOLIDAYS` and `MARKET_TRADING_DAYS` to current, authoritative comma-separated exchange dates. Confirmed regular sessions use 09:15–15:30 Asia/Kolkata. Unconfigured weekdays are reported as unknown. Special sessions are outside the model.
- The loopback research chart can refresh five days of Yahoo Finance five-minute stock candles on demand. It keeps completed regular-session bars with their timestamps, provider, adjustment regime and first storage time. The chart and opted-in loopback screener show the most recent stored five-minute close. Screener sorting, scheduled collection and paper order execution use daily observations. Provider latency and throttling can affect the intraday snapshot. Yahoo lists a 15-minute delay for BSE. [Yahoo Finance exchange coverage](https://help.yahoo.com/kb/finance/article-exchanges-data-delays-sln2310.html)
- Set `DEV_MARKET_LIVE=true` in `ml-engine/.env` and restart FastAPI to enable the optional live NSE feed in the loopback research workspace. Markets and stock details display the last provider tick with its observation time. The live display expires quotes more than a minute old and uses the completed candles separately for analysis. [yfinance live streaming](https://ranaroussi.github.io/yfinance/reference/yfinance.websocket.html)
- Yahoo Finance's data terms and applicable exchange or provider permissions govern access and redistribution. yfinance documents the Yahoo Finance API as intended for personal use. Obtain appropriate rights before public or commercial deployment. [yfinance documentation](https://ranaroussi.github.io/yfinance/index.html)

During Phase 3 verification, Yahoo provided 28,429 equity candles across 24 listings and 3,702 candles across all three indices. The legacy `TATAMOTORS.NS` candidate returned no prices. The `TMPV.NS` candidate imported separately. Counts depend on provider coverage and the date of your run. [Yahoo Finance TMPV listing](https://finance.yahoo.com/quote/TMPV.NS/)
