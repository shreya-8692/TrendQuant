CREATE TABLE signal_lifecycle_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    signal_id bigint NOT NULL REFERENCES trading_signals(id),
    event_type text NOT NULL CHECK (event_type IN
        ('candidate_detected','confirmed','active','target_reached','stop_triggered','invalidated','expired')),
    observed_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (recorded_at >= observed_at),
    details jsonb NOT NULL DEFAULT '{}',
    UNIQUE (signal_id,event_type)
);

CREATE UNIQUE INDEX signal_lifecycle_terminal
    ON signal_lifecycle_events (signal_id)
    WHERE event_type IN ('target_reached','stop_triggered','invalidated','expired');

CREATE TRIGGER signal_lifecycle_immutable BEFORE UPDATE OR DELETE ON signal_lifecycle_events
FOR EACH ROW EXECUTE FUNCTION prevent_ml_result_rewrite();

CREATE FUNCTION start_signal_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.signal_type IN ('BUY','SELL','EXIT') THEN
        INSERT INTO signal_lifecycle_events (signal_id,event_type,observed_at)
        VALUES (NEW.id,'candidate_detected',NEW.generated_at),(NEW.id,'confirmed',NEW.generated_at);
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER signal_lifecycle_start AFTER INSERT ON trading_signals
FOR EACH ROW EXECUTE FUNCTION start_signal_lifecycle();

INSERT INTO signal_lifecycle_events (signal_id,event_type,observed_at)
SELECT s.id, event.type, s.generated_at
FROM trading_signals s
CROSS JOIN (VALUES ('candidate_detected'),('confirmed')) AS event(type)
WHERE s.signal_type IN ('BUY','SELL','EXIT');
