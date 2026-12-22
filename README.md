# TrendQuant AI

TrendQuant AI is a brokerage-style workspace for Indian market research and local paper trading. Phase 7 adds local PyTorch pattern recognition, directional forecasts and experimental paper-signal review to multi-timeframe charts, portfolio analytics and historical replay. The React dashboard and Express API use PostgreSQL observations. A separate Python process collects daily market data from Yahoo Finance through yfinance.

| Directory | Role |
| --- | --- |
| `frontend/` | React, Vite, Tailwind CSS, React Router, Axios and Lightweight Charts |
| `backend/` | Express API, paper execution worker, Socket.IO, migrations and integration tests |
| `ml-engine/` | FastAPI forecast and recognition service, Python training and market collection CLIs, and tests |
| `database/` | PostgreSQL market, brokerage, analytics and immutable research migrations, instrument master and development seed |
| `docs/` | Roadmap, database setup, REST API and market data notes |

## Set up on Ubuntu

Use a supported Node.js version (22.12+ or Node.js 24) and Python 3.11 or newer. Use the system package manager to install PostgreSQL and Python venv support.

```bash
sudo apt update
sudo apt install -y postgresql python3 python3-venv curl
sudo systemctl start postgresql
sudo -u postgres createuser --login --pwprompt trendquant
sudo -u postgres createdb --owner=trendquant trendquant

# From the repository root
npm ci
python3 -m venv ml-engine/.venv
ml-engine/.venv/bin/python -m pip install -r ml-engine/requirements.txt
cp -n backend/.env.example backend/.env
cp -n ml-engine/.env.example ml-engine/.env
cp -n frontend/.env.example frontend/.env
```

Set `DATABASE_URL` in both `backend/.env` and `ml-engine/.env` to your database URL, for example `postgresql://trendquant:<password>@127.0.0.1:5432/trendquant`. Percent-encode reserved characters in the password. To use the local development watchlist, set `DEV_WATCHLISTS=true` in `backend/.env` and run the development seed below. Keep the API bound to loopback. Set `DEV_PAPER_TRADING=true` in `backend/.env` to enable the local virtual account. The initial balance defaults to INR 100,000 and can be changed with `PAPER_INITIAL_BALANCE` before wallet initialization. The calendar in `MARKET_TRADING_DAYS` and `MARKET_HOLIDAYS` must come from reviewed exchange dates before current-market execution is available. Replay uses historical stored sessions.

```bash
npm run db:migrate
npm run db:seed

cd ml-engine
set -a
source .env
set +a
.venv/bin/python -m app.market.sync seed
.venv/bin/python -m app.market.sync backfill
.venv/bin/python -m app.market.sync status
```

Apply the latest migrations before starting the API after an upgrade. Existing balances, fills and daily snapshots are retained.

The master seed creates inactive stock candidates. A symbol becomes visible in Markets after its first valid daily import. A partial backfill exits with code 1 and retains successful imports. Inspect `status` for counts and per-run results.

## Start the services

Run these in separate terminals from the repository root. The first three start the API, web app, and FastAPI health service. The fourth starts the optional collector scheduler.

```bash
npm run dev:backend
```

```bash
npm run dev:frontend
```

Start FastAPI from the repository root with the ML virtual environment. It loads `ml-engine/.env` while honoring variables already set in the shell.

```bash
ml-engine/.venv/bin/python ml-engine/app/main.py
```

```bash
cd ml-engine
set -a
source .env
set +a
.venv/bin/python -m app.market.sync schedule
```

