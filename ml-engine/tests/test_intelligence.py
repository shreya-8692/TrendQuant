import os
import unittest
import uuid
from importlib.util import find_spec
from pathlib import Path
from unittest.mock import patch

import numpy as np
from psycopg import errors, sql
from psycopg.types.json import Jsonb

from app.intelligence.data import KNOWN_SOURCE, ROOT
from app.intelligence.dataset import load_dataset
from app.intelligence.inference import forecast_output, forward, history, record, search_models
from app.intelligence.outcomes import observe_outcomes
from app.intelligence.registry import models, save_registration
from app.market.repository import connect


class ForecastRegistryTest(unittest.TestCase):
    @unittest.skipUnless(os.getenv("TEST_DATABASE_URL") and os.getenv("TEST_TRENDQUANT_ARTIFACT_DATASET") and
                         all(find_spec(name) for name in ("torch", "scipy")), "Set the local registry and genuine test dataset.")
    def test_genuine_held_out_windows_through_registered_weights(self):
        from scipy.special import expit

        configuration, dataset = load_dataset(Path(os.environ["TEST_TRENDQUANT_ARTIFACT_DATASET"]))
        examples = np.flatnonzero(dataset["splits"] == 3)[:16]
        self.assertEqual(len(examples), 16)
        with connect(os.environ["TEST_DATABASE_URL"]) as db:
            compatible = [item for item in models(db, configuration["interval"]) if item["datasetVersion"] == configuration["version"]]

        for architecture in ("cnn", "lstm", "cnn-lstm"):
            with self.subTest(architecture=architecture):
                candidates = [item for item in compatible if item["architecture"] == architecture]
                self.assertTrue(candidates, architecture)
                metadata = max(candidates, key=lambda item: item["selectionScore"])
                columns = [configuration["feature_order"].index(column) for column in metadata["features"]]
                norm = metadata["normalization"]
                outputs = []
                for example in examples:
                    end = dataset["row"][example]
                    window = dataset["features"][end - metadata["sequenceLength"] + 1:end + 1, columns]
                    tensor = np.clip((window - norm["mean"]) / norm["scale"], -norm["clip"], norm["clip"]).astype(np.float32)
                    logits = forward(metadata, tensor)
                    self.assertTrue(np.isfinite(logits).all())
                    if architecture == "cnn":
                        self.assertEqual(logits.shape, (len(metadata["labels"]),))
                        outputs.append(expit(logits))
                    else:
                        result = forecast_output(metadata, None, 5, logits=logits)
                        self.assertTrue(result["calibrated"])
                        self.assertAlmostEqual(sum(result["probabilities"].values()), 1)
                        outputs.append(list(result["probabilities"].values()))
                self.assertTrue(np.any(np.ptp(outputs, axis=0) > .00001))

    @unittest.skipUnless(find_spec("scipy"), "Install the optional research dependencies for forecast inference.")
    def test_registered_horizon_can_be_selected_and_scored(self):
        validation = {"evaluated": True, "signalsEligible": False}
        forecast = {
            "id": "daily-hybrid", "task": "forecast", "selectionScore": .4, "labels": [1, 5],
            "temperatures": [None, 2.], "horizonValidation": {"5": validation},
            "signalThresholds": {"5": {"bullish": None}}, "retrospective": True,
            "featureVersion": "phase7.2", "datasetVersion": "test",
        }
        pattern = {"task": "pattern", "selectionScore": .3, "featureVersion": "phase7.2", "datasetVersion": "test"}
        with patch("app.intelligence.inference.models", return_value=[pattern, forecast]):
            selected = search_models(None, "1d", 5)
            self.assertEqual(selected, {"forecast": forecast, "pattern": pattern})
            self.assertEqual(search_models(None, "1d", 3), {"pattern": pattern})

        with patch("app.intelligence.inference.forward", return_value=np.array([[2., 0., 0.], [0., 0., 2.]])):
            result = forecast_output(selected["forecast"], None, 5)

        self.assertEqual(result["horizon"], 5)
        self.assertEqual(result["direction"], "bullish")
        self.assertTrue(result["calibrated"])
        self.assertTrue(result["evaluated"])
        self.assertFalse(result["validation"]["signalsEligible"])
        self.assertAlmostEqual(sum(result["probabilities"].values()), 1.)

    @unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "Set TEST_DATABASE_URL for PostgreSQL integration.")
    def test_forecast_retry_and_history_preserve_recorded_prediction(self):
        schema = sql.Identifier("tq_test_" + uuid.uuid4().hex)
        with connect(os.environ["TEST_DATABASE_URL"]) as db, db.transaction(force_rollback=True):
            db.execute(sql.SQL("CREATE SCHEMA {}").format(schema))
            db.execute(sql.SQL("SET LOCAL search_path TO {}").format(schema))
            for migration in sorted((ROOT / "database/migrations").glob("*.sql")):
                db.execute(migration.read_text())
            model = {"id": "test-forecast", "architecture": "lstm", "task": "forecast", "interval": "1d",
                     "validationStatus": "evaluated"}
            save_registration(db, model, {"version": "fixture", "feature_version": "fixture", "interval": "1d"}, {}, {})
            stock_id = db.execute("""
                INSERT INTO stocks (symbol,provider_symbol,company_name,exchange,sector,industry,currency)
                VALUES ('FIXTURE','FIXTURE.NS','Research fixture','NSE','Technology','Fixture','INR') RETURNING id
            """).fetchone()[0]
            candle = 1_740_000_000
            forecast = {"horizon": 5, "direction": "bullish", "probability": .6, "calibrated": True}
            result = {"patterns": [], "forecast": forecast, "signal": {"type": "NO_SIGNAL"}, "chartTime": candle,
                      "data": {}, "features": {}}

            first = record(db, stock_id, "1d", None, model, dict(result), candle, candle, None, 0.)
            revised = dict(result, forecast=dict(forecast, probability=.9))
            retry = record(db, stock_id, "1d", None, model, revised, candle, candle, None, 0.)
            saved = history(db, "predictions", "FIXTURE.NS", "1d", None, 10, None)

            self.assertEqual(retry["predictionId"], first["predictionId"])
            self.assertEqual(retry["generatedAt"], first["generatedAt"])
            self.assertEqual(len(saved["items"]), 1)
            self.assertEqual(saved["items"][0]["forecast"], forecast)
            self.assertEqual(saved["items"][0]["generatedAt"].isoformat(), first["generatedAt"])

    @unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "Set TEST_DATABASE_URL for PostgreSQL integration.")
    def test_recorded_signals_cannot_backdate_and_resolve_once_at_later_opens(self):
        schema = sql.Identifier("tq_test_" + uuid.uuid4().hex)
        with connect(os.environ["TEST_DATABASE_URL"]) as db, db.transaction(force_rollback=True):
            db.execute(sql.SQL("CREATE SCHEMA {}").format(schema))
            db.execute(sql.SQL("SET LOCAL search_path TO {}").format(schema))
            for migration in sorted((ROOT / "database/migrations").glob("*.sql")):
                db.execute(migration.read_text())
            stock = db.execute("""
                INSERT INTO stocks(symbol,provider_symbol,company_name,exchange,sector,industry,currency)
                VALUES ('FIXTURE','FIXTURE.NS','Research fixture','NSE','Technology','Fixture','INR') RETURNING id
            """).fetchone()[0]
            account = db.execute("INSERT INTO paper_accounts(account_key) VALUES ('development') RETURNING id").fetchone()[0]
            model = {"id": "fixture", "architecture": "lstm", "task": "forecast", "interval": "1d", "validationStatus": "evaluated"}
            save_registration(db, model, {"version": "fixture", "feature_version": "fixture", "interval": "1d"}, {}, {})
            prediction = db.execute("""
                INSERT INTO market_predictions(model_id,stock_id,interval,candle_time,data_cutoff,generated_at,horizon,direction,probability,calibrated,details)
                VALUES ('fixture',%s,'1d','2025-02-03T10:00Z','2025-02-03T10:01Z','2025-02-03T10:02Z',1,'bullish',.8,true,%s)
                RETURNING id
            """, (stock, Jsonb({"chartTime": 1738540800, "data": {"source": KNOWN_SOURCE, "priceAdjustment": "provider_ohlc"}}))).fetchone()[0]
            insert = """INSERT INTO trading_signals(prediction_id,account_id,signal_type,generated_at,details)
                        VALUES (%s,%s,'BUY',%s,%s) RETURNING id"""
            forecast = {"horizon": 1, "direction": "bullish", "probability": .8, "calibrated": True}
            candidate = Jsonb({"type": "BUY", "forecast": forecast})
            with self.assertRaises(errors.CheckViolation), db.transaction():
                db.execute(insert, (prediction, account, "2025-02-03T09:00Z", candidate))
            signal = db.execute(insert, (prediction, account, "2025-02-03T10:03Z", candidate)).fetchone()[0]
            fresh_check = {"chartTime": 1738540800, "data": {}, "features": {}, "patterns": [], "forecast": forecast,
                           "signal": {"type": "NO_SIGNAL", "reasons": ["The quote or candle fails freshness checks."]}}
            retry = record(db, stock, "1d", None, model, fresh_check, 1738576800, 1738576860, account, 0.)
            self.assertEqual(retry["predictionId"], prediction)
            self.assertEqual(retry["signal"]["type"], "NO_SIGNAL")
            db.execute("""
                INSERT INTO stock_prices(stock_id,timestamp,candle_interval,open,high,low,close,volume,price_adjustment,data_source,available_at)
                VALUES (%s,'2025-02-04','1d',100,101,99,100,100,'provider_ohlc',%s,'2025-02-04T12:00Z'),
                       (%s,'2025-02-05','1d',104,105,103,104,100,'provider_ohlc',%s,'2025-02-05T12:00Z')
            """, (stock, KNOWN_SOURCE, stock, KNOWN_SOURCE))
            self.assertEqual(observe_outcomes(db)["recorded"], 1)
            self.assertEqual(observe_outcomes(db)["recorded"], 0)
            outcome = history(db, "signals", "FIXTURE.NS", "1d", None, 10, account)["items"][0]
            self.assertEqual(outcome["type"], "BUY")
            self.assertLess(outcome["observedNetReturn"], .04)
            self.assertEqual(outcome["outcomeObservedAt"].isoformat(), "2025-02-05T03:45:00+00:00")
            with self.assertRaises(errors.CheckViolation), db.transaction():
                db.execute("UPDATE trading_signals SET signal_type='SELL' WHERE id=%s", (signal,))
