# Trading metrics

Each committed fill counts as one execution. Each sell is one completed outcome, including partial sales of a larger holding. The brokerage allocates fee-inclusive weighted-average cost to the shares sold. The sold cost equals net sale proceeds minus realized P&L. Position age uses the share-weighted acquisition session of the open cost pool. A partial sale preserves the age of the remaining pool. Age is the calendar-day difference between the weighted acquisition date and the sale; legacy or incomplete acquisition history can produce null.

| Metric | Method |
| --- | --- |
| Profitable, losing and break-even | Positive, negative or zero realized sell P&L |
| Win/loss rate | Wins/losses ÷ all completed outcomes |
| Gross profit and gross loss | Sum of wins and absolute sum of losses, respectively |
| Net profit | Gross profit − gross loss |
| Profit factor | Gross profit ÷ gross loss |
| Average win/loss | Mean realized P&L within the relevant sign |
| Largest profit/loss | Maximum winning or minimum losing P&L |
| Expectancy | Arithmetic mean of all realized outcomes |
| Realized reward-to-risk | Average win ÷ absolute average loss |
| Winning and losing streaks | Runs of completed outcomes in fill order; a break-even ends each run |
| Maximum and current drawdown | Worst and latest decline from the running adjusted performance peak |
| Sharpe | √252 × mean daily return ÷ sample standard deviation |
| Sortino | √252 × mean daily return ÷ √mean(min(daily return, 0)²) |
| Recovery factor | Compounded return ÷ absolute maximum percentage drawdown over the observed window |
| Benchmark volatility | Sample standard deviation × √252 |
| Benchmark correlation | Sample covariance ÷ product of sample standard deviations |
| Beta | Sample covariance of paired portfolio/index returns ÷ benchmark sample variance |

Sharpe, Sortino and benchmark risk statistics require at least 20 usable observations. The risk-free rate and target return are zero. Missing sessions are not interpolated. Null denotes an unsupported denominator or insufficient data. Recovery factor also requires consecutive observed daily returns within the selected window. Drawdown is at snapshot frequency and cannot describe intraday extremes. These are descriptive metrics for virtual execution.

The trading calendar uses the market candle date, including during replay. It reports realized P&L, executed fills, wins and losses per date. Zero realized P&L on a traded day appears as break-even. Valuation coverage is a separate status and does not hide realized P&L. The journal accepts voluntary user notes, optional self-reported emotions and plan details. Search covers strategy, reason, result, notes and symbol.