Open [TrendQuant on localhost](http://localhost:5173). Visit **Funds** to manage virtual cash, **Historical replay** to choose a stored instrument and session, **Trading terminal** to submit paper orders, **Portfolio** and **Trading analytics** to review performance, or **Journal** to write about an order or fill. If you change the frontend origin, update `FRONTEND_ORIGIN` in `backend/.env`. If you change the backend origin, update `VITE_API_URL` in `frontend/.env`. Check dependencies under **Settings → Check services** or use the health endpoint.

```bash
curl -fsS http://127.0.0.1:4300/api/health/status
curl -fsS 'http://127.0.0.1:4300/api/stocks/search?q=RELIANCE'
curl -fsS 'http://127.0.0.1:4300/api/stocks/RELIANCE.NS/history?range=1m'
```

## Checks

```bash
npm run test -w backend
npm run test -w frontend
(cd ml-engine && .venv/bin/python -m unittest discover -s tests -v)
npm run build
```

Set `TEST_DATABASE_URL` to an isolated development or test database with schema creation privileges before running the suites to include PostgreSQL integration. The tests create and remove their own schemas. Synthetic fixtures are confined to tests.

Current-market paper orders use eligible daily closes. Historical replay advances one stored daily session at a time and has its own virtual account. Keep the paper API on a directly accessed loopback listener with the configured local frontend origin. Production mode disables it. Financial Guardian stays disabled.

Daily candles and complete daily-derived intervals appear when the selected stock has usable provider records. The stock chart shows available coverage and supports saving preferences per local paper account. Intraday access and session VWAP require a validated intraday feed. See [portfolio analytics](docs/PORTFOLIO_ANALYTICS.md), [trading metrics](docs/TRADING_METRICS.md), [indicator catalog](docs/INDICATOR_CATALOG.md), [multi-timeframe analysis](docs/MULTI_TIMEFRAME_ANALYSIS.md) and [behavioral features](docs/BEHAVIORAL_FEATURES.md).

## Use local market research

**TrendQuant Alpha V2** is available on stock details and the trading terminal. In **Indicators**, enable **TrendQuant Alpha V2** to analyze each newly completed candle, or use **Analyze Pattern with AI** on the current viewport. The forecast area shows directional probabilities for the selected horizon when a validated checkpoint can score the candle. Historical drawings and pattern markers have separate visibility controls. See the [Alpha V2 measurements and exact training commands](docs/MODEL_EVALUATION.md#trendquant-alpha-v2).

The research feature uses registered local models trained on stored historical observations. Apply migrations with `npm run db:migrate` and [collect market history](docs/MARKET_DATA.md) before preparing a dataset. Install the research dependencies with `ml-engine/.venv/bin/python -m pip install -r ml-engine/requirements-ml.txt`.

Set `DEV_INTELLIGENCE=true` in `backend/.env` and set the same `INTELLIGENCE_TOKEN` secret in `backend/.env` and `ml-engine/.env`. Use loopback for both services and restart them after changing their environment files. Load the ML environment manually for the research CLI.

```bash
cd ml-engine
.venv/bin/python -m app.main
```

Start `npm run dev:backend` and `npm run dev:frontend` in separate terminals from the repository root. On a stock chart, select an interval and range or zoom the viewport. **Analyze Pattern with AI** runs the chart scan and opens the indicator, pattern, timeframe, forecast and diagnostics views. **Chart visibility** controls overlays and pattern categories. **Market intelligence** lists registered models, coverage and held-out results. Forecasts use candle-count horizons. Calibrated forecasts from retrospective evaluations are research outputs with paper-signal eligibility disabled.

Use **Refresh Market Data** on the stock chart to fetch recent completed daily and five-minute candles for that symbol. Select **5m** when the provider returns usable intraday observations. The latest five-minute close shows its observation and storage timestamps. Directional forecasts require a model validated on the selected interval. The collector waits until 17:00 IST for same-day Yahoo daily bars. Start the optional collector scheduler as described above or set `DEV_MARKET_SYNC=true` in `ml-engine/.env` and restart FastAPI. To refresh the daily data manually, run this from the repository root.

```bash
cd ml-engine
set -a
source .env
set +a
.venv/bin/python -m app.market.sync incremental --period 5d --symbol RELIANCE.NS
.venv/bin/python -m app.market.sync status
```

For a historical walkthrough, open **Historical replay**, choose RELIANCE.NS and start at 4 December 2026 if the session is stored. Open the stock chart, select daily candles, and run **Analyze Pattern with AI**. Check **Signal Diagnostics** for the replay assessment and **Trading Signals** for chronological evaluation coverage. Advance one session and rerun analysis at the new clock.

Run the training CLI in another terminal with the ML environment loaded as above. The default device detects supported acceleration and falls back to the CPU. Use `--device cpu` for a reproducible CPU run.

```bash
.venv/bin/python -m app.intelligence.cli coverage --derived
.venv/bin/python -m app.intelligence.cli prepare --interval 1d --sequence 32 \
  --holdout-symbol INFY.NS --holdout-symbol SBIN.NS --holdout-symbol ITC.NS
read -r -p 'Dataset path printed by prepare: ' research_dataset
.venv/bin/python -m app.intelligence.cli train "$research_dataset" --model cnn --width 64 --epochs 8 --device cpu
.venv/bin/python -m app.intelligence.cli train "$research_dataset" --model lstm --width 32 --epochs 8 --device cpu
.venv/bin/python -m app.intelligence.cli train "$research_dataset" --model cnn-lstm --width 32 --epochs 8 --device cpu
```

Use `--interval 2d` to prepare the two-session experiment separately. Run `evaluate MODEL_ID` and `replay MODEL_ID` with the same CLI to read saved evaluation and simulated replay results. See [experiment results](docs/MODEL_EVALUATION.md), [import and independent review](docs/ML_DATASET.md) and [signal gates](docs/SIGNAL_GENERATION.md).

See [Database setup](docs/DATABASE.md), [REST API](docs/API.md), [Market data](docs/MARKET_DATA.md), [Trading engine](docs/TRADING_ENGINE.md), [Execution policy](docs/EXECUTION_POLICY.md) and the [roadmap](docs/ROADMAP.md).
