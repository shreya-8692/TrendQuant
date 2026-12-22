ALTER TABLE market_predictions DROP CONSTRAINT market_predictions_horizon_check;
ALTER TABLE market_predictions ADD CHECK (horizon IN (1,3,5,10,20));

ALTER TABLE ml_models DROP CONSTRAINT ml_models_architecture_check;
ALTER TABLE ml_models ADD CHECK (architecture IN ('cnn','lstm','cnn-lstm','gru'));
