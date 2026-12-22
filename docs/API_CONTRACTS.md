# Proposed brokerage API contracts

This document covers future brokerage contracts. See [Phase 3 REST API](API.md) for implemented health, markets, stocks and development watchlists.

## Paper account

| Method and path | Expected success body |
| --- | --- |
| GET `/portfolio` | `{ currency, marketValue, dailyProfitLoss, totalProfitLoss, holdings }`. Holdings include `symbol`, `quantity`, `averagePrice`, `marketValue`, `profitLoss` and `currency`. |
| GET `/positions` | `{ items }` with `symbol`, `side`, `quantity`, `entryPrice`, `profitLoss` and `currency`. |
| GET `/orders` | `{ items }` with `time`, `symbol`, `side`, `type`, `quantity`, `limitPrice`, `status` and `currency`. |
| POST `/orders` | Future paper order submission with `symbol`, `side`, `type`, `quantity` and `limitPrice` for limit orders. Phase 2 only validates the ticket locally. |
| GET `/wallet` | `{ currency, availableFunds, reservedFunds }` using virtual funds. |
| GET `/wallet/transactions` | `{ items }` with `time`, `type`, `description`, `amount`, `balance` and `currency`. |
| GET `/journal` | `{ items }` with `time`, `symbol`, `title` and `notes`. |
| GET `/notifications` | `{ items }` with `time`, `type` and `message`. |

The server must authorize access to all private rows using the authenticated account. Records should have stable `id` fields, ISO 8601 timestamps and numeric amount fields. Market order estimates use the last available price when present. The eventual execution service must run its own validation and apply the documented paper fill rules.

## Intelligence and Financial Guardian

| Method and path | Expected success body |
| --- | --- |
| POST `/intelligence/pattern` | Accept `{ symbol, range, interval }`. Return `{ status: "ok", pattern, matches, movement, probabilities, horizon, explanation, evaluation, uncertainty }` or `{ status: "insufficient_data", message }`. |
| GET `/guardian/alerts` | `{ items }` with `id`, `title`, `message` and `time`. |
| GET `/guardian/reports` | Reserved for historical assessments after Guardian consent and monitoring are available. |

Pattern matches are an array of display summaries. Probabilities are in percent points using the keys `bullish`, `bearish` and `sideways`. Keep Guardian disabled until the server can record explicit consent and the monitoring configuration, enforce the permission scope, and revoke access. Phase 2 previews remain in browser memory on the Guardian page and make no monitoring requests.

A successful empty list uses `{ items: [] }`. Unimplemented endpoints can respond with HTTP 404, 405 or 501. The frontend displays unavailable states for those statuses and a retry option for failed reads such as network errors. Health routes continue to use the existing response formats in the README.
