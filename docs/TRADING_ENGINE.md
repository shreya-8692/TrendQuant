# Paper trading engine

The Express routes validate and scope requests. The paper service manages the order lifecycle, clock and transaction boundaries. The execution module applies reservations, fills and ledger effects. Portfolio queries value the committed holdings using eligible daily observations. The browser submits intents and refreshes from REST after Socket.IO invalidations.

## Order lifecycle

| State | Allowed next states |
| --- | --- |
| Pending | Triggered, executed, cancelled, rejected or expired |
| Triggered | Executed, cancelled, rejected or expired |
| Executed, cancelled, rejected, expired | Terminal |

All fills are for the full order quantity. A pending non-market order can change quantity, applicable prices and expiration. An amendment releases the old reservation and creates the replacement in the same transaction. A failed amendment restores the original order and reservation through rollback. Triggered orders can be cancelled. Expiration is evaluated against real time for market-data orders and the simulated clock for replay orders. Cancelling an already expired pending order records expiration and releases its reservation.

## Atomicity and concurrency

Writers lock the fixed development account, the effective wallet, the relevant orders and the holding rows in that order. The development-account lock also serializes replay lifecycle changes. Worker batches visit orders by ID. Validation happens under the same locks used to update wallet and shares. The database commits the fill, wallet ledger, holdings, order status and audit events together. Any error rolls back the entire operation. The trade table permits one fill per order, and a unique request scope stores the response under its idempotency key in the same transaction. A retry returns that original response. Use the order detail endpoint to fetch the latest order state.

The worker checks applicable current-market orders and expirations every 30 seconds. Replay evaluates orders when the user advances the clock. Socket.IO dispatch follows commit and clients recover the authoritative state from REST.

## Cost and valuation

A buy adds gross value plus the simulated fee to the position cost basis. Average purchase price is total position cost divided by shares. A sale removes the proportional weighted-average cost. Realized P&L equals net sale proceeds after fees less that cost. A full sale clears cost basis. Monetary calculations retain eight decimal places.

Unrealized P&L equals eligible market value less invested cost. Account equity equals available cash plus reserved cash plus holdings value. Holdings allocation uses holdings value as its denominator, and account exposure uses equity. Account return shown in the summary divides overall P&L by gross virtual deposits. This is a simple return on deposits.

Current portfolio marks require a matching provider quote and eligible daily candle within the recency windows. Replay marks use the clock's exact session. Missing or stale marks leave market-dependent totals unavailable. Snapshots are captured for complete same-session valuations. Daily P&L compares equity with the immediately preceding observed session's snapshot and subtracts the net deposits and withdrawals between those valuations. Missing baselines leave daily P&L unavailable. Performance compounds flow-adjusted changes against the previous snapshot equity, treating external flows as occurring at the interval end. Drawdown compares that index with its running peak. Snapshot gaps and deposit timing limit precision.

[Execution policy](EXECUTION_POLICY.md) · [Wallet ledger](WALLET_LEDGER.md) · [Trading events](TRADING_EVENTS.md)
