# Machine learning datasets

The pipeline reads genuine, positive-volume completed observations from PostgreSQL. Existing Yahoo Finance collector data takes precedence for the same daily instrument and session. Authorized imports use their own attribution. Daily-derived bars require complete observed or reviewed exchange-session groups and one source and adjustment per aggregate. Intraday aggregates require a complete set of genuine constituent intraday bars.

## Authorized import

CSV and Parquet files carry `timestamp`, `end_at`, `available_at`, `session_date`, `open`, `high`, `low`, `close` and `volume`. Timestamps must include timezones. `available_at` describes when that observation or revision became available to the researcher. Use UTC midnight for a daily candle and 10:00 UTC for its regular close. Intraday input must fit the regular NSE/BSE session beginning at 03:45 UTC. Native weeks and months use canonical UTC period boundaries and the last constituent session date. 2d and 3d imports carry the first UTC session date and last session close within the same week.

From `ml-engine`, with `.env` exported as in the [README](../README.md#use-local-market-research), run:

```bash
.venv/bin/python -m app.intelligence.cli import /path/to/authorized.csv \
  --symbol RELIANCE.NS --interval 5m --source 'Authorized source name' --adjustment provider_ohlc
.venv/bin/python -m app.intelligence.cli coverage
.venv/bin/python -m app.intelligence.cli coverage --derived
```

The derived report includes first and last session, candle count and longest contiguous run per symbol and interval. A chartable interval can lack sufficient purged samples for a model.

## Prepare and review

```bash
.venv/bin/python -m app.intelligence.cli prepare --interval 1d --sequence 32 \
  --holdout-symbol INFY.NS --holdout-symbol SBIN.NS --holdout-symbol ITC.NS
.venv/bin/python -m app.intelligence.cli labels --symbol RELIANCE.NS --interval 1d --blind --output review.csv
.venv/bin/python -m app.intelligence.cli review review.csv --reviewer 'Reviewer name'
```

Fill the `labels` cell with names separated by `|`. Use `No Pattern` for an affirmative negative review, or leave the cell blank to abstain. Preserve the exported observation and trailing context. Prepare again to incorporate qualifying independent reviews into evaluation. The `labels --record-weak` option can archive rule-generated labels for comparison.

The default retrospective dataset models release at the candle’s completion. The `--as-known` experiment enforces the observed release of the current stored revision. Backfills or late corrections can make earlier sequences ineligible. Stored rows do not provide a full past revision journal. Matching exchange-calendar settings between Express and the ML environment keeps session aggregation consistent.

Use 32, 64 or 128 candles. Boundaries are ordered globally across stocks. A window is retained only when its full input sequence and observed target belong to its assigned period. This removes overlapping tensors and labels across training, validation, calibration and test. Explicit holdout stocks appear only in the final test period. The NPZ stores feature order, versions, stock IDs, sequence pointers, split assignments, label horizons, availability, replay statistics and independent review masks.
