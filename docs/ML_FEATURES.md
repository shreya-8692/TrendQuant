# Research features

The feature order in each dataset and model manifest is authoritative. The Phase 7.2 training schema uses the same JavaScript indicator registry as the chart and builds additional ratios in Python. Sequence rows carry their causal warm-up cutoff. Missing optional features use a zero value and a separate availability flag so a model can distinguish a missing measurement from a measured zero.

| Group | Inputs and units |
| --- | --- |
| Candle shape | Body and wicks divided by opening price, body divided by high minus low, capped wick-to-body ratios, close position, direction, prior inside/outside relationship and a three-bar direction streak. |
| Returns and regime | Close-to-close percentage and log returns, opening gap and its positive and negative components, 20-bar rolling volatility, five-bar trend and its sign when larger than volatility. |
| Price action | Confirmed swing highs and lows, higher/lower highs and lows, break of structure, character change, breakout, retest, pullback, consolidation and relative distance to confirmed swing levels. |
| Volume and session | Relative volume versus the preceding 20 bars, volume spikes, session progress and the first observed opening bucket range. Opening range is unavailable if its bucket is missing. |
| Benchmark | Backward-aligned NIFTY 50 and available banking index returns, plus the stock’s return minus the NIFTY return. Index observations carry their own release timestamps and adjustment regime. |
| Higher timeframes | Return and structure event for up to two fixed comparison intervals per model interval. Daily uses weekly and monthly bars. Selected chart comparisons add explanatory context. |

Study inputs support SMA, EMA, WMA, HMA, DEMA, TEMA, RSI, MACD, Stochastic, Stochastic RSI, ATR, ADX, DMI, Bollinger, Supertrend, Ichimoku, VWAP, VWMA, OBV, MFI, CMF, CCI, ROC, Williams %R, Keltner, Donchian, Parabolic SAR, Aroon, pivots, CPR and Fibonacci. VWAP requires genuine intraday observations. Research uses unshifted Ichimoku values. The chart can separately display displaced lines. Price overlays are ratios or distances relative to the close. OBV uses its 20-bar change divided by total volume over those bars.

**Core** uses geometry, returns, volatility and relative volume. **Standard** adds documented technical, benchmark and comparison features. **Extended** includes the full study set and masks. The CNN default uses geometry and a smaller technical subset. Use the CLI’s `--features` switch for a controlled experiment. Configured chart indicators are explanations and never silently alter a saved model’s feature order. See [held-out ablation results](MODEL_EVALUATION.md).
