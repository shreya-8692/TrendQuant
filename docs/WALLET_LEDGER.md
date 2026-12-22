# Virtual wallet ledger

Every current-market and replay wallet is denominated in INR. The first creation posts a simulated opening deposit using `PAPER_INITIAL_BALANCE`, which defaults to 100,000 INR. Subsequent deposits and withdrawals require unique request keys. Withdrawals debit available cash only.

| Entry | Available balance | Reserved balance |
| --- | --- | --- |
| Deposit | Increases by the deposit | Same |
| Withdrawal | Decreases by the withdrawal | Same |
| Reserve | Decreases by the maximum simulated buy cost | Increases by the same amount |
| Release | Increases by the released reservation | Decreases by the same amount |
| Purchase | Decreases by gross execution value | Same |
| Sale | Increases by gross execution value | Same |
| Fee | Decreases by the simulated fee | Same |

Ledger rows store the signed change in available cash, both balances before and after, an audit description, creation time, and a reference where applicable. A reservation's reference is the order ID. Purchase, sale and fee references are trade IDs. At execution the engine releases the reservation, posts gross principal, then posts the fee in one transaction. A sell order reserves shares rather than cash and releases those shares before reducing the holding in the same transaction. This keeps available shares consistent while the order is open.

All amounts are PostgreSQL decimals. The execution service uses decimal arithmetic and PostgreSQL enforces nonnegative balances. Reservations move cash between buckets, so available plus reserved cash changes only with outside contributions, executed trades and fees. All transfers are simulated.
