# Deep learning research

Phase 7 trains and serves the local CNN recognizer, LSTM direction baseline and CNN-LSTM direction model. The stock chart sends the instrument, exchange, candle interval, viewport, indicators and forecast horizon to the authorized local API. A candle-count horizon measures future completed bars in that same interval.

## From stored prices to a result

1. Read completed market observations and keep their source, adjustment and release timestamps.
2. Make causal candlestick, structure, indicator and multi-timeframe features. Normalize scale-dependent values so prices from different stocks can share a model.
3. Build chronological 32, 64 or 128-candle sequences. Purge overlapping windows across development, calibration and test boundaries.
4. Train the CNN on weak pattern labels. Train the LSTM and CNN-LSTM on volatility-adjusted future-return classes. Fit normalizers on training rows.
5. Select models using validation metrics, evaluate calibration on its own period and report untouched chronological test results with an optional unseen-instrument subset.
6. Serve immutable observations, forecasts and qualifying paper signals with timestamps and uncertainty. Missing coverage or eligibility produces an explicit unavailable status.

[Dataset and provenance](ML_DATASET.md) · [Feature schema](ML_FEATURES.md) · [Recognition rules](CANDLESTICK_PATTERNS.md) · [Market structure](PRICE_ACTION_ENGINE.md)

## Experiments

| Study | Local implementation |
| --- | --- |
| Pattern recognition | Multi-label Conv1D CNN with weighted BCE, train-only preprocessing and validation thresholds. [Architecture](CNN_ARCHITECTURE.md) |
| Direction | Three-way horizon heads on LSTM and causal Conv1D-LSTM sequences. [Architecture](CNN_LSTM_ARCHITECTURE.md) |
| Baselines | Logistic regression, Random Forest, majority prevalence and a five-bar trend rule. Core, standard and extended logistic feature sets provide an ablation. |
| Calibration | One fitted temperature per horizon and class-specific confidence/coverage curves. [Calibration](PROBABILITY_CALIBRATION.md) |
| Replay | Entries at an eligible later open, chronological exposures and fee-inclusive returns. [Signal generation](SIGNAL_GENERATION.md) |
| Reproducibility | Dataset and feature versions, model state and checksums, TensorBoard traces, validation and final metrics. [Measured results](MODEL_EVALUATION.md) |

The historical release clock is retrospective for backfilled data. Independently reviewed labels are a separate evidence source. The 90% recognition target is experimental.

## Follow-up research

Phase 8 reserves broader validation, nearest-neighbor historical matching, Dynamic Time Warping and ensemble comparisons. Consider tslearn for a reproducible DTW baseline and XGBoost if it adds value against the existing Random Forest. GRU and attention architectures follow an evaluation of simpler models. Target-first classification requires data or an explicit conservative policy for candles that touch both levels.
