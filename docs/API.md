# TrendQuant REST API

All paths below use the `/api` prefix. Collection responses use `{ items: [...] }`. Errors use `{ error: { code, message } }`. The API returns 400 for invalid input, 404 for unavailable resources, 409 for name conflicts, 429 for rate limits and 503 when the database is unavailable.

## Market

| Method | Route | Response |
| --- | --- | --- |
| GET | `/market/overview` | Indices, latest stored observation, session and provider status, movers, most-active stocks, and an index chart when available. |
| GET | `/market/indices` | Supported index rows. An index may have no validated price. |
| GET | `/market/indices/:symbol/history` | Historical OHLCV. Accepts index identifiers such as `NIFTY50` and encoded provider symbols such as `%5ENSEI`. |
| GET | `/market/gainers` | Positive changes in the latest comparable NSE daily session. |
| GET | `/market/losers` | Negative changes in the same snapshot. |
| GET | `/market/most-active` | Largest positive reported share volumes in the same snapshot. |
| GET | `/market/status` | IST session state, provider status and latest stored observation. |

Ranking endpoints accept `limit` from 1 to 100. Movers use the same provider, session and previous session date. The coverage is the validated starter catalog.

## Stocks

| Method | Route | Response |
| --- | --- | --- |
| GET | `/stocks` | Active stocks with `items`, `page`, `limit`, `total`, and exchange/sector choices under `filters`. |
| GET | `/stocks/search?q=RELIANCE` | Same response, filtered by literal case-insensitive symbol or company name. |
| GET | `/stocks/:symbol` | Listing metadata plus the latest stored daily quote and OHLCV. |
| GET | `/stocks/:symbol/quote` | The same observation payload, including `previousClose`, `observedAt` and `fetchedAt`. |
| GET | `/stocks/:symbol/history` | Historical OHLCV with coverage, per-candle provenance, availability and ascending Unix seconds. |
| GET | `/stocks/:symbol/company` | Company name, ticker, provider symbol, exchange, sector, industry and currency. |

Listings accept `exchange`, `sector`, `search`, `sort` (symbol, name, price, changePercent or volume), `order` (asc/desc), `limit` (1–100) and `page` (1–10,000). Use `q` on the search endpoint. Provider-qualified symbols such as `RELIANCE.NS` and `RELIANCE.BO` identify exact listings. An unsuffixed ticker prefers the validated NSE listing when available.

Stock and index history accept `interval` (`1d`, `2d`, `3d`, `1w`, `2w`, `1mo`, `3mo`, `6mo`, `1y`), `range` (`1d`, `5d`, `1w`, `1m`, `3m`, `6m`, `ytd`, `1y`, `3y`, `5y`, `all`), `from`, `to`, and `limit` (1–3,000, default 3,000). Inclusive bounds refer to the latest constituent session of a bar. Send either `range` or `from`, with optional `to`. A range ends at `to` or the current UTC date. `coverage.nextTo` pages older observations with the same start date. Stock charts can additionally serve validated intraday coverage through opt-in local research. An unsupported interval returns 400. A supported interval with no completed candles in the selected range returns an empty list.

| Method | Route | Response |
| --- | --- | --- |
| GET | `/market/timeframe-capabilities?symbol=RELIANCE.NS` | Registry, latest completed daily date, actual per-interval coverage and supported range combinations. Use `kind=index` with an index symbol. Without a symbol the response lists registered intervals with instrument-dependent availability. |
| GET | `/indicators/catalog` | Indicators, market structure rules, default/configurable parameters and drawing tool category. |
| GET | `/stocks/:symbol/history?indicators=…` | URL-encoded JSON array such as `[{"id":"sma","parameters":{"period":20}}]`. Up to eight distinct indicators. Each line or marker carries a feature timestamp and an availability timestamp. Ichimoku supplies a separate `visualSeries` with displaced chart coordinates and retained source timestamps. The index history also accepts this configuration. |

```bash
curl -fsS 'http://127.0.0.1:4300/api/stocks?exchange=NSE&sort=volume&order=desc&page=1&limit=12'
curl -fsS 'http://127.0.0.1:4300/api/market/indices/NIFTY50/history?range=3m'
```

## Local development watchlists

| Method | Route | Body and result |
| --- | --- | --- |
| GET | `/watchlists` | Lists only development account watchlists. |
| POST | `/watchlists` | `{ "name": "Research" }` creates a watchlist. |
| GET | `/watchlists/:id/items` | Returns saved stock observations. |
| POST | `/watchlists/:id/items` | `{ "stockId": "1" }` adds a validated stock. Repeating the same addition is safe. |
| DELETE | `/watchlists/:id/items/:stockId` | Removes a stock from the owned watchlist and returns 204. |

