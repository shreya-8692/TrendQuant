CREATE FUNCTION check_signal_generation_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.generated_at < (SELECT generated_at FROM market_predictions WHERE id = NEW.prediction_id) THEN
        RAISE EXCEPTION 'A signal cannot precede its prediction' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER trading_signals_generation_time BEFORE INSERT ON trading_signals
FOR EACH ROW EXECUTE FUNCTION check_signal_generation_time();

CREATE FUNCTION check_signal_outcome_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.entry_observation <= (SELECT generated_at FROM trading_signals WHERE id = NEW.signal_id)
        OR NEW.recorded_at < NEW.exit_observation THEN
        RAISE EXCEPTION 'An outcome must use later observations' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER signal_outcomes_observation_time BEFORE INSERT ON signal_outcomes
FOR EACH ROW EXECUTE FUNCTION check_signal_outcome_time();
