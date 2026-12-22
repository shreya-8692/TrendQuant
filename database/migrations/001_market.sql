CREATE TABLE stocks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    symbol text NOT NULL,
    provider_symbol text NOT NULL UNIQUE,
    company_name text NOT NULL,
    exchange text NOT NULL,
    sector text NOT NULL,
    industry text NOT NULL,
    currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    is_active boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (exchange, symbol)
);

CREATE INDEX stocks_active_filters ON stocks (exchange, sector, symbol) WHERE is_active;

CREATE TABLE stock_prices (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stock_id bigint NOT NULL REFERENCES stocks(id),
    timestamp timestamptz NOT NULL,
    candle_interval text NOT NULL CHECK (candle_interval IN ('1d')),
    open numeric(20, 8) NOT NULL CHECK (open > 0 AND open <> 'NaN'),
    high numeric(20, 8) NOT NULL CHECK (high > 0 AND high <> 'NaN'),
    low numeric(20, 8) NOT NULL CHECK (low > 0 AND low <> 'NaN'),
    close numeric(20, 8) NOT NULL CHECK (close > 0 AND close <> 'NaN'),
    volume bigint NOT NULL CHECK (volume >= 0),
    price_adjustment text NOT NULL CHECK (price_adjustment IN ('provider_ohlc', 'corporate_action_adjusted')),
    data_source text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (low <= least(open, close) AND high >= greatest(open, close)),
    UNIQUE (stock_id, candle_interval, timestamp)
);

CREATE TABLE stock_quotes (
    stock_id bigint PRIMARY KEY REFERENCES stocks(id),
    last_price numeric(20, 8) NOT NULL CHECK (last_price > 0 AND last_price <> 'NaN'),
    previous_close numeric(20, 8) CHECK (previous_close > 0 AND previous_close <> 'NaN'),
    previous_timestamp timestamptz,
    price_change numeric(20, 8),
    change_percent numeric(30, 8),
    volume bigint NOT NULL CHECK (volume >= 0),
    quote_timestamp timestamptz NOT NULL,
    fetched_at timestamptz NOT NULL,
    data_source text NOT NULL,
    CHECK (previous_timestamp < quote_timestamp),
    CHECK ((previous_close IS NULL) = (previous_timestamp IS NULL))
);

CREATE INDEX stock_quotes_session ON stock_quotes (quote_timestamp DESC, previous_timestamp, data_source);

CREATE TABLE market_indices (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    symbol text NOT NULL UNIQUE,
    provider_symbol text NOT NULL UNIQUE,
    index_name text NOT NULL,
    exchange text NOT NULL,
    latest_value numeric(20, 8) CHECK (latest_value > 0 AND latest_value <> 'NaN'),
    previous_close numeric(20, 8) CHECK (previous_close > 0 AND previous_close <> 'NaN'),
    change_percent numeric(30, 8),
    quote_timestamp timestamptz,
    fetched_at timestamptz,
    data_source text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE market_index_prices (
    LIKE stock_prices INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING IDENTITY,
    PRIMARY KEY (id)
);

ALTER TABLE market_index_prices RENAME COLUMN stock_id TO index_id;
ALTER TABLE market_index_prices ADD FOREIGN KEY (index_id) REFERENCES market_indices(id);
ALTER TABLE market_index_prices ADD UNIQUE (index_id, candle_interval, timestamp);

CREATE TABLE market_sync_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sync_type text NOT NULL CHECK (sync_type IN ('backfill', 'quotes', 'indices', 'incremental')),
    status text NOT NULL CHECK (status IN ('running', 'success', 'partial', 'failed')),
    records_processed integer NOT NULL DEFAULT 0 CHECK (records_processed >= 0),
    error_message text,
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    CHECK (completed_at >= started_at)
);

CREATE INDEX market_sync_logs_recent ON market_sync_logs (started_at DESC);
