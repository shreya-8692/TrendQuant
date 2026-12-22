# Multi-timeframe analysis

Candle interval and date bounds are independent. History ranges are 1D, 5D, 1W, 1M, 3M, 6M, YTD, 1Y, 3Y, 5Y, all available and inclusive custom dates. Fixed-duration ranges count calendar days and YTD starts January 1. The chart anchors a preset to the latest session for that interval. The API supports paging through long histories. A research request also includes the chart’s visible candle coordinates when available.

| Intervals | Availability |
| --- | --- |
| 1d | Validated stored Yahoo Finance daily OHLCV via yfinance |
| 2d, 3d | Complete counts of two or three exchange sessions, grouped from each Monday-aligned week; shorter trailing groups are omitted |
| 1w, 2w | Completed Monday-aligned weeks or fixed pairs of weeks |
| 1mo, 3mo, 6mo, 1y | Calendar months, quarters, half-years and years |
| 1m, 3m, 5m, 10m, 15m, 30m, 45m, 1h, 2h, 4h | Available in opted-in research charts with validated native imports or complete aggregation of genuine intraday constituents. |

Aggregation uses first open, maximum high, minimum low, last close and summed volume. A group missing an expected constituent or mixing source or adjustment regimes is discarded. The exchange session reference combines stored same-exchange dates with operator-reviewed trading dates and excludes configured holidays. Calendar buckets need reference coverage through a later observed session. The first partially observed bucket is omitted. Historical periods with an exchange-wide feed gap require reviewed trading dates to distinguish a holiday from a gap. The intraday helper accepts genuine base bars and explicit session open and close timestamps. Short closing buckets require all expected base bars. The standard NSE continuous equity session is 09:15–15:30 IST. Review dated exceptions before ingesting another provider or special sessions. [NSE market timings](https://betanseapi.nseindia.com/static/market-data/market-timings)

Each observation supplies the chart timestamp, last constituent session, period end, source, adjustment regime and availability. For latest revisions, availability is at least the recorded storage or revision timestamp and the candle completion time. Aggregate availability also accounts for confirmation of the session boundary. Indicator availability includes prior input availability. Historical replay explicitly models availability by the replay clock and uses stored revisions. Earlier revisions are unavailable. Use an as-known dataset and a reviewed session calendar for historical feature evaluation that depends on precise publication timing.

`alignTimeframes` joins backward in availability time. Both source bars of a higher-timeframe return must be complete and available by the primary cutoff. Research also rejects a higher candle ending after the primary candle, and masks missing or incompatible observations. The stock UI shows separately scaled charts over the selected date range. Model configuration records the primary interval, default comparison group, feature order and candle-count horizons. Chart interval availability and trained-model availability are reported separately. [Model results](MODEL_EVALUATION.md)
