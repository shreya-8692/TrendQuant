# Portfolio analytics

All money is INR. The paper service reads committed wallet balances, holdings, fills, eligible market marks and ledger entries under a repeatable-read transaction. It uses decimal arithmetic at eight fractional digits for stored money and retains higher decimal precision for intermediate ratios.

| Measurement | Formula |
| --- | --- |
| Available and reserved cash | Wallet balance and funds reserved for open orders |
| Invested capital | Sum of the remaining fee-inclusive cost of open positions |
| Market value | Sum of shares × eligible mark |
| Equity | Available cash + reserved cash + market value |
| Realized P&L | Sum of authoritative sell-fill P&L after both sides' simulated fees |
| Unrealized P&L | Holdings market value − invested capital |
| Total P&L | Realized + unrealized P&L |
| Return on deposits | Total P&L ÷ gross deposits |
| Equity exposure | Holdings value ÷ equity |
| Asset and sector weight | Asset or sector value ÷ complete holdings value |
| Position concentration | Largest position value ÷ complete holdings value |
| Daily P&L | Equity − prior observed session equity − change in cumulative net deposits |

A holding may have an available, stale or unavailable valuation. Portfolio market value, exposure, unrealized P&L and equity require all open positions to be marked. Holding returns and valuation provenance remain available independently for eligible holdings. Ratios with invalid denominators are null.

## Snapshots and adjusted performance

A periodic worker captures an eligible complete daily valuation and updates it only when the balance, mark or P&L changes. Current-market capture requires a configured reviewed session. Replay captures when the isolated clock starts and advances. Successful financial mutations with an account audit event capture an event snapshot in the same transaction and update a current-market daily snapshot when it is eligible. The worker compares mark status and value across checks and sends invalidations after commit. For audit events with stale or missing prices, equity and holding value can be null. Session points and event observations both carry capture time, mode and valuation status.

Session history starts at the first captured session. For consecutive snapshots, let E₀ be previous equity, E₁ current equity and F the difference in cumulative signed external flows. Adjusted profit is E₁ − E₀ − F. The interval return is adjusted profit ÷ E₀. This approximation treats external flows as arriving at the interval end. Large intraperiod transfers and snapshot gaps can affect measured returns. The index starts at 100 and compounds by multiplying by (1 + interval return). A depleted or invalid base starts a new index segment. Drawdown is (index − running peak) ÷ running peak. Date filters retain the prior observed session and running peak for historical context.

Only adjacent observed exchange sessions provide daily returns. Weekly (Monday start) and monthly aggregates compound eligible daily returns in the selected window and can be partial periods. A missing adjacent baseline leaves that period's return unavailable. Risk estimates and benchmark results use adjacent-session returns. The benchmark series matches both return endpoints, checks source and adjustment consistency within each pair, and compounds the paired observations. Relative performance is the difference in percentage points. The index is a price-return benchmark, excluding reinvested dividends.

See [Trading metrics](TRADING_METRICS.md), [Trading engine](TRADING_ENGINE.md) and [REST API](API.md).
