# TrendQuant AI development guide

TrendQuant AI is a stock analysis and virtual trading platform. Follow the active phase in [docs/ROADMAP.md](docs/ROADMAP.md) and advance only when requested.

## Architecture

- `frontend/` uses React, JavaScript, Vite and Tailwind CSS. Use Axios for HTTP and TradingView Lightweight Charts for market visualizations.
- `backend/` uses Express and `pg`. Keep routing, domain logic and database access separate.
- `ml-engine/` uses FastAPI. Market data collection uses yfinance, Pandas, NumPy and Psycopg. Add Scikit-learn, SciPy and Joblib when implementing the relevant research features.
- `database/migrations/` contains versioned PostgreSQL schema changes. `database/seeds/` contains development seed scripts.
- `docs/` records the roadmap and architecture decisions.

## Development rules

- Inspect existing files before editing. Prefer readable, modular JavaScript, Python and SQL.
- Use PostgreSQL and open-source ML libraries. Keep TypeScript, MongoDB, paid AI APIs and proprietary ML services out of this project.
- Read database secrets from backend and collector environment variables. Keep example environment files credential-free and bind SQL values using parameters.
- Label historical, delayed and simulated data with their source and applicable timestamps. Use genuine historical prices for research.
- Use virtual funds for all trades. Derive outputs from functional service and database logic.
- Derive model output from data and validated models. Explain predictions, report uncertainty and avoid profit guarantees.
- Keep Financial Guardian disabled by default. Require explicit enablement and consent before accessing paper-trading data. Support revoking access. Bank credentials, fund transfers and real trades are outside project scope.
- Phase 3 provides stored daily market data and an opt-in, loopback-only development watchlist. Keep authentication, order execution, forecasting and Guardian monitoring out of Phase 3.


## Phase 5 paper brokerage

- Restrict the virtual account and Socket.IO to an opt-in, directly accessed loopback development server. Scope reads and writes to the fixed current-market account or the active isolated replay session. Use decimal arithmetic, auditable ledger entries, unique request keys, atomic fills and post-commit notifications.
- Use eligible provider OHLC and record the execution source and observation time. Keep the replay clock monotonic and enforce candle availability before evaluation.

## Phase 6 portfolio analytics and charts

- Derive analytics from committed account, fill, ledger and market records. Keep performance and journal endpoints inside the opt-in paper brokerage scope and separate current-market and replay accounts.
- Keep chart ranges independent from candle intervals. Recognize 1m, 3m, 5m, 10m, 15m, 30m, 45m, 1h, 2h, 4h, 1d, 2d, 3d, 1w, 2w, 1mo, 3mo, 6mo and 1y. Enable only validated coverage and aggregate complete sessions without mixing providers or adjustment regimes. Preserve availability timestamps and never synthesize intraday OHLC from daily data. See [multi-timeframe analysis](docs/MULTI_TIMEFRAME_ANALYSIS.md).
- Keep technical indicators and deterministic market structure separate from drawing tools and future pattern inference. Save preferences per instrument and local paper account. Keep optional journal fields private. Phase 6 has no case-level Guardian data collection or model training.

## Phase 7 market research

- Train the local PyTorch CNN, LSTM and CNN-LSTM through the developer CLI on genuine completed observations. Use the selected instrument, interval and chart viewport for inference. Keep the feature schema, model configuration and metrics versioned. Serve only verified local weights.
- Evaluate recognition separately from directional forecasts and signal replay. Use globally purged chronological splits, training-only normalization, a separate calibration period and validation-led model selection. Report independent labels separately from weak-rule agreement. Treat 90% recognition accuracy as an experimental target.
- Store generation and input availability timestamps with immutable predictions and signals. Require matching timeframe validation, sufficient calibrated evidence, eligible fresh data and long holdings for sells or exits. Review paper orders with the existing confirmation flow.
- Keep the research HTTP integration opt-in on loopback. When serving imported observations, preserve source and adjustment regime. Keep Financial Guardian consent independent of any model output. See the [research guide](docs/DEEP_LEARNING_ROADMAP.md) and [ML dataset contract](docs/ML_DATASET.md).
