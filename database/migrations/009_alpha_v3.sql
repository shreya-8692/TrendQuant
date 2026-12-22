ALTER TABLE ml_models DROP CONSTRAINT ml_models_architecture_check;
ALTER TABLE ml_models ADD CHECK (architecture IN ('cnn', 'lstm', 'cnn-lstm', 'gru', 'alpha-v3'));

ALTER TABLE ml_models DROP CONSTRAINT ml_models_task_check;
ALTER TABLE ml_models ADD CHECK (task IN ('pattern', 'forecast', 'meta-label'));
