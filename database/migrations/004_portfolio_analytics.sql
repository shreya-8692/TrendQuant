CREATE UNIQUE INDEX trading_events_owned_id ON trading_events (account_id, id);

ALTER TABLE portfolio_snapshots
    ADD COLUMN available_cash paper_amount CHECK (available_cash >= 0),
    ADD COLUMN reserved_cash paper_amount CHECK (reserved_cash >= 0),
    ADD COLUMN valuation_status text CHECK (valuation_status IN ('available','stale','unavailable')),
    ADD COLUMN execution_mode text CHECK (execution_mode IN ('MARKET_DATA','REPLAY')),
    ADD COLUMN captured_at timestamptz,
    ADD COLUMN event_id bigint,
    ADD FOREIGN KEY (account_id, event_id) REFERENCES trading_events(account_id, id),
    ADD CHECK (available_cash + reserved_cash = cash),
    ALTER COLUMN equity DROP NOT NULL,
    ALTER COLUMN holdings_value DROP NOT NULL,
    ALTER COLUMN unrealized_pnl DROP NOT NULL,
    DROP CONSTRAINT portfolio_snapshots_account_id_market_time_key;

UPDATE portfolio_snapshots p SET execution_mode = CASE WHEN EXISTS (
    SELECT 1 FROM replay_sessions r WHERE r.account_id = p.account_id
) THEN 'REPLAY' ELSE 'MARKET_DATA' END, captured_at = created_at, valuation_status = 'available';

ALTER TABLE portfolio_snapshots
    ALTER COLUMN captured_at SET NOT NULL,
    ALTER COLUMN execution_mode SET NOT NULL,
    ALTER COLUMN valuation_status SET NOT NULL,
    ADD CHECK (event_id IS NOT NULL OR equity IS NOT NULL),
    ADD CHECK ((valuation_status = 'available') = (equity IS NOT NULL));

CREATE UNIQUE INDEX portfolio_session_snapshot ON portfolio_snapshots (account_id, market_time) WHERE event_id IS NULL;
CREATE UNIQUE INDEX portfolio_event_snapshot ON portfolio_snapshots (event_id) WHERE event_id IS NOT NULL;
CREATE INDEX portfolio_snapshot_activity ON portfolio_snapshots (account_id, captured_at DESC);

CREATE INDEX paper_trades_account_market_date ON trades (account_id, market_data_timestamp, id);
CREATE UNIQUE INDEX orders_owned_id ON orders (account_id, id);
CREATE UNIQUE INDEX trades_owned_order_id ON trades (account_id, order_id, id);

CREATE TABLE trading_journals (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    order_id bigint NOT NULL,
    trade_id bigint,
    reason varchar(500),
    strategy varchar(100),
    expected_entry paper_amount CHECK (expected_entry > 0),
    expected_exit paper_amount CHECK (expected_exit > 0),
    stop_loss paper_amount CHECK (stop_loss > 0),
    target paper_amount CHECK (target > 0),
    actual_result varchar(500),
    plan_followed boolean,
    emotional_state varchar(120),
    notes varchar(3000),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (account_id, order_id) REFERENCES orders(account_id, id),
    FOREIGN KEY (account_id, order_id, trade_id) REFERENCES trades(account_id, order_id, id)
);
CREATE INDEX trading_journal_account ON trading_journals (account_id, id DESC);

CREATE TABLE chart_preferences (
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
    PRIMARY KEY (account_id, stock_id)
);

CREATE VIEW trade_outcomes AS SELECT id, account_id, order_id, stock_id, quantity,
    realized_pnl, net_value - realized_pnl AS removed_cost, market_data_timestamp, executed_at, execution_mode
FROM trades WHERE side = 'SELL';

CREATE VIEW benchmark_prices AS SELECT i.symbol, p.timestamp, p.close, p.data_source, p.price_adjustment
FROM market_index_prices p JOIN market_indices i ON i.id = p.index_id
WHERE p.candle_interval = '1d';

-- Schema reserved for a later consent-gated workflow. Phase 6 has no reader or writer.
CREATE TABLE behavioral_features (
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    observed_at timestamptz NOT NULL,
    feature_version integer NOT NULL CHECK (feature_version > 0),
    features jsonb NOT NULL CHECK (jsonb_typeof(features) = 'object'),
    PRIMARY KEY (account_id, observed_at, feature_version)
);

ALTER TABLE stock_prices ADD COLUMN available_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE market_index_prices ADD COLUMN available_at timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION stamp_market_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.open, NEW.high, NEW.low, NEW.close, NEW.volume, NEW.price_adjustment, NEW.data_source)
        IS DISTINCT FROM (OLD.open, OLD.high, OLD.low, OLD.close, OLD.volume, OLD.price_adjustment, OLD.data_source) THEN
        NEW.available_at := statement_timestamp();
    ELSE
        NEW.available_at := OLD.available_at;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER stock_price_revision BEFORE UPDATE ON stock_prices
    FOR EACH ROW EXECUTE FUNCTION stamp_market_revision();
CREATE TRIGGER market_index_price_revision BEFORE UPDATE ON market_index_prices
    FOR EACH ROW EXECUTE FUNCTION stamp_market_revision();

CREATE INDEX stock_prices_session_scan ON stock_prices (timestamp, stock_id) WHERE candle_interval='1d';
