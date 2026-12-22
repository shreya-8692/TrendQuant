# TrendQuant AI roadmap

## Phase 1 — Service foundation

Set up React, Vite, Tailwind CSS, Express, PostgreSQL connectivity and FastAPI. Provide environment examples, health checks, a connectivity page and Ubuntu setup documentation.

## Phase 2 — Professional brokerage interface

Build the responsive TrendQuant workspace with dashboard, markets, stock detail, watchlist, trading terminal, portfolio, positions, orders, funds, journal, notifications, market intelligence, Guardian and connectivity settings. Wire the views to Axios service modules. Add configurable historical charts, local ticket validation and Guardian configuration previews. Market and account values depend on future APIs. Phase 2 includes no authentication, ingestion, executions, ML predictions or Guardian monitoring.

See the [proposed API contracts](API_CONTRACTS.md) for the integration points.

## Phase 3 — PostgreSQL and stock market data

Add versioned migrations, a validated Indian equity and index master, genuine daily OHLCV collection with yfinance, and market REST endpoints. Connect the dashboard, stock screener, chart and quote-assisted order ticket to stored observations. Persist the explicitly enabled loopback development watchlist.

## Phase 4 — Advanced charts and research

Add additional supported candle intervals and advanced indicator controls. Validate candle timestamps and history bounds for each interval.

## Phase 5 — Paper brokerage

Implemented local virtual INR wallets, a transaction ledger, market and limit buys and sells, stop-loss and stop-limit sells, amendments, cancellations and expirations. Daily-close simulation and isolated historical replay use the documented fill rules. Cash, orders, positions, trades and events commit atomically. Account pages show history, portfolio metrics, realized and unrealized P&L and notifications. [Trading engine](TRADING_ENGINE.md) · [Execution policy](EXECUTION_POLICY.md)

## Phase 6 — Advanced portfolio management, trading analytics and multi-timeframe analysis

Extend the portfolio with decimal-safe allocation, equity and cash-flow-adjusted returns, drawdowns and benchmark comparison. Provide realized trade analytics, a market-session calendar and a private journal for paper orders and fills. Record observed session and event snapshots in PostgreSQL. Use post-commit invalidation for account updates.

Add independent chart intervals (1m, 3m, 5m, 10m, 15m, 30m, 45m, 1h, 2h, 4h, 1d, 2d, 3d, 1w, 2w, 1mo, 3mo, 6mo, 1y) and historical ranges (1D, 5D, 1W, 1M, 3M, 6M, YTD, 1Y, 3Y, 5Y, all available and custom). The capabilities registry gates each combination on available completed bars. Expose technical indicators, configurable features and deterministic market structure. Provide point-in-time alignment and optional behavioral feature functions for later work. Financial Guardian remains disabled.

[Portfolio analytics](PORTFOLIO_ANALYTICS.md) · [Trading metrics](TRADING_METRICS.md) · [Multi-timeframe analysis](MULTI_TIMEFRAME_ANALYSIS.md) · [Indicator catalog](INDICATOR_CATALOG.md)

## Phase 7 — Deep learning price action and initial trading signals

Train local PyTorch CNN recognition and LSTM and CNN-LSTM direction models with three direction classes and 1, 3, 5 and 10-candle horizons. Prepare versioned genuine OHLCV datasets, reuse causal technical indicators and align completed cross-timeframe inputs by availability. Support CSV and Parquet imports and independent pattern review. Compare models on chronological validation and untouched test data, including unseen stocks where supported.

Add calibrated confidence gates, immutable signal history, conservative chronological replay, chart overlays and explicit paper-trade review. Enable a model only for the interval and horizons it evaluated. The separate Financial Guardian workstream requires its own user consent, onboarding and revocation before any monitoring.

[Research design](DEEP_LEARNING_ROADMAP.md) · [Measured results](MODEL_EVALUATION.md)

TrendQuant Nexus AI Stage A audits Alpha V2 and establishes an offline price and news dataset and baseline evaluation. [Stage A report and commands](NEXUS_STAGE_A.md)

## Phase 8 — Release readiness and model validation

Verify market data provenance, trading consistency, authorization, consent behavior and model reproducibility. Add end-to-end coverage, operational metrics, backup and restore procedures, and deployment documentation. Extend multi-regime validation and study historical matching, Dynamic Time Warping, and ensembles after the Phase 7 baselines. [Deep Learning Roadmap](DEEP_LEARNING_ROADMAP.md)
