CREATE DOMAIN paper_amount AS numeric(32, 8)
    CHECK (VALUE <> 'NaN');

CREATE TABLE replay_sessions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL UNIQUE REFERENCES paper_accounts(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    market_time timestamptz NOT NULL,
    stopped_at timestamptz
);
CREATE UNIQUE INDEX one_active_replay ON replay_sessions ((true)) WHERE stopped_at IS NULL;

CREATE TABLE wallets (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL UNIQUE REFERENCES paper_accounts(id),
    available_balance paper_amount NOT NULL DEFAULT 0 CHECK (available_balance >= 0),
    reserved_balance paper_amount NOT NULL DEFAULT 0 CHECK (reserved_balance >= 0),
    currency char(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wallet_transactions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    wallet_id bigint NOT NULL REFERENCES wallets(id),
    transaction_type text NOT NULL CHECK (transaction_type IN ('DEPOSIT','WITHDRAWAL','RESERVE','RELEASE','PURCHASE','SALE','FEE')),
    amount paper_amount NOT NULL CHECK (amount <> 0),
    balance_before paper_amount NOT NULL CHECK (balance_before >= 0),
    balance_after paper_amount NOT NULL CHECK (balance_after >= 0),
    reserved_before paper_amount NOT NULL CHECK (reserved_before >= 0),
    reserved_after paper_amount NOT NULL CHECK (reserved_after >= 0),
    reference_id bigint,
    description text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (balance_after - balance_before = amount)
);
CREATE INDEX wallet_transactions_history ON wallet_transactions (wallet_id, id DESC);

CREATE TABLE orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    side text NOT NULL CHECK (side IN ('BUY','SELL')),
    order_type text NOT NULL CHECK (order_type IN ('MARKET','LIMIT','STOP_LOSS','STOP_LIMIT')),
    quantity integer NOT NULL CHECK (quantity > 0),
    filled_quantity integer NOT NULL DEFAULT 0,
    limit_price paper_amount CHECK (limit_price > 0),
    trigger_price paper_amount CHECK (trigger_price > 0),
    average_execution_price paper_amount CHECK (average_execution_price > 0),
    reserved_amount paper_amount NOT NULL DEFAULT 0 CHECK (reserved_amount >= 0),
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','TRIGGERED','EXECUTED','CANCELLED','REJECTED','EXPIRED')),
    rejection_reason text,
    idempotency_key text NOT NULL,
    eligible_after timestamptz NOT NULL,
    last_observation timestamptz,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    executed_at timestamptz,
    UNIQUE (account_id, idempotency_key),
    UNIQUE (id, account_id, stock_id),
    CHECK ((limit_price IS NOT NULL) = (order_type IN ('LIMIT','STOP_LIMIT'))),
    CHECK ((trigger_price IS NOT NULL) = (order_type IN ('STOP_LIMIT','STOP_LOSS'))),
    CHECK (trigger_price IS NULL OR (side = 'SELL' AND (limit_price IS NULL OR limit_price <= trigger_price))),
    CHECK ((status = 'EXECUTED' AND filled_quantity = quantity AND executed_at IS NOT NULL AND average_execution_price IS NOT NULL)
        OR (status <> 'EXECUTED' AND filled_quantity = 0 AND executed_at IS NULL AND average_execution_price IS NULL)),
    CHECK (reserved_amount = 0 OR (side = 'BUY' AND status = 'PENDING'))
);
CREATE INDEX paper_orders_history ON orders (account_id, id DESC);
CREATE INDEX paper_orders_pending ON orders (account_id, id) WHERE status IN ('PENDING','TRIGGERED');

CREATE TABLE trades (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id bigint NOT NULL UNIQUE,
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    side text NOT NULL CHECK (side IN ('BUY','SELL')),
    quantity integer NOT NULL CHECK (quantity > 0),
    execution_price paper_amount NOT NULL CHECK (execution_price > 0),
    gross_value paper_amount NOT NULL CHECK (gross_value = execution_price * quantity),
    fees paper_amount NOT NULL CHECK (fees >= 0),
    net_value paper_amount NOT NULL CHECK (net_value = gross_value + CASE side WHEN 'BUY' THEN fees ELSE -fees END),
    realized_pnl paper_amount,
    market_data_timestamp timestamptz NOT NULL,
    market_source text NOT NULL,
    execution_mode text NOT NULL CHECK (execution_mode IN ('MARKET_DATA','REPLAY')),
    slippage_bps integer NOT NULL DEFAULT 0 CHECK (slippage_bps >= 0),
    executed_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (order_id, account_id, stock_id) REFERENCES orders(id, account_id, stock_id),
    CHECK ((realized_pnl IS NULL) = (side = 'BUY'))
);
CREATE INDEX paper_trades_history ON trades (account_id, id DESC);

CREATE TABLE holdings (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    quantity bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    reserved_quantity bigint NOT NULL DEFAULT 0 CHECK (reserved_quantity BETWEEN 0 AND quantity),
    average_purchase_price paper_amount NOT NULL DEFAULT 0 CHECK (average_purchase_price >= 0),
    total_invested_amount paper_amount NOT NULL DEFAULT 0 CHECK (total_invested_amount >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, stock_id),
    CHECK (quantity > 0 OR total_invested_amount = 0)
);

CREATE TABLE trading_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    event_type text NOT NULL,
    reference_id bigint,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz
);
CREATE INDEX trading_events_history ON trading_events (account_id, id DESC);

CREATE TABLE paper_requests (
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    idempotency_key text NOT NULL,
    fingerprint text NOT NULL,
    response jsonb NOT NULL,
    PRIMARY KEY (account_id, idempotency_key)
);

CREATE TABLE portfolio_snapshots (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    market_time timestamptz NOT NULL,
    equity paper_amount NOT NULL,
    cash paper_amount NOT NULL,
    holdings_value paper_amount NOT NULL,
    realized_pnl paper_amount NOT NULL,
    unrealized_pnl paper_amount NOT NULL,
    net_contributions paper_amount NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, market_time),
    CHECK (equity = cash + holdings_value)
);

CREATE FUNCTION check_paper_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status = OLD.status
        OR (OLD.status = 'PENDING' AND NEW.status IN ('TRIGGERED','EXECUTED','CANCELLED','REJECTED','EXPIRED'))
        OR (OLD.status = 'TRIGGERED' AND NEW.status IN ('EXECUTED','CANCELLED','REJECTED','EXPIRED')) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Invalid paper order status transition' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER paper_order_transition BEFORE UPDATE OF status ON orders
FOR EACH ROW EXECUTE FUNCTION check_paper_order_transition();
