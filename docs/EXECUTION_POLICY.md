# Paper execution policy

Every fill is a simulation in INR for a long-only equity account. The fee is 0.10% of gross trade value, rounded to eight decimal places. The explicit slippage setting is zero basis points. Stop-loss candle handling can produce a worse execution price than the trigger. Results omit order book depth, queue position, participation limits, taxes, settlement delays, dividends and corporate action accounting. A price level in a candle cannot establish whether an equivalent exchange order would have filled.

## Market-data simulation

The current collector stores daily candles and quote confirmations. A market order uses the confirmed same-day provider OHLC close only. The date must be on the configured regular trading calendar and outside configured holidays. The provider cutoff is 17:00 IST. A matching quote must confirm the exact date, close and source after that cutoff, be no more than eight hours old and have a fetch time at or before the current time. The candle must have positive reported volume. A market order with no eligible close is recorded as rejected.

Pending limit and stop orders use confirmed closes strictly after submission or amendment. The worker evaluates each eligible observed session once. A buy limit qualifies when the close is at or below the limit. A sell limit qualifies at or above the limit. A sell stop-loss triggers at or below the stop and fills at that observed close. A sell stop-limit triggers at or below the stop and becomes eligible as a sell limit on a later session. The worker uses current eligible closes as they arrive. If the worker is down or the collector misses a session, it does not backfill historical executions.

## Historical replay

Start at a stored daily candle for a chosen clock instrument. The session opens an independent virtual wallet at the selected session's completed daily boundary, including reviewed special sessions and closing auctions. Each advance releases the next eligible stored candle for that instrument. Orders and amendments submitted at the current clock are eligible only on later clock steps. A different stock can trade if its eligible candle is complete by that clock. Missing and adjusted candles give no fill. A replay-market order requires a visible same-session reference candle at submission. The browser displays clock-bounded charts and quotes in replay.

| Order | Replay fill on an eligible later candle |
| --- | --- |
| Market | Use its open. A market buy reserves the visible close plus a 10% price buffer and the fee. A fill exceeding that reserved amount is rejected. |
| Buy limit | Fill at the open if it is at or below the limit. Otherwise fill at the limit if the low reaches it. |
| Sell limit | Fill at the open if it is at or above the limit. Otherwise fill at the limit if the high reaches it. |
| Sell stop-loss | If the open is at or below the trigger, fill at the open. Otherwise, if the low reaches the trigger, use the low as a conservative fill. |
| Sell stop-limit | Crossing the stop changes the order to triggered. Evaluate the sell limit on a subsequent eligible candle because the trigger and limit may occur in either order within the triggering candle. |

The daily candle is released as one observation at the close. Expirations at or before that clock value take precedence over fills from that candle. Stopping replay cancels remaining pending orders and releases reservations. Its record remains in PostgreSQL, and each new replay starts a new account.

## Data limitations

Execution uses the collector's `provider_ohlc` series from the feed requested with automatic adjustment disabled. Rows labeled `corporate_action_adjusted` are ineligible. Providers can still revise data or represent past prices on a split-adjusted basis. Recorded fills preserve the price, source, timestamp, fee, execution mode and slippage setting used at commit. Same-day simulated closing trades use already published closes and are unsuitable as evidence of achievable exchange execution.

[Market data provenance and provider limits](MARKET_DATA.md)
