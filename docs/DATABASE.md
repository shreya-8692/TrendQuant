# PostgreSQL setup and schema

On Ubuntu, install `postgresql`, start its service, and create a login role and an owned database. Choose the password interactively.

```bash
sudo apt install -y postgresql
sudo systemctl start postgresql
sudo -u postgres createuser --login --pwprompt trendquant
sudo -u postgres createdb --owner=trendquant trendquant
psql -h 127.0.0.1 -U trendquant -d trendquant -W -c 'SELECT 1;'
```

Set `DATABASE_URL` in backend and collector environment files. Each uses the same PostgreSQL schema. A cloud deployment can use the provider's TLS-enabled URL with certificate verification and restricted database roles. Secrets belong in server configuration and must stay out of `VITE_*` variables.

## Migrations and seeds

```bash
npm run db:migrate
npm run db:seed
cd ml-engine
set -a
source .env
set +a
.venv/bin/python -m app.market.sync seed
```

The migration runner uses a PostgreSQL advisory lock and applies each SQL file in a transaction. `schema_migrations` stores the filename, checksum and application timestamp. Re-running skips applied files and aborts if their checksums change. Use a new numbered migration for changes. Neither seed nor migration commands reset or delete existing application data.

| Migration | Tables | Purpose |
| --- | --- | --- |
| `001_market.sql` | `stocks`, `stock_prices`, `stock_quotes` | Exchange and ticker identify a listing. The provider symbol identifies the data feed. Price rows have a foreign key, checked decimal OHLC and integral volume, and a unique indexed key on stock, interval and timestamp. A quote stores the last and previous close, separate session timestamps, changes, source, and fetch timestamp. |
| `001_market.sql` | `market_indices`, `market_index_prices`, `market_sync_logs` | Index metadata and latest close, unique daily index observations, and auditable collector runs. |
| `002_watchlists.sql` | `paper_accounts`, `watchlists`, `watchlist_items` | Account-scoped named watchlists with uniqueness per account and per watchlist/stock pair. |
| `003_paper_brokerage.sql` | `wallets`, `wallet_transactions`, `orders`, `trades`, `holdings` | Decimal INR balances, unique holdings and one fill per full-fill order. |
| `003_paper_brokerage.sql` | `paper_requests`, `replay_sessions`, `trading_events`, `portfolio_snapshots` | Idempotent responses, isolated replay accounts, durable audit events and session valuation history. |
| `004_portfolio_analytics.sql` | `portfolio_snapshots`, `trading_journals`, `chart_preferences`, `behavioral_features` | Split cash, provenance and session/event snapshots. Composite ownership of journal links and event references. Account/instrument JSON preferences include indicator parameters. The behavioral table is reserved. |
| `004_portfolio_analytics.sql` | `trade_outcomes`, `benchmark_prices` and price revisions | Read-only views project authoritative fills and index prices. Market rows track when the existing revision became available. |
| `005_market_intelligence.sql` | `ml_imported_candles`, `ml_training_runs`, `ml_models`, `ml_model_metrics`, `pattern_annotations` | Authorized research candles, dataset and feature versions, registered weight checksums, calibration, evaluation and label review provenance. |
| `005_market_intelligence.sql` | `detected_patterns`, `market_predictions`, `trading_signals`, `signal_outcomes` | Immutable analyses and account-scoped signals with candle, model, probability, generation and input cutoff. Outcomes retain later entry and exit observations. |
| `006_signal_timing.sql` | Signal and outcome insert guards | The signal follows its prediction. The outcome enters strictly after signal generation and records after the observed exit. |

Daily OHLC timestamps represent exchange session dates encoded as midnight UTC. Quotes use the same observation date. Collector fetch and audit times are actual timestamps stored in `timestamptz`. The market API formats observation decimals as JSON numbers. The paper API returns authoritative decimal values as strings.

`database/seeds/instruments.csv` is the starter master. Configure a reviewed CSV with the same columns using the collector's `seed --master PATH` option. The separate `npm run db:seed` command creates the loopback development account and its Default watchlist. The API requires `DEV_WATCHLISTS=true`, a loopback bind and origin, and an approved local request. Production mode disables the development routes.

| Variable | Service | Default or purpose |
| --- | --- | --- |
| `DATABASE_URL` | Express and collector | Required for database operations |
| `DB_POOL_MAX` | Express | 10 connections per process |
| `API_RATE_LIMIT` | Express | 240 requests per minute per IP |
| `HOST`, `PORT` | Express | `127.0.0.1`, `4300` |
| `FRONTEND_ORIGIN` | Express | `http://localhost:5173` |
| `ML_SERVICE_URL` | Express | `http://127.0.0.1:8000` |
| `DEV_WATCHLISTS` | Express | `false` |
| `DEV_PAPER_TRADING` | Express | `false`. Opt-in, loopback development only. |
| `DEV_INTELLIGENCE` | Express | `false`. Opt-in, loopback research charts and inference. |
| `INTELLIGENCE_TOKEN` | Express and FastAPI | The same private secret in both service environments. |
| `TRENDQUANT_ARTIFACTS` | FastAPI and ML CLI | Optional artifact root. Defaults to `ml-engine/artifacts`. |
| `PAPER_INITIAL_BALANCE` | Express | `100000` INR. Applied once per new wallet, including each replay wallet. |
| `MARKET_TRADING_DAYS`, `MARKET_HOLIDAYS` | Express | Reviewed, comma-separated IST dates for current-market execution. |
| `TEST_DATABASE_URL` | Test suites | Optional isolated test database |


The paper migration adds tables and constraints alongside the market and watchlist schema. The virtual wallet uses the seeded development account when available, or initializes that fixed account on first use. Each replay creates its own account, wallet, holdings and audit trail. A partial unique index permits one active replay in the development workspace. Stopped sessions retain their records.

Paper money uses the `paper_amount` domain over `NUMERIC(32,8)`. Wallet and quantity constraints enforce nonnegative balances and reservations. Foreign keys and unique constraints connect fills to their originating account, stock and order. A trigger enforces valid order status transitions. [Virtual wallet ledger](WALLET_LEDGER.md) · [Trading engine](TRADING_ENGINE.md)

## Missing PostgreSQL socket

When `DATABASE_URL` points to a Unix socket directory, `connect ENOENT` means the expected socket file is absent. Check that the configured cluster is running and that its socket directory and port match the URL. If you manage a private cluster with `pg_ctl`, use the matching PostgreSQL version and start the existing data directory with its original socket settings. Verify that `dependencies.postgresql` is `ok` at `/api/health/status`.


The existing session snapshots keep their dates and amounts. Legacy rows have no split-cash values. A session snapshot is unique by account and market date. Event snapshots are unique by account-owned audit event and may carry an unavailable equity mark. The `captured_at` value is the wall-clock snapshot time. Session return and drawdown are derived on read. Index observations, completed sell outcomes and indicator preferences reuse existing source tables and chart JSON.

The price revision timestamp starts at migration time for rows that predate it. Triggers refresh the timestamp when OHLCV, price adjustment or provider changes. Repeated ingestion of identical data preserves the timestamp. Older revisions are not archived. Historical replay runs on its simulated session clock.
