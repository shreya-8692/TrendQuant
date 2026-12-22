CREATE TABLE ml_imported_candles (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stock_id bigint NOT NULL REFERENCES stocks(id),
    candle_interval text NOT NULL CHECK (candle_interval IN
        ('1m','3m','5m','10m','15m','30m','45m','1h','2h','4h','1d','2d','3d','1w','2w','1mo','3mo','6mo','1y')),
    timestamp timestamptz NOT NULL,
    end_at timestamptz NOT NULL CHECK (end_at > timestamp),
    available_at timestamptz NOT NULL CHECK (available_at >= end_at),
    session_date date NOT NULL,
    open numeric(20,8) NOT NULL CHECK (open>0 AND open<'Infinity'),
    high numeric(20,8) NOT NULL CHECK (high>0 AND high<'Infinity'),
    low numeric(20,8) NOT NULL CHECK (low>0 AND low<'Infinity'),
    close numeric(20,8) NOT NULL CHECK (close>0 AND close<'Infinity'),
    volume bigint NOT NULL CHECK (volume>=0),
    source text NOT NULL CHECK (length(trim(source)) BETWEEN 1 AND 120),
    price_adjustment text NOT NULL CHECK (price_adjustment IN ('provider_ohlc','corporate_action_adjusted')),
    imported_at timestamptz NOT NULL DEFAULT now(),
    CHECK (low <= least(open,close) AND high >= greatest(open,close)),
    UNIQUE(stock_id,candle_interval,timestamp)
);

CREATE TABLE ml_training_runs (
    id text PRIMARY KEY,
    dataset_version text NOT NULL,
    feature_version text NOT NULL,
    interval text NOT NULL,
    training_config jsonb NOT NULL,
    dataset_summary jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ml_models (
    id text PRIMARY KEY,
    run_id text NOT NULL REFERENCES ml_training_runs(id),
    architecture text NOT NULL CHECK (architecture IN ('cnn','lstm','cnn-lstm')),
    task text NOT NULL CHECK (task IN ('pattern','forecast')),
    interval text NOT NULL,
    model_metadata jsonb NOT NULL,
    validation_status text NOT NULL CHECK (validation_status IN ('research_only','evaluated','signal_eligible')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ml_models_scope ON ml_models (interval,task,created_at DESC);

CREATE TABLE ml_model_metrics (
    model_id text NOT NULL REFERENCES ml_models(id),
    split text NOT NULL CHECK (split IN ('validation','test','walk_forward','backtest')),
    metrics jsonb NOT NULL,
    PRIMARY KEY (model_id,split)
);

CREATE TABLE pattern_annotations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stock_id bigint NOT NULL REFERENCES stocks(id),
    interval text NOT NULL,
    candle_time timestamptz NOT NULL,
    labels text[] NOT NULL,
    archived_ohlcv jsonb NOT NULL,
    source text NOT NULL CHECK (source IN ('weak_rule','independent_review')),
    reviewer text NOT NULL,
    dataset_version text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(stock_id,interval,candle_time,source,reviewer,dataset_version)
);
CREATE INDEX ml_annotations_stock_time ON pattern_annotations (stock_id,interval,candle_time DESC);

CREATE TABLE detected_patterns (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    model_id text NOT NULL REFERENCES ml_models(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    interval text NOT NULL,
    candle_time timestamptz NOT NULL,
    data_cutoff timestamptz NOT NULL,
    confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (confirmed_at >= data_cutoff),
    classification text NOT NULL,
    confidence real NOT NULL CHECK (confidence BETWEEN 0 AND 1),
    details jsonb NOT NULL,
    UNIQUE(model_id,stock_id,interval,candle_time,classification)
);
CREATE INDEX ml_patterns_history ON detected_patterns (stock_id,interval,candle_time DESC,id DESC);

CREATE TABLE market_predictions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    model_id text NOT NULL REFERENCES ml_models(id),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    interval text NOT NULL,
    candle_time timestamptz NOT NULL,
    data_cutoff timestamptz NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (generated_at >= data_cutoff),
    horizon integer NOT NULL CHECK (horizon IN (1,3,5,10)),
    direction text NOT NULL CHECK (direction IN ('bullish','bearish','sideways')),
    probability real NOT NULL CHECK (probability BETWEEN 0 AND 1),
    calibrated boolean NOT NULL,
    details jsonb NOT NULL,
    UNIQUE(model_id,stock_id,interval,candle_time,horizon)
);
CREATE INDEX ml_predictions_history ON market_predictions (stock_id,interval,candle_time DESC,id DESC);

CREATE TABLE trading_signals (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    prediction_id bigint NOT NULL REFERENCES market_predictions(id),
    account_id bigint NOT NULL REFERENCES paper_accounts(id),
    signal_type text NOT NULL CHECK (signal_type IN ('BUY','SELL','EXIT','HOLD','NO_SIGNAL')),
    generated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    details jsonb NOT NULL,
    UNIQUE(prediction_id,account_id)
);
CREATE INDEX ml_signals_scope ON trading_signals (account_id,id DESC);

CREATE TABLE signal_outcomes (
    signal_id bigint PRIMARY KEY REFERENCES trading_signals(id),
    entry_observation timestamptz NOT NULL,
    exit_observation timestamptz NOT NULL CHECK (exit_observation > entry_observation),
    net_return numeric(24,12) NOT NULL CHECK (net_return<'Infinity'),
    details jsonb NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION prevent_ml_result_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Historical intelligence records are append-only' USING ERRCODE='23514';
END
$$;

CREATE TRIGGER detected_patterns_immutable BEFORE UPDATE OR DELETE ON detected_patterns
FOR EACH ROW EXECUTE FUNCTION prevent_ml_result_rewrite();
CREATE TRIGGER market_predictions_immutable BEFORE UPDATE OR DELETE ON market_predictions
FOR EACH ROW EXECUTE FUNCTION prevent_ml_result_rewrite();
CREATE TRIGGER trading_signals_immutable BEFORE UPDATE OR DELETE ON trading_signals
FOR EACH ROW EXECUTE FUNCTION prevent_ml_result_rewrite();
CREATE TRIGGER signal_outcomes_immutable BEFORE UPDATE OR DELETE ON signal_outcomes
FOR EACH ROW EXECUTE FUNCTION prevent_ml_result_rewrite();
