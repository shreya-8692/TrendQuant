# Phase 7 model evaluation

## TrendQuant Alpha V2

### Daily inference after the Muhurat session

On 9 December 2026, Yahoo returned 6, 9 and 11 November and omitted the 8 November Muhurat session in both daily and five-minute requests for SBI Life, Reliance and the Nifty 50. The raw daily timestamps and normalized session dates agreed. The collector had successful runs and PostgreSQL had daily Yahoo rows for all 51 active NSE listings on the surrounding dates and zero on 8 November. The daily normalizer accepts Sunday observations. The separate regular-session intraday normalizer has a weekday filter. The reviewed NSE calendar includes the Sunday session ending at 15:35 IST. [NSE session circular](https://nsearchives.nseindia.com/content/circulars/CMTR76941.pdf)

The local research database now contains 51 eligible NSE cash-equity candles from the official unadjusted daily report. SBI Life has an open of ₹1,775.00, a high of ₹1,777.10, a low and close of ₹1,764.20 and volume of 76,142. The chart preserves the exchange's source and the actual import time on 9 December. The archive SHA-256 is `d49e1ed2aca12d887cc4164902bebb968a891b58edabb5f5a5c84e3b0fedcf73`. [Official daily archive](https://archives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261108_F_0000.csv.zip)

SBI Life had 20 consecutive daily Yahoo bars after the gap. The chart can display both providers, and the original checkpoints require a contiguous series from one provider and adjustment regime. The separately trained `alpha-v2.2-nse-daily` checkpoints accept at most one missing NSE session in a 32-observation Yahoo daily window. They use 82 features including elapsed and missing sessions, and fetch indicator warm-up before the chart viewport. The outcome and simulated execution windows require consecutive observed sessions. The policy uses actual gaps and a fixed stress schedule that withholds a genuine input observation and retains its exchange date.

The fit period ended on 24 June 2024. Development, including the separate probability-calibration period, ended on 9 January 2026. The final test accepts inputs from 12 January 2026 onward. Normalization used training data. SBI Life was reserved for the test, including its observations in the natural-gap replay. The 20-candle dataset `1ad9daf7d4c6e35299a4` included 35,081 training, 8,684 validation and 9,187 calibration windows. Its final test used 7,701 observed windows and 2,424 separately scored withheld-input stress windows. Both checkpoints completed two purged walk-forward folds before final test scoring.

| Forward NSE sessions | LSTM test accuracy | LSTM test macro F1 | CNN-LSTM test accuracy | CNN-LSTM test macro F1 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 37.66% | 0.374 | 38.55% | 0.316 |
| 3 | 37.55% | 0.303 | 38.31% | 0.302 |
| 5 | 37.64% | 0.326 | 39.02% | 0.317 |
| 10 | 39.29% | 0.316 | 39.40% | 0.318 |
| 20 | 40.37% | 0.363 | 38.49% | 0.335 |

At five candles, the withheld-input test macro F1 was 0.352 for the LSTM and 0.338 for the CNN-LSTM. A supplemental replay used the actual 8 November gap with the already-fitted models and later genuine observations. It returned 765 five-candle outcomes across 15 decision dates and 51 listings. LSTM accuracy was 38.04% with 0.278 macro F1, and CNN-LSTM accuracy was 35.69% with 0.224 macro F1. Both got 4 of 15 decisions correct for unseen SBI Life. The dataset cutoff left zero mature 20-candle natural-gap targets. For five-candle validation, XGBoost scored 0.340 macro F1 versus 0.321 for the LSTM and 0.298 for the CNN-LSTM. [Natural-gap replay](../ml-engine/artifacts/reports/alpha-v2-inference/natural-gap-replay.json) · [LSTM metrics](../ml-engine/artifacts/models/lstm-1d-0dfa968804044a9cb36e/metrics.json) · [CNN-LSTM metrics](../ml-engine/artifacts/models/cnn-lstm-1d-5579ce91ad1546429699/metrics.json)

Both daily checkpoints are registered as `evaluated`. Their batch input shape is `[1, 32, 82]` and their direction heads use a separately fitted temperature per horizon. The older CNN checkpoint classifies patterns with 39 features and weak-rule evaluation. All five horizons had zero cost-qualified backtest entries in both new models. Paper trading eligibility also requires point-in-time evidence. The new weights were registered on 9 December, and a replay using the 8 December clock showed a ready 32-candle feature window with zero eligible point-in-time forecasts or markers.

The desktop browser ran **Analyze Pattern with AI** on the real SBI Life chart. The latest daily candle closed at ₹1,821.00 at 15:40 IST on 8 December. The chart scanned 61 completed candles and the independent two-candle API viewport returned the same ready 32-candle input. Yahoo's 9 December daily candle was still awaiting the provider. The leading five-candle probability was bullish at 33.56%, with 33.06% bearish and 33.38% sideways. The lead was 0.18 percentage points versus a 12-point signal minimum. Volume, technical trend, comparison timeframes, pattern confirmation and historical similarity also failed this setup. The eligible calibration threshold was absent at approximately 0.30% estimated round-trip cost. The browser verification disabled the paper account. Zero BUY, SELL, EXIT or HOLD signals were recorded. The chart displayed the official archive candle, three probability bars and zero trade labels for this decision. A forecast line requires a separately validated price-path model. [Browser chart](../ml-engine/artifacts/reports/alpha-v2-inference/forecast.png) · [Signal diagnostics](../ml-engine/artifacts/reports/alpha-v2-inference/signal-diagnostics.png) · [Captured API response](../ml-engine/artifacts/reports/alpha-v2-inference/analysis-response.json)

The five-candle `POST /api/intelligence/analyze` response includes the observation time and a separate guarded data cutoff. The cutoff includes the availability of the calendar reference imported from NSE.

```json
{
  "symbol": "SBILIFE.NS",
  "interval": "1d",
  "candleTime": "2026-12-08T10:10:00+00:00",
  "modelInput": {"status": "ready", "validCandles": 32, "requiredCandles": 32, "missingSessions": ["2026-11-08"]},
  "forecast": {
    "modelId": "lstm-1d-0dfa968804044a9cb36e",
    "featureVersion": "alpha-v2.2-nse-daily",
    "horizon": 5,
    "direction": "bullish",
    "calibrated": true,
    "probabilities": {"bullish": 0.335629, "bearish": 0.330560, "sideways": 0.333810},
    "dataCutoff": "2026-12-09T10:18:29.050682+00:00"
  },
  "signal": {"type": "NO_SIGNAL"}
}
```

From `ml-engine/`, use the following commands to refresh and prepare the daily research data. The importer accepts a repeated archive without creating duplicate candles.

```bash
set -a
source .env
set +a
export OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2

.venv/bin/python -m app.market.sync incremental --period 5d --symbol SBILIFE.NS
curl -fL 'https://archives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261108_F_0000.csv.zip' \
  -o /tmp/trendquant-nse-20261108.zip
.venv/bin/python -m app.intelligence.cli import-nse-bhavcopy /tmp/trendquant-nse-20261108.zip --session 2026-11-08
dataset=$(.venv/bin/python -m app.intelligence.cli prepare --interval 1d --sequence 32 \
  --gap-aware --max-horizon 20 --holdout-symbol SBILIFE.NS | .venv/bin/python -c 'import json, sys; print(json.load(sys.stdin)["path"])')
for model in cnn-lstm lstm; do
  .venv/bin/python -m app.intelligence.cli train "$dataset" --model "$model" \
    --epochs 8 --batch-size 256 --device cpu --threads 2
done
.venv/bin/python -m app.intelligence.cli replay lstm-1d-0dfa968804044a9cb36e
```

Start FastAPI with `.venv/bin/python -m app.main` in `ml-engine/`. Start `npm run dev:backend` and `npm run dev:frontend` from the repository root in separate terminals. The research opt-in and matching local service token are described in [Research setup](../README.md#use-local-market-research).

### Initial Alpha V2 evaluation

The earlier chart created a marker whenever the historical scanner found a rule or CNN detection. The LSTM and CNN-LSTM already used forward returns and technical inputs, with registered horizons of 1, 3, 5 and 10 candles.

Alpha V2 keeps pattern recognition, prediction and paper signal selection separate. Express scopes each request to the local chart and paper account. The shared candle and indicator pipeline preserves the source, adjustment and availability of observations. Verified local PyTorch heads forecast direction, return, downside, volatility, continuation, reversal, breakout and triple-barrier outcomes. The direction head uses a separate calibration partition. Auxiliary outputs are displayed when they beat training-only baselines on validation. Confirmed signals and their lifecycle events are append-only. The paper engine requires an explicit user confirmation before placing an order.

| Interval | Genuine candles | Listings with windows | Training | Validation | Calibration | Test | Purged | Forecast horizons |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1d | 62,571 | 51 | 21,417 | 5,328 | 5,331 | 6,319 | 9,839 | 1, 3, 5, 10, 20 |
| 5m | 115,802 | 52 | 8,177 | 2,708 | 2,936 | 4,161 | 1,699 | 1, 3, 5, 10 |

The daily test includes 372 unseen-instrument windows. The five-minute test includes 164. The 20-candle five-minute experiment lacked enough purged windows. Other intervals retain coverage-gated charts. New models can use completed observations from authorized CSV or Parquet imports.

| Checkpoint | Held-out 5-candle accuracy | Macro F1 | Balanced accuracy |
| --- | ---: | ---: | ---: |
| Daily CNN-LSTM, standard | 34.80% | 0.339 | 35.99% |
| Daily CNN-LSTM, extended | 37.19% | 0.342 | 35.70% |
| Daily GRU | 37.87% | 0.346 | 36.27% |
| Daily LSTM | 36.70% | 0.345 | 35.37% |
| Five-minute CNN-LSTM | 29.87% | 0.290 | 32.50% |
| Five-minute GRU | 35.93% | 0.298 | 34.50% |

The two walk-forward folds per checkpoint precede its untouched test period. The daily CNN achieved 20.45% exact agreement with the weak-rule label set and 0.388 macro F1. At five minutes, the CNN achieved 10.89% exact agreement and 0.365 macro F1. The datasets contain zero independently reviewed labels. Random Forest and XGBoost were trained as separate baselines. The ensembles yielded zero horizons that improved both validation macro F1 and log loss against the strongest individual comparisons. The Alpha V2 runs yielded zero qualifying held-out paper signals. The dashboard shows calibration, costs and unsuccessful scenarios alongside the other measurements.

Entry labels start at the first eligible later open. A gap through a barrier resolves at that observed open. When both barriers are touched inside a candle and its open establishes neither first touch, the training label is ambiguous. The outcome observer uses a conservative stop-first assumption for that case and records the ambiguity.

### Artifacts and reproduction

The dataset files are `ml-engine/artifacts/datasets/1923b22e57be694b52a0.npz` and `ml-engine/artifacts/datasets/b27b3d29d39bb2a63b64.npz`. Verified weights and individual metrics are in `ml-engine/artifacts/models/<model-id>/`. Tree models, their feature order and normalization parameters are in `ml-engine/artifacts/baselines/`. Blend evaluations are in `ml-engine/artifacts/ensembles/`.

Browser verification on the normal app used Reliance's five-minute candle that completed at 15:25 IST on 9 December 2026. Automatic mode produced bullish 32.62%, bearish 34.52% and sideways 32.86% for the next five candles. The recorded decision was `NO_SIGNAL`. The [forecast](../ml-engine/artifacts/reports/alpha-v2/forecast.png), [diagnostics](../ml-engine/artifacts/reports/alpha-v2/signal-diagnostics.png) and [performance dashboard](../ml-engine/artifacts/reports/alpha-v2/model-performance.png) captures use genuine stored observations. Startup commands are in [Start the services](../README.md#start-the-services).

From `ml-engine/`, load your local environment and use the printed dataset path for each freshly prepared snapshot.

```bash
set -a
source .env
set +a
export OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2

.venv/bin/python -m app.intelligence.cli prepare --interval 1d --sequence 32 \
  --holdout-symbol INFY.NS --holdout-symbol SBIN.NS --holdout-symbol ITC.NS
.venv/bin/python -m app.intelligence.cli prepare --interval 5m --sequence 32 --max-horizon 10 \
  --minimum-move .0007 --holdout-symbol INFY.NS --holdout-symbol SBIN.NS

daily=artifacts/datasets/1923b22e57be694b52a0.npz
intraday=artifacts/datasets/b27b3d29d39bb2a63b64.npz
for model in cnn-lstm gru lstm cnn; do
  .venv/bin/python -m app.intelligence.cli train "$daily" --model "$model" \
    --epochs 6 --width 32 --batch-size 256 --device cpu --threads 2
done
.venv/bin/python -m app.intelligence.cli train "$daily" --model cnn-lstm --features extended \
  --epochs 6 --width 24 --dropout .3 --batch-size 256 --device cpu --threads 2
for model in cnn-lstm gru cnn; do
  .venv/bin/python -m app.intelligence.cli train "$intraday" --model "$model" \
    --epochs 6 --width 32 --batch-size 256 --device cpu --threads 2
done
.venv/bin/python -m app.intelligence.cli ensemble "$daily"
.venv/bin/python -m app.intelligence.cli ensemble "$intraday"
```

## Earlier Phase 7 experiments

Experiments ran on 5 December 2026 IST using genuine Yahoo Finance OHLCV collected through yfinance. Per-class recognition measures agreement with weak labels. Both datasets have zero independently reviewed held-out examples. Forecasts and simulated replay evaluate separate outcomes.

## Data and chronological splits

| Interval | Dataset | Stored or aggregated candles | Stocks with prepared windows | Prepared | Excluded | Train | Validation | Calibration | Test | Unseen-stock test |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1d | `75cbe725a722f08101b6` | 28,383 | 23 | 24,978 | 5,064 | 10,640 | 2,840 | 3,145 | 3,289 | 429 |
| 2d | `5da358cb9389967c7e33` | 11,845 | 23 | 8,467 | 3,316 | 3,460 | 420 | 627 | 644 | 84 |

Both experiments cover 10 sectors. INFY.NS, ITC.NS and SBIN.NS were reserved as unseen instruments. All their earlier windows were excluded. They contribute to the final test figures and the separate unseen-stock scores. The 24th daily listing had too few complete bars to contribute a window.

| Interval | First and last available sessions | Validation begins | Calibration begins | Test begins |
| --- | --- | --- | --- | --- |
| 1d | 2021-12-02 – 2026-12-02 | 2024-05-21 | 2025-02-11 | 2026-03-04 |
| 2d | 2021-12-07 – 2026-12-01 | 2024-05-03 | 2024-12-05 | 2026-04-07 |

## Timeframe coverage

| Interval | Instruments with complete bars | Bars | Longest contiguous run | Trained models |
| --- | ---: | ---: | ---: | --- |
| 1d | 24 | 28,383 | 1235 | CNN, LSTM and CNN-LSTM |
| 2d | 23 | 11,845 | 516 | CNN, LSTM and CNN-LSTM |
| 3d | 23 | 6,003 | 262 | Insufficient purged history |
| 1w | 23 | 5,957 | 260 | Insufficient purged history |
| 2w | 23 | 2,944 | 129 | Insufficient purged history |
| 1mo | 23 | 1,334 | 59 | Insufficient purged history |
| 3mo | 23 | 414 | 19 | Insufficient purged history |
| 6mo | 23 | 184 | 9 | Insufficient purged history |
| 1y | 23 | 70 | 4 | Insufficient purged history |
| 1m–4h | 0 | 0 | 0 | No genuine intraday bars available |

The 3d and 1w splits had too few surviving windows after purging. 2w lacked enough dated candidate windows. 1mo and longer intervals had too little warm history for the configured sequence and target. An as-known daily dataset produced zero eligible contiguous windows because the current stored revisions were released too late for historical decisions.

<details>
<summary>Genuine candle counts per instrument</summary>

| Instrument | 1d | 2d | 3d | 1w | 2w | 1mo | 3mo | 6mo | 1y |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| AXISBANK.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| BAJFINANCE.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| BHARTIARTL.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| HCLTECH.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| HDFCBANK.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| ICICIBANK.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| INFY.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| ITC.NS | 1,235 | 516 | 262 | 260 | 129 | 59 | 19 | 9 | 4 |
| KOTAKBANK.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| LT.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| M&M.NS | 1,233 | 514 | 260 | 258 | 127 | 57 | 17 | 7 | 3 |
| MARUTI.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| NTPC.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| POWERGRID.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| RELIANCE.BO | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| RELIANCE.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| SBIN.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| SUNPHARMA.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| TATASTEEL.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| TCS.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| TITAN.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| TMPV.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| ULTRACEMCO.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |
| WIPRO.NS | 1,234 | 515 | 261 | 259 | 128 | 58 | 18 | 8 | 3 |

</details>

## Artifacts and training

The reported runs used CPU with two threads, seed 7, batch size 128, learning rate 0.001, dropout 0.2 and AdamW. Training allowed eight epochs and stopped after three validation epochs without improvement. Window length was 32 candles. The CNN used 39 features and a base width of 64. Both forecasting models used the same 68 standard features and a width of 32.

| Interval | Model | Artifact directory under ml-engine/artifacts/models | Epochs run | Checkpoint epoch | Training loss at checkpoint | Validation loss | Walk-forward folds |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1d | CNN | `cnn-1d-1186d9e9febd40c38d92` | 8 | 8 | 0.216 | 0.117 | 2 |
| 1d | LSTM | `lstm-1d-8887f4a829f447948cbb` | 5 | 2 | 1.085 | 1.090 | 2 |
| 1d | CNN-LSTM | `cnn-lstm-1d-5811faa551bb4bfcb718` | 4 | 1 | 1.095 | 1.092 | 2 |
| 2d | CNN | `cnn-2d-7788c53f16a04b2b945e` | 8 | 8 | 0.361 | 0.205 | 0 |
| 2d | LSTM | `lstm-2d-0f90cf81d4e94102945c` | 4 | 1 | 1.102 | 1.097 | 0 |
| 2d | CNN-LSTM | `cnn-lstm-2d-2c978c5ef183437ebaee` | 5 | 2 | 1.094 | 1.094 | 0 |

Each directory contains `weights.pt`, `model.json`, `metrics.json`, `scaler.joblib` and TensorBoard event logs. Forecast directories include `reliability.png`. The 2d development block was too short for the two configured nested walk-forward folds. It still has a purged validation, calibration and test evaluation.

## Pattern recognition

| Interval | Trained labels | Validation exact match | Validation macro F1 | Test exact match | 95% test interval | Test macro F1 | Mean class balanced accuracy | Unseen-stock macro F1 |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| 1d | 36 | 22.6% | 0.464 | 19.3% | 17.6%–21.1% | 0.459 | 78.0% | 0.480 |
| 2d | 14 | 26.7% | 0.594 | 27.5% | 26.1%–29.2% | 0.505 | 80.0% | 0.503 |

Exact match requires the entire multi-label set to agree for a window. The experimental 90% target was not reached. The table reports weak-rule results for every label with held-out support where available. A dash means the corresponding class lacked enough development support for that checkpoint. Confusion matrices and balanced accuracy per class are in each `metrics.json`.

| Pattern | 1d positives | 1d precision | 1d recall | 1d F1 | 2d positives | 2d precision | 2d recall | 2d F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Hammer | 58 | 46.9% | 65.5% | 0.547 | — | — | — | — |
| Inverted Hammer | 90 | 55.4% | 45.6% | 0.500 | — | — | — | — |
| Hanging Man | 67 | 60.4% | 47.8% | 0.533 | — | — | — | — |
| Shooting Star | 42 | 35.9% | 54.8% | 0.434 | 7 | 6.7% | 28.6% | 0.108 |
| Doji | 336 | 84.3% | 97.3% | 0.903 | 64 | 85.3% | 90.6% | 0.879 |
| Dragonfly Doji | — | — | — | — | — | — | — | — |
| Gravestone Doji | 17 | 43.3% | 76.5% | 0.553 | — | — | — | — |
| Long-Legged Doji | 153 | 47.3% | 84.3% | 0.606 | 23 | 42.9% | 78.3% | 0.554 |
| Bullish Engulfing | 141 | 56.8% | 68.1% | 0.619 | 22 | 26.2% | 50.0% | 0.344 |
| Bearish Engulfing | 146 | 39.2% | 87.0% | 0.540 | 32 | 35.2% | 78.1% | 0.485 |
| Bullish Harami | 107 | 38.5% | 78.5% | 0.517 | — | — | — | — |
| Bearish Harami | 107 | 44.3% | 83.2% | 0.578 | 15 | 22.2% | 40.0% | 0.286 |
| Morning Star | 27 | 43.1% | 81.5% | 0.564 | — | — | — | — |
| Evening Star | 40 | 61.0% | 62.5% | 0.617 | — | — | — | — |
| Morning Doji Star | — | — | — | — | — | — | — | — |
| Evening Doji Star | 18 | 69.2% | 50.0% | 0.581 | — | — | — | — |
| Three White Soldiers | — | — | — | — | — | — | — | — |
| Three Black Crows | — | — | — | — | — | — | — | — |
| Piercing Line | 38 | 20.4% | 73.7% | 0.320 | — | — | — | — |
| Dark Cloud Cover | 43 | 18.9% | 48.8% | 0.273 | — | — | — | — |
| Bullish Marubozu | 59 | 56.2% | 45.8% | 0.505 | — | — | — | — |
| Bearish Marubozu | 66 | 49.3% | 51.5% | 0.504 | — | — | — | — |
| Spinning Top | 417 | 42.5% | 76.7% | 0.547 | 82 | 29.3% | 89.0% | 0.441 |
| Tweezer Top | 131 | 28.5% | 85.5% | 0.427 | — | — | — | — |
| Tweezer Bottom | 122 | 24.8% | 76.2% | 0.374 | 24 | 20.4% | 83.3% | 0.328 |
| Three Inside Up | 21 | 22.9% | 52.4% | 0.319 | — | — | — | — |
| Three Inside Down | 28 | 50.0% | 25.0% | 0.333 | — | — | — | — |
| Inside Bar | 405 | 100.0% | 99.8% | 0.999 | 90 | 100.0% | 100.0% | 1.000 |
| Outside Bar | 333 | 99.7% | 100.0% | 0.999 | 50 | 98.0% | 100.0% | 0.990 |
| Double Top | 68 | 22.2% | 51.5% | 0.310 | — | — | — | — |
| Double Bottom | 65 | 27.2% | 47.7% | 0.346 | 2 | 25.0% | 50.0% | 0.333 |
| Triple Top | 11 | 8.3% | 18.2% | 0.114 | — | — | — | — |
| Triple Bottom | 24 | 11.8% | 8.3% | 0.098 | — | — | — | — |
| Head and Shoulders | — | — | — | — | — | — | — | — |
| Inverse Head and Shoulders | — | — | — | — | — | — | — | — |
| Ascending Triangle | — | — | — | — | — | — | — | — |
| Descending Triangle | — | — | — | — | — | — | — | — |
| Symmetrical Triangle | — | — | — | — | — | — | — | — |
| Bull Flag | — | — | — | — | — | — | — | — |
| Bear Flag | — | — | — | — | — | — | — | — |
| Rising Wedge | 17 | 11.1% | 11.8% | 0.114 | — | — | — | — |
| Falling Wedge | 27 | 12.0% | 40.7% | 0.185 | — | — | — | — |
| Rectangle | 25 | 0.0% | 0.0% | 0.000 | — | — | — | — |
| Cup and Handle | — | — | — | — | — | — | — | — |
| Breakout and Retest | 350 | 50.3% | 81.4% | 0.622 | 85 | 49.6% | 68.2% | 0.574 |
| Rising Trend Channel | 59 | 8.9% | 64.4% | 0.156 | 6 | 6.2% | 16.7% | 0.091 |
| Falling Trend Channel | 154 | 16.5% | 40.9% | 0.235 | — | — | — | — |
| No Pattern | 998 | 54.7% | 80.5% | 0.652 | 202 | 52.7% | 85.6% | 0.653 |

## Directional forecasting

| Interval | Model | Candles | Validation macro F1 | Test accuracy | 95% test interval | Test balanced accuracy | Test macro F1 | Brier | Log loss | Unseen-stock macro F1 |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1d | LSTM | 1 | 0.358 | 37.2% | 35.3%–38.6% | 37.2% | 0.355 | 0.663 | 1.094 | 0.335 |
| 1d | LSTM | 3 | 0.385 | 35.7% | 33.2%–37.7% | 35.7% | 0.357 | 0.667 | 1.099 | 0.396 |
| 1d | LSTM | 5 | 0.392 | 34.7% | 32.6%–37.3% | 34.8% | 0.348 | 0.665 | 1.097 | 0.438 |
| 1d | LSTM | 10 | 0.373 | 35.6% | 32.5%–39.5% | 35.9% | 0.356 | 0.665 | 1.096 | 0.395 |
| 1d | CNN-LSTM | 1 | 0.340 | 38.0% | 36.0%–39.5% | 37.5% | 0.362 | 0.664 | 1.094 | 0.379 |
| 1d | CNN-LSTM | 3 | 0.376 | 36.1% | 34.1%–38.1% | 36.0% | 0.356 | 0.664 | 1.095 | 0.360 |
| 1d | CNN-LSTM | 5 | 0.362 | 37.7% | 34.2%–41.4% | 37.4% | 0.373 | 0.663 | 1.094 | 0.381 |
| 1d | CNN-LSTM | 10 | 0.346 | 37.1% | 33.3%–40.6% | 37.4% | 0.361 | 0.665 | 1.096 | 0.407 |
| 2d | LSTM | 1 | 0.336 | 32.9% | 29.2%–38.2% | 32.8% | 0.321 | 0.667 | 1.099 | 0.366 |
| 2d | LSTM | 3 | 0.330 | 33.9% | 23.6%–38.5% | 36.5% | 0.291 | 0.666 | 1.098 | 0.225 |
| 2d | LSTM | 5 | 0.311 | 41.3% | 31.2%–55.1% | 34.5% | 0.298 | 0.664 | 1.094 | 0.328 |
| 2d | LSTM | 10 † | 0.268 | 34.6% | 20.1%–52.8% | 38.6% | 0.298 | 0.666 | 1.098 | 0.372 |
| 2d | CNN-LSTM | 1 | 0.336 | 35.4% | 31.8%–39.1% | 35.4% | 0.353 | 0.663 | 1.094 | 0.381 |
| 2d | CNN-LSTM | 3 | 0.351 | 41.1% | 34.8%–46.0% | 42.1% | 0.411 | 0.658 | 1.086 | 0.429 |
| 2d | CNN-LSTM | 5 | 0.424 | 47.4% | 38.2%–53.3% | 47.1% | 0.442 | 0.661 | 1.090 | 0.530 |
| 2d | CNN-LSTM | 10 | 0.366 | 48.9% | 35.7%–65.1% | 43.3% | 0.409 | 0.653 | 1.079 | 0.384 |

† The 2d LSTM’s 10-candle head did not clear the serving validation gate. The 2d hybrid did. Runtime selection compares validation F1 by horizon. For five candles it selects the LSTM on 1d and the hybrid on 2d. See each report’s per-direction precision, recall, sample counts and confusion matrices.

| Feature ablation or baseline | 1d five-candle test macro F1 | 2d five-candle test macro F1 |
| --- | ---: | ---: |
| Logistic regression, core | 0.262 | 0.248 |
| Logistic regression, standard | 0.278 | 0.305 |
| Logistic regression, extended | 0.330 | 0.337 |
| Random Forest, extended | 0.250 | 0.200 |
| Majority prevalence | 0.160 | 0.151 |
| Technical trend rule | 0.342 | 0.342 |

## Calibration and signal replay

| Interval | Model | Temperature at 1 / 3 / 5 / 10 candles | Test Brier before → after at five candles | Test log loss before → after | Qualified thresholds |
| --- | --- | --- | --- | --- | ---: |
| 1d | LSTM | 1.341 / 1.316 / 2.484 / 2.531 | 0.668 → 0.665 | 1.102 → 1.097 | 0 |
| 1d | CNN-LSTM | 0.971 / 1.162 / 1.733 / 1.162 | 0.663 → 0.663 | 1.094 → 1.094 | 0 |
| 2d | LSTM | 8.000 / 8.000 / 3.992 / 8.000 | 0.658 → 0.664 | 1.086 → 1.094 | 0 |
| 2d | CNN-LSTM | 1.024 / 0.954 / 3.340 / 1.046 | 0.651 → 0.661 | 1.076 → 1.090 | 0 |

The fitted models qualified zero calibration thresholds for paper signals. The daily test replay generated zero model trades at 55%, 65% and 75% for all four horizons. Win rate, realized simulated return and drawdown are unavailable for those runs. The API correctly returns research forecasts with `NO_SIGNAL`. The following baseline rows provide a comparison at five candles and 65% confidence.

| 1d five-candle replay | Candidates | Trades | Win rate | Net return | Avg. P&L per trade | Profit factor | Max drawdown | Trades per 100 decision times |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Trend rule | 984 | 29 | 44.8% | 5.7% | 0.3% | 1.203 | -15.3% | 20.280 |
| Logistic regression | 5 | 4 | 75.0% | 12.4% | 3.0% | 12.439 | -1.1% | 2.797 |

Calibration improved the daily LSTM’s five-candle Brier score and log loss. Both 2d models had worse held-out calibration scores at that horizon after temperature scaling. The logistic replay’s four trades provide a very small sample. None of these results qualifies a paper signal.

The reports include calibration precision and coverage curves at eight thresholds and separate held-out reliability bins. Replay uses strictly later opens and applies fees and slippage. The tests use isolated fixtures to exercise qualifying BUY, SELL and EXIT paths and the explicit confirmation workflow.

## 8 December 2026 verification

All 17 registered checkpoints matched their stored SHA-256 digests. The daily CNN saw 405 Inside Bar positives among 3,289 held-out weak labels. Its Inside Bar F1 was 0.999 and its largest raw score was 0.999998. Replacing the direct candle-containment feature with its training mean at inference reduced F1 to 0.029. That sensitivity measures reliance on the label rule. The held-out dataset has zero independent pattern reviews.

An isolated three-epoch CPU rerun used the 24,978-window daily dataset above. The CNN reached 12.4% held-out weak-label exact match and 0.267 macro F1. Five-candle held-out macro F1 was 0.348 for LSTM and 0.373 for CNN-LSTM, with Brier scores of 0.6654 and 0.6634 respectively. Neither forecast qualified a paper threshold. The experimental artifacts were written to a temporary directory and their registry transaction was rolled back. An as-known dataset preparation found zero eligible contiguous windows.

After refreshing RELIANCE.NS, the 8 December expected and stored sessions agreed. A daily scan from 8 September through 8 December processed 61 genuine candles, including 41 CNN windows, 95 detections and 75 price-action events. The latest candle had 20 consecutive provider bars because Yahoo omitted the reviewed 8 November Muhurat session. The active daily checkpoints require 32. Historical replay scanned 59 candles on 4 December and 60 on 7 December, with the clock advancing from 15:30 to 15:40 IST. No point-in-time model pair qualified and both replay decisions produced zero trade markers.

[Training and startup](../README.md#use-local-market-research) · [Calibration method](PROBABILITY_CALIBRATION.md) · [Signal rules](SIGNAL_GENERATION.md)