The UI uses the seeded Default list. IDs are database identifiers. Get a stock ID from a stock listing response before adding it. These routes are disabled by default and unavailable in production.

## Health

`GET /api/health` continues to return Express liveness with dependency states. `GET /api/health/status` reports readiness in the response body and always returns HTTP 200. `GET /api/health/dependencies` returns HTTP 503 if a dependency is degraded. FastAPI continues to expose `GET /health`. Market collector health and synchronization status are available through the private command-line interface described in [Market data](MARKET_DATA.md).


## Local paper brokerage

Enable with `DEV_PAPER_TRADING=true` on a directly accessed loopback server with a loopback frontend origin. Production disables these routes. Requests with a foreign Origin, non-local Host or forwarding headers are denied. The server selects the fixed development account. Send `X-Replay-Session: <sessionId>` on account requests to select the currently active replay session. An invalid or inactive session returns 404. IDs and authoritative money values are decimal strings. Send a unique `Idempotency-Key` header and JSON content on each mutation. Retry an uncertain request with the same key, route, session and body. A duplicate key with different inputs returns 409. Fund and price inputs accept positive decimal strings with up to 12 whole digits and eight fractional digits.

| Method | Route | Request and response |
| --- | --- | --- |
| GET | `/wallet` | Available and reserved INR funds and execution mode. |
| POST | `/wallet/deposit`, `/wallet/withdraw` | `{ "amount": "250.00" }`. Returns the simulated ledger entry. |
| GET | `/wallet/transactions` | Ledger entries with both balances before and after each change. |
| POST | `/orders` | `{ "stockId": "1", "side": "BUY", "type": "LIMIT", "quantity": 5, "limitPrice": "100.50" }`. Returns the recorded order, including any business rejection. |
| GET | `/orders`, `/orders/:id` | Order history and details. |
| PATCH | `/orders/:id` | Change `quantity`, `limitPrice`, `triggerPrice` or `expiresAt` on an eligible pending order. Send `null` to clear expiration. |
| POST | `/orders/:id/cancel` | Empty JSON object. Releases any reservation. |
| GET | `/trades`, `/trades/:id` | Executed trades with fees, realized P&L and price provenance. |
| GET | `/portfolio/summary`, `/portfolio/holdings`, `/positions` | Account equity, cash, P&L and exposure, or the scoped holdings list. |
| GET | `/portfolio/performance` | Session snapshots, cash-flow-adjusted performance index and drawdown. |
| GET | `/notifications` | Account activity persisted in trading events. |
| GET | `/replay` | `{ "replay": null }` or the active replay descriptor. |
| POST | `/replay/start` | `{ "stockId": "1", "date": "2025-02-17" }` opens an isolated virtual account on that stored session. |
| POST | `/replay/advance`, `/replay/stop` | `{ "sessionId": "1" }` releases one later daily candle or closes the replay. |
| GET | `/replay/stocks/:symbol` | Replay quote and chart history with the same history options, bounded by the active replay clock. |

Order types are `MARKET`, `LIMIT`, `STOP_LOSS`, and `STOP_LIMIT`. Quantities are integers from 1 to 1,000,000. Stop orders require `SELL` and a positive `triggerPrice`. Stop-limit orders also require a positive `limitPrice` at or below the trigger. Optional `expiresAt` uses a UTC ISO-8601 timestamp and must be later than the applicable clock. Invalid input returns 400. Resource and state conflicts return 404 or 409. A syntactically valid submitted order with insufficient buying power, insufficient shares or an ineligible market observation can return 201 with status `REJECTED` and a recorded reason.

Order, trade, ledger and notification lists accept `limit` (default 100, maximum 200) and `before`. Use `nextBefore` to fetch the next page. The order list also accepts `status` and a literal `q` search across order IDs, symbols, order types, sides, quantities and states. Portfolio totals can be null when valid marks are unavailable.

Socket.IO uses the same loopback access rules. Its post-commit events `wallet:updated`, `order:created`, `order:updated`, `trade:executed`, `portfolio:updated`, `journal:updated` and `replay:updated` carry a mode invalidation. Use REST to refresh after an invalidation or reconnect.


### Portfolio analytics and chart preferences

These endpoints use the same opt-in account scope and `X-Replay-Session` requirement. Analytics and performance date filters accept inclusive `from` and `to` in `YYYY-MM-DD`, using the execution candle or snapshot session date. Paginated responses use `page`, `limit`, and `total`. Invalid or insufficient data yields null for the affected measurements. Financial responses use `Cache-Control: no-store`.

