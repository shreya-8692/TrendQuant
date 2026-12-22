# Trading events

The execution service inserts account-scoped audit events in the same PostgreSQL transaction as the wallet, order or trade change. Each row records an event type, related record identifier, event time and structured financial payload. Consumers can order records by ID. Notifications read this committed history. `processed_at` is reserved for future durable consumers.

| Event | Recorded context |
| --- | --- |
| `VIRTUAL_FUNDS_ADDED`, `VIRTUAL_FUNDS_WITHDRAWN` | Deposit or withdrawal, amount and applicable balances. |
| `BALANCE_UPDATED` | Ledger entry and available and reserved balances before and after. |
| `ORDER_PLACED`, `ORDER_MODIFIED` | Order inputs and, at placement, balances and execution eligibility clock. |
| `ORDER_TRIGGERED` | Stop-limit order and triggering session. |
| `ORDER_REJECTED`, `ORDER_CANCELLED`, `ORDER_EXPIRED` | Order identity, side, quantity and reason where applicable. |
| `TRADE_EXECUTED` | Price, provenance, simulated costs, timestamp and realized P&L. |
| `POSITION_INCREASED`, `POSITION_REDUCED`, `POSITION_CLOSED` | Previous and resulting position size and cost basis. |
| `LOSS_REALIZED`, `PROFIT_REALIZED` | Realized result on the linked sale. |

Account history can support later analysis of trade timing, loss streaks, changes in position size and capital, cancellation frequency and deposits after losses. Portfolio snapshots add session equity and exposure context. These rows are necessary trading audit records. Any future Guardian profiling requires its own explicit enablement and revocable permission. Guardian monitoring remains disabled.

Socket.IO sends lightweight refresh messages after commit to permitted local connections. If a connection drops, the browser reloads scoped account state from REST on reconnect. PostgreSQL retains the activity regardless of socket delivery.
