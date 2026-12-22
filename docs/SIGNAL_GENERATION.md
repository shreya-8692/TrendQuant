# Experimental signal generation

The chart scans the selected viewport through its last completed candle and evaluates the latest completed candle separately when the viewport ends earlier. Deterministic annotations use stored OHLC geometry. The chart draws lines and zones at their candle coordinates and groups marker details by confirmation candle. CNN scores are raw weak-label scores. Historical forecasts require models and feature revisions available at the historical decision.

The market assessment checks the expected cash session separately from quote eligibility. The NSE 2026 calendar includes the November 8 special session, exchange holidays and a conservative 15:40 IST daily completion boundary after the December 7 closing-auction change. Required sessions missing from the provider feed break model continuity and can prevent a forecast even when the latest daily candle is fresh. Other years and exchanges require matching reviewed dates for a verified expectation. [NSE holidays](https://nsearchives.nseindia.com/content/circulars/CMTR71775.pdf) · [Muhurat session](https://nsearchives.nseindia.com/content/circulars/CMTR76941.pdf) · [Closing auction](https://nsearchives.nseindia.com/content/circulars/CMTR77754.pdf)

The signal service reads the CNN's recognized patterns, the requested directional horizon, variance, trend regime, comparison coverage and data freshness. A candidate requires a compatible, calibrated point-in-time model, sufficient validation versus baselines, a qualifying class threshold and current eligible provider OHLC. It can return `BUY`, `SELL`, `EXIT`, `HOLD` or `NO_SIGNAL`. 2d forecasts are research-only for signals because the paper execution policy uses eligible daily prices.

BUY carries a hypothetical entry band, stop and target. SELL and EXIT refer to reducing available long holdings. The recorder rechecks the current-market account and holding under the same account lock used by paper orders. HOLD uses a qualified sideways threshold. High uncertainty, stale observations, conflicting completed comparisons or inadequate model evidence produce `NO_SIGNAL` with reasons. The request threshold applies to comparable outcome probabilities for the same horizon.

Chart markers use the confirming candle and retain the original generation and data-cutoff timestamps. An earlier formation start is a geometry annotation. Historical retrospective reviews never create trading signals. Append-only rows preserve predictions, patterns and signal outcomes. A repeated analysis cannot create a revised signal from a previously recorded prediction. Selecting **Review Paper Trade** opens an editable paper order ticket, followed by the existing explicit order confirmation.

## Initial replay and observed outcomes

The daily held-out confidence replay takes one fully funded long position at a time. It enters at a later open strictly after the decision and exits at the corresponding later open after the candle horizon. It ranks same-time candidates by the calibrated probability for that same outcome. It applies 0.10% fees and 0.05% slippage per side. Tested thresholds and baselines are shown alongside qualifying candidates, simulated trades, win rate, cost-adjusted return, average P&L, profit factor, drawdown and frequency. This initial replay isolates forecast confidence. Paper signal admission also uses current metadata, pattern and account checks.

The outcome job measures subsequently completed daily opens after a recorded paper signal. It uses the market series without submitting or inspecting actual fills. For a reduction it records hypothetical avoided return after costs. Missing eligible entry or exit observations leave the signal unresolved.

```bash
.venv/bin/python -m app.intelligence.cli replay MODEL_ID
.venv/bin/python -m app.intelligence.cli observe-outcomes --limit 100
```

[Execution policy](EXECUTION_POLICY.md) · [Probability calibration](PROBABILITY_CALIBRATION.md) · [Evaluation](MODEL_EVALUATION.md)
