# Behavioral features

`behavioralFeatures` is a pure function over caller-supplied events in a bounded observation window. Its Phase 6 caller is the synthetic test fixture. Financial Guardian, profiling inference, Isolation Forest training and collection into the reserved database table remain disabled.

| Family | Observable measurement |
| --- | --- |
| Activity | Fill counts by IST date. Fills per active hour require an authenticated intraday execution source, ≥10 fills, and ≥3 dates. Consecutive fill intervals use IST calendar dates. Hours are also reported when intraday execution timing is eligible. |
| Outcomes | Time since the last realized loss within the window and consecutive wins/losses. Break-even resets a run. |
| Position sizing | Mean buy notional, percentage change of the latest three buys versus earlier buys, and mean percentage change of the next buy after a loss versus the preceding buy. |
| Account | Caller-provided exposure and cash-flow-adjusted drawdown. |
| Order lifecycle | Cancelled orders placed in the same window ÷ placements, and number of orders amended more than once. |
| Funds | Number of virtual deposits up to 24 hours after at least one loss, counted once per deposit. |
| Plan | Count of voluntarily recorded deviations and of entries with an explicit plan-followed value. |

A missing denominator, unrecorded plan or unsupported granularity yields null where applicable. Phase 6 paper fills use daily eligible data. An API write timestamp alone does not establish intraday execution timing. Journal emotion text is optional and is outside the extractor input. Ordinary account reporting uses financial facts. Future personalized profiling requires scoped, revocable consent before reading optional journal or account features. The measures describe observable events and cannot establish a medical or psychological condition.