| Method | Route | Options |
| --- | --- | --- |
| GET | `/portfolio/allocation` | Asset and sector weights, valuation status, exposure and concentration. |
| GET | `/portfolio/performance` | Dates and pagination. Observed session equity, net flows, daily returns, performance index, weekly/monthly returns and drawdown. |
| GET | `/portfolio/drawdown` | Dates and pagination. Current/maximum drawdown and chart series. |
| GET | `/portfolio/benchmark` | Dates and `symbol` (defaults to `NIFTY50`). Price returns and paired risk metrics. |
| GET | `/analytics/trading-summary` | Dates. Fill counts, completed outcomes and fee-inclusive metrics. |
| GET | `/analytics/profit-loss` | Dates and pagination. Realized P&L and outcome counts per market date. |
| GET | `/analytics/trading-calendar` | `month=YYYY-MM`. Supply `date` in that month to page executed fills on that date. |
| GET | `/analytics/trade-performance` | Dates and pagination. One row per executed sell. |
| GET | `/analytics/risk-metrics` | Dates. Drawdown, recovery, Sharpe and Sortino. |
| GET | `/replay/stocks/:symbol/timeframe-capabilities` | Same capability registry, bounded by the active cursor. |
| GET / POST | `/chart-preferences/:symbol` | Scoped saved settings. POST accepts `type`, `interval`, `range`, custom `from` and `to`, `indicators`, `comparisons`, `drawings` and `horizon`. |

| Method | Journal route | Parameters |
| --- | --- | --- |
| GET | `/journal` | Inclusive creation dates (IST), literal `q`, exact case-insensitive `strategy`, `planFollowed`, `limit` and cursor `before`. |
| POST | `/journal` | Owned `orderId`, optional `tradeId` of a fill on that order, and entry fields. |
| GET | `/journal/:id` | Owned journal entry. |
| PATCH | `/journal/:id` | Partial changes. Explicit null clears optional values. The order link is fixed. |
| DELETE | `/journal/:id` | Send an empty JSON object. Returns 204. |

Optional journal fields are `reason`, `strategy`, `expectedEntry`, `expectedExit`, `stopLoss`, `target`, `actualResult`, `planFollowed`, `emotionalState` and `notes`. Monetary inputs use the brokerage decimal format. Journal receipts store the entry ID and a request digest. A matching retry can read the entry's current version when it still exists.

## Local market research

Set `DEV_INTELLIGENCE=true` on a directly accessed loopback server with a loopback frontend origin. Express proxies requests to FastAPI using the shared `INTELLIGENCE_TOKEN`. Keep that token in the service environments. Production disables the Express routes.

| Method | Route | Request and response |
| --- | --- | --- |
| POST | `/intelligence/analyze` | Send `symbol`, `exchange`, `interval`, `startDate`, `endDate` and optional paired `startTime` and `endTime`, `comparisonTimeframes`, `indicatorFeatures`, `forecastHorizon` and `minimumConfidence`. Returns recognition, any forecast, model and feature versions, cutoff, provenance, uncertainty and signal eligibility. |
| GET | `/intelligence/models` | Registry entries, stored research observations, registered intervals and forecast horizons. |
| GET | `/intelligence/model-metrics/:id` | Model and dataset metadata, training configuration and stored evaluation results. |
| GET | `/intelligence/patterns/:symbol` and `/intelligence/predictions/:symbol` | Recorded research history. |
| GET | `/intelligence/signals/:symbol` | Recorded research signals for the opted-in current-market paper account. |

Chart dates are inclusive session dates in `YYYY-MM-DD`. The optional times are inclusive chart coordinates in Unix seconds. Send up to three unique comparison intervals and up to eight supported indicator configurations. Forecast horizons are 1, 3, 5 or 10 candles. A request can return `MODEL_UNAVAILABLE` or `INSUFFICIENT_DATA` with a reason. Historical chart selections can show retrospective recognition. Forecasts require the latest completed candle after model development, and historical replay disables chart analysis.

History accepts `interval`, `limit`, cursor `before` and paired `fromTime` and `toTime` chart bounds. Prediction and signal history also accept `horizon`. Responses return `nextBefore` for the next page. Signal history includes any subsequently resolved research outcome. An authorized research request can view validated native imports in stock history and capabilities. `GET /indicators/catalog?session=intraday` exposes session VWAP for those charts.

FastAPI serves the corresponding methods under `/internal/intelligence` using the `X-TrendQuant-ML-Key` header. Its analyze operation runs recognition, directional inference and candidate evaluation together. Dataset preparation, label review, training and research replay are developer CLI commands.
