"""Append observed research outcomes without using the paper account ledger."""
from psycopg.types.json import Jsonb

from app.market.sessions import session_boundaries

from .data import KNOWN_SOURCE, clock, read_rows
from .signals import FEES, SLIPPAGE, long_return


def later_opens(db, signal, now):
    return read_rows(db, """
        WITH sessions AS (
            SELECT DISTINCT p.timestamp FROM stock_prices p JOIN stocks s ON s.id=p.stock_id
            WHERE s.exchange=%s AND p.candle_interval='1d' AND p.data_source=%s AND p.volume>0
              AND p.timestamp + interval '3 hours 45 minutes' > %s
              AND greatest(p.available_at,p.timestamp + interval '10 hours') <= %s
            ORDER BY p.timestamp LIMIT %s
        )
        SELECT s.timestamp + interval '3 hours 45 minutes' AS observed, s.timestamp::date AS session,
               p.open::float8, p.high::float8, p.low::float8, p.available_at
        FROM sessions s LEFT JOIN stock_prices p ON p.stock_id=%s AND p.timestamp=s.timestamp AND p.candle_interval='1d'
          AND p.price_adjustment='provider_ohlc' AND p.data_source=%s AND p.volume>0 AND p.available_at<=%s
        ORDER BY s.timestamp
    """, (signal["exchange"], KNOWN_SOURCE, signal["generated_at"], now, signal["horizon"] + 1,
          signal["stock_id"], KNOWN_SOURCE, now))


def lifecycle(db, signal_id, event, observed, **details):
    db.execute("""
        INSERT INTO signal_lifecycle_events(signal_id,event_type,observed_at,details)
        VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING
    """, (signal_id, event, observed, Jsonb(details)))


def long_barrier(levels, bars, exchange):
    if not all(key in levels for key in ("stop", "target")):
        return None
    for row in bars:
        if row["open"] is None:
            break
        stop, target = levels["stop"], levels["target"]
        if row["open"] <= stop:
            return "stop_triggered", row["observed"], row["open"], False
        if row["open"] >= target:
            return "target_reached", row["observed"], row["open"], False
        if row["low"] <= stop or row["high"] >= target:
            touched_stop = row["low"] <= stop
            event = "stop_triggered" if touched_stop else "target_reached"
            _, end = session_boundaries(exchange, row["session"])
            return event, end, stop if touched_stop else target, touched_stop and row["high"] >= target
    return None


def observe_outcomes(db, *, after=0, limit=100):
    if not 1 <= limit <= 500 or after < 0:
        raise ValueError("Use a nonnegative signal cursor and a limit between 1 and 500.")
    now = clock()
    with db.transaction():
        pending = read_rows(db, """
            SELECT x.id,x.generated_at,x.signal_type,x.details,p.stock_id,p.horizon,s.exchange
            FROM trading_signals x JOIN market_predictions p ON p.id=x.prediction_id
              JOIN stocks s ON s.id=p.stock_id JOIN paper_accounts a ON a.id=x.account_id
            WHERE a.account_key='development' AND p.interval='1d' AND x.signal_type IN ('BUY','SELL','EXIT')
              AND p.details->'data'->>'source'=%s AND p.details->'data'->>'priceAdjustment'='provider_ohlc'
              AND x.id>%s AND NOT EXISTS (SELECT 1 FROM signal_outcomes o WHERE o.signal_id=x.id)
              AND NOT EXISTS (SELECT 1 FROM signal_lifecycle_events l WHERE l.signal_id=x.id
                  AND l.event_type IN ('target_reached','stop_triggered','invalidated','expired'))
            ORDER BY x.id LIMIT %s FOR UPDATE OF x SKIP LOCKED
        """, (KNOWN_SOURCE, after, limit))
        recorded = 0
        for signal in pending:
            bars = later_opens(db, signal, now)
            if not bars or bars[0]["open"] is None:
                continue
            entry = bars[0]
            reduced = signal["signal_type"] != "BUY"
            levels = signal["details"].get("levels") or {}
            if not reduced and "entryLow" in levels and "entryHigh" in levels and not (
                levels["entryLow"] <= entry["open"] <= levels["entryHigh"]
            ):
                lifecycle(db, signal["id"], "invalidated", entry["observed"],
                          reason="First eligible open was outside the hypothetical entry range.", opening=entry["open"])
                continue
            lifecycle(db, signal["id"], "active", entry["observed"], opening=entry["open"], source=KNOWN_SOURCE)
            barrier = long_barrier(levels, bars[:signal["horizon"]], signal["exchange"]) if not reduced else None
            if barrier:
                disposition, exit_at, exit_price, ambiguous = barrier
            elif len(bars) == signal["horizon"] + 1 and all(row["open"] is not None for row in bars):
                disposition, exit_at, exit_price, ambiguous = "expired", bars[-1]["observed"], bars[-1]["open"], False
            else:
                continue
            if entry["observed"] >= exit_at:
                continue
            raw = exit_price / entry["open"] - 1
            long_net = long_return(raw)
            net = long_net - 2 * raw if reduced else long_net
            details = {"classification": "hypothetical_reduction" if reduced else "hypothetical_long",
                       "source": KNOWN_SOURCE, "entryOpen": entry["open"], "exitPrice": exit_price,
                       "disposition": disposition, "ambiguousBarrierOrder": ambiguous,
                       "underlyingReturn": raw, "feesPerSide": FEES, "slippagePerSide": SLIPPAGE,
                       "dataCutoff": max(row["available_at"] for row in bars if row["available_at"]).isoformat(),
                       "checkedAt": now.isoformat()}
            recorded += db.execute("""
                INSERT INTO signal_outcomes(signal_id,entry_observation,exit_observation,net_return,details)
                VALUES (%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING
            """, (signal["id"], entry["observed"], exit_at, net, Jsonb(details))).rowcount
            lifecycle(db, signal["id"], disposition, exit_at, exitPrice=exit_price, ambiguousBarrierOrder=ambiguous)
    return {"checked": len(pending), "recorded": recorded, "nextAfter": pending[-1]["id"] if len(pending) == limit else None}


def signal_performance(db, account_id):
    return read_rows(db, """
        WITH scoped AS (
            SELECT p.interval, s.provider_symbol AS symbol,
                CASE WHEN (x.details->'features'->>'regime')::numeric > 0 THEN 'bullish'
                     WHEN (x.details->'features'->>'regime')::numeric < 0 THEN 'bearish'
                     WHEN x.details->'features'->>'regime' IS NOT NULL THEN 'sideways'
                     ELSE 'unavailable' END AS regime, o.net_return
            FROM trading_signals x JOIN market_predictions p ON p.id=x.prediction_id
            JOIN stocks s ON s.id=p.stock_id LEFT JOIN signal_outcomes o ON o.signal_id=x.id
            WHERE x.account_id=%s AND x.signal_type IN ('BUY','SELL','EXIT')
        )
        SELECT interval, symbol, regime, count(*)::int AS generated,
            count(net_return)::int AS evaluated, count(*) FILTER (WHERE net_return>0)::int AS wins,
            avg(net_return)::float8 AS "averageNetReturn",
            (sum(net_return) FILTER (WHERE net_return>0) /
                nullif(-sum(net_return) FILTER (WHERE net_return<0),0))::float8 AS "profitFactor"
        FROM scoped GROUP BY GROUPING SETS ((), (interval), (interval,symbol), (interval,regime))
        ORDER BY interval NULLS FIRST, symbol NULLS FIRST, regime NULLS FIRST
    """, (account_id,))
