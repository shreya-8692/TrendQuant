import unittest
from datetime import datetime, timezone
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
import pandas as pd
from pydantic import ValidationError

from app.intelligence.api import AnalysisRequest
from app.intelligence.data import DAILY_GAP_POLICY, align_benchmark, imported_schedule
from app.intelligence.dataset import build_samples, first_barrier, partition
from app.intelligence.scanning import historical_similarity
from app.intelligence.features import CORE, FEATURE_VERSION, GAP_FEATURE_VERSION, candle_features
from app.intelligence.inference import pattern_outputs, window_input
from app.intelligence.patterns import annotate
from app.intelligence.registry import ArtifactError, file_hash, load_model
from app.intelligence.signals import evaluate_signal


class CandleResearchTest(unittest.TestCase):
    def test_geometry_and_overlapping_weak_labels(self):
        prices = np.array([[12., 13., 9., 10.], [10., 13., 9., 11.], [9., 14., 8., 13.]])
        geometry = candle_features(pd.DataFrame(prices, columns=["open", "high", "low", "close"]))
        final = geometry.iloc[-1]
        self.assertAlmostEqual(final.relative_body, 4 / 6)
        self.assertAlmostEqual(final.upper_to_body, .25)
        self.assertAlmostEqual(final.gap, 9 / 11 - 1)
        self.assertEqual(annotate(prices), {"Morning Star": (0, None), "Outside Bar": (1, None)})
        prices[1] = [12., 13., 9., 10.]
        labels = annotate(prices)
        self.assertEqual(set(labels), {"Bullish Engulfing", "Outside Bar"})
        self.assertEqual(labels["Bullish Engulfing"][0], 1)

    def test_intraday_data_has_complete_exchange_bounds(self):
        start = datetime(2026, 1, 5, 3, 45, tzinfo=timezone.utc)
        end = start.replace(minute=50)
        self.assertTrue(imported_schedule("5m", start, end, start.date()))
        self.assertFalse(imported_schedule("5m", start.replace(minute=46), end, start.date()))
        self.assertFalse(imported_schedule("5m", start.replace(hour=12), end.replace(hour=12), start.date()))
        sunday = datetime(2026, 11, 8, tzinfo=timezone.utc)
        self.assertTrue(imported_schedule("1d", sunday, sunday.replace(hour=10, minute=5), sunday.date(), "NSE"))

    def test_benchmark_excludes_late_revisions_and_future_candle(self):
        bars = [{"time": 0, "storedAt": 36000, "close": 100},
                {"time": 86400, "storedAt": 160000, "close": 110},
                {"time": 172800, "storedAt": 210000, "close": 120}]
        values = align_benchmark([123000, 220000], bars, False, [130000, 150000])
        self.assertTrue(np.isnan(values[0]))
        self.assertAlmostEqual(values[1], .1)

    def test_sequences_wait_for_a_later_open_and_purge_overlaps(self):
        bars = [{"endTime": index * 100 + 90, "availableAt": index * 100 + 90,
                 "featureAvailableAt": index * 100 + 90, "time": index * 100,
                 "segment": 0, "openTime": index * 100, "open": 100 + index,
                 "high": 102 + index, "low": 99 + index, "close": 101 + index} for index in range(48)]
        features = np.ones((len(bars), len(CORE))) * .01
        bars[31]["featureAvailableAt"] = bars[32]["openTime"]
        first = build_samples(bars, features, 32)[0]
        self.assertEqual(first[0], 31)
        self.assertEqual(first[4], 3200)
        self.assertEqual(first[-2], 3300)
        self.assertEqual(first[-1][0], 3400)
        self.assertAlmostEqual(first[7][0], 134 / 133 - 1)
        rows = np.arange(600) * 86400.
        held_out = np.arange(600) % 7 == 0
        splits, _ = partition(rows, rows + 40 * 86400, rows, held_out)
        self.assertFalse(((splits >= 0) & (splits < 3) & held_out).any())
        self.assertTrue(((splits == 3) & held_out).any())
        for split in range(3):
            self.assertLess(max(rows[splits == split]) + 40 * 86400, min(rows[splits == split + 1]))

    def test_model_end_obeys_viewport_and_window_can_look_back(self):
        rows = [{"time": i, "segment": 0, "sessionDate": "2026-01-05"} for i in range(40)]
        features = pd.DataFrame({"body": np.arange(40, dtype=float)})
        model = {"sequenceLength": 32, "features": ["body"], "featureVersion": FEATURE_VERSION,
                 "normalization": {"mean": [10], "scale": [1], "clip": 100}}
        self.assertIsNone(window_input(rows, features, model, "2026-01-05", "2026-01-05", 0, 30))
        window, tensor = window_input(rows, features, model, "2026-01-05", "2026-01-05", 30, 32)
        self.assertEqual((window[0]["time"], window[-1]["time"], tensor.shape), (1, 32, (32, 1)))
        self.assertEqual(tensor[-1, 0], 22)
        self.assertIsNone(window_input(rows, features, dict(model, featureVersion="unknown"), "2026-01-05", "2026-01-05"))
        query = {"symbol": "TEST.NS", "exchange": "NSE", "interval": "1d",
                 "startDate": "2026-01-05", "endDate": "2026-01-06"}
        with self.assertRaises(ValidationError):
            AnalysisRequest.model_validate(dict(query, interval="2m"))
        with self.assertRaises(ValidationError):
            AnalysisRequest.model_validate(dict(query, startTime=1))
        self.assertEqual(AnalysisRequest.model_validate(dict(query, interval="1y")).interval, "1y")

    def test_gap_policy_accepts_one_missing_input_and_rejects_missing_targets(self):
        rows = [{"time": i * 100, "sessionDate": "2026-11-09", "segment": 0,
                 "sessionOrdinal": i + int(i >= 10), "missingSessions": ["2026-11-08"] if i == 10 else [],
                 "openTime": i * 100, "endTime": i * 100 + 80, "availableAt": i * 100 + 80,
                 "open": 100 + i, "high": 102 + i, "low": 99 + i, "close": 101 + i} for i in range(36)]
        fields = ["elapsed_market_sessions", "missing_market_sessions"]
        features = pd.DataFrame([(1 + len(bar["missingSessions"]), len(bar["missingSessions"])) for bar in rows], columns=fields)
        model = {"sequenceLength": 32, "features": fields, "featureVersion": GAP_FEATURE_VERSION, "gapPolicy": DAILY_GAP_POLICY,
                 "normalization": {"mean": [0, 0], "scale": [1, 1], "clip": 8}}
        options = ("2026-11-09", "2026-11-09", 3000, 3100)
        self.assertEqual(window_input(rows, features, model, *options)[1].shape, (32, 2))
        self.assertIsNone(window_input(rows, features, dict(model, gapPolicy=None), *options))
        values = np.full((len(rows), len(CORE)), .01)
        self.assertEqual(build_samples(rows, values, 32, horizons=(3,), gap_aware=True)[0][0], 31)
        for bar in rows[33:]:
            bar["sessionOrdinal"] += 1
        self.assertEqual(build_samples(rows, values, 32, horizons=(3,), gap_aware=True), [])
        for bar in rows[15:]:
            bar["sessionOrdinal"] += 1
        self.assertIsNone(window_input(rows, features, model, *options))


class SignalResearchTest(unittest.TestCase):
    def test_analogue_distribution_has_all_horizons_and_uses_recorded_availability(self):
        candles = [{"close": 100 + (i % 13) * .2, "segment": 0, "source": "fixture", "priceAdjustment": "provider_ohlc",
                    "time": i * 300, "endTime": (i + 1) * 300, "featureAvailableAt": (i + 1) * 300,
                    "featureStoredAt": (i + 1) * 300} for i in range(160)]
        result = historical_similarity(candles, 159, known_cutoff=160 * 300)
        self.assertGreater(len(result["matches"]), 0)
        self.assertEqual([row["horizon"] for row in result["observedOutcomes"]], [1, 3, 5, 10, 20])
        for row in result["observedOutcomes"]:
            self.assertAlmostEqual(sum(row["frequencies"].values()), 1.)
        self.assertEqual(historical_similarity(candles, 159, known_cutoff=1)["matches"], [])

    def test_triple_barriers_resolve_opening_gaps_and_omit_ambiguous_bar_order(self):
        self.assertEqual(first_barrier([(100, 107, 93, 101)], 100, .05), -1)
        self.assertEqual(first_barrier([(106, 107, 93, 101)], 100, .05), 2)
        self.assertEqual(first_barrier([(100, 104, 96, 101)], 100, .05), 1)
        self.assertEqual(first_barrier([(100, 104, 94, 101)], 100, .05), 0)

    def test_gates_disagreement_stale_data_confidence_and_long_only_reductions(self):
        base = {"calibrated": True, "probability": .9,
                "qualifiedThresholds": [{"threshold": .85, "downsideP10": -.05, "netExpectancy": .02}]}

        def decision(direction, *, holding=True, eligible=True, stale=False, minimum=.65, comparison=None, downside=-.05):
            other = {"bullish": .04, "bearish": .04, "sideways": .06}
            other[direction] = .9
            forecast = dict(base, direction=direction, probabilities=other,
                            qualifiedThresholds=[dict(base["qualifiedThresholds"][0], downsideP10=downside)])
            patterns = [{"name": "Hammer" if direction == "bullish" else "Shooting Star"}]
            return evaluate_signal(forecast, patterns, {"comparison": comparison or {}, "regime": 0},
                                   held=holding, eligible=eligible, stale=stale, minimum=minimum, price=100, volatility=.02)

        self.assertEqual(decision("bullish")["type"], "BUY")
        self.assertEqual(decision("bearish")["type"], "EXIT")
        self.assertEqual(decision("bearish", downside=-.02)["type"], "SELL")
        self.assertEqual(decision("sideways")["type"], "HOLD")
        self.assertEqual(decision("bearish", holding=False)["type"], "NO_SIGNAL")
        self.assertEqual(decision("bullish", eligible=False)["type"], "NO_SIGNAL")
        self.assertEqual(decision("bullish", stale=True)["type"], "NO_SIGNAL")
        self.assertEqual(decision("bullish", minimum=.9)["type"], "NO_SIGNAL")
        self.assertEqual(decision("bullish", comparison={"1w": {"trend": -.01}})["type"], "NO_SIGNAL")

    @unittest.skipUnless(find_spec("scipy") and find_spec("sklearn"), "Install the research requirements.")
    def test_calibration_and_replay_use_held_out_metrics_and_realizable_opens(self):
        from app.intelligence.evaluation import calibrated_probabilities, replay_signals, temperature_scale, trading_thresholds
        labels = np.tile(np.array([0, 1, 2] * 30), (4, 1)).T
        raw = np.full((len(labels), 4, 3), -2.)
        for index, row in enumerate(labels):
            raw[index, np.arange(4), row if index % 3 else (row + 1) % 3] = 3.
        temperature = temperature_scale(raw[:, 0], labels[:, 0])
        self.assertGreater(temperature, 1)
        calibrated = calibrated_probabilities(raw, [temperature] * 4)
        np.testing.assert_allclose(calibrated.sum(axis=-1), 1.)
        curve = trading_thresholds(labels, calibrated, np.full(labels.shape, np.nan))
        self.assertIsNone(curve["5"]["bullish"]["selected"])
        forecasts = np.tile([.05, .10, .85], (2, 4, 1))
        replay = replay_signals(forecasts, np.array([10., np.nan]), np.full((2, 4), 20.), np.full((2, 4), .02), 0, .65)
        self.assertEqual(replay["executedTrades"], 1)
        self.assertLess(replay["netReturn"], .02)

    @unittest.skipUnless(find_spec("scipy"), "Install the research requirements.")
    def test_model_labels_remain_multilabel_and_boundaries_are_evidence(self):
        t0 = 1740000000
        rows = [{"open": 12, "high": 13, "low": 9, "close": 10, "time": t0 + i * 60, "endTime": t0 + (i + 1) * 60}
                for i in range(3)]
        rows[-1].update(open=9, high=14, low=8, close=13)
        metadata = {"labels": ["Bullish Engulfing", "Outside Bar", "No Pattern"], "thresholds": [.5] * 3}
        with patch("app.intelligence.inference.forward", return_value=np.array([2., 2., 2.])):
            result, _ = pattern_outputs(metadata, None, rows)
        self.assertEqual({row["name"] for row in result}, {"Bullish Engulfing", "Outside Bar"})
        self.assertEqual(len({row["confirmationTime"] for row in result}), 1)


@unittest.skipUnless(find_spec("torch"), "Install the research requirements.")
class TorchResearchTest(unittest.TestCase):
    def test_windows_and_forward_shapes(self):
        import torch
        from torch.utils.data import DataLoader
        from app.intelligence.models import Windows, create_model, seed_everything

        seed_everything(7, 1)
        sequence, labels = next(iter(DataLoader(Windows(np.ones((80, 2), dtype=np.float32), np.array([31, 32]),
                 np.zeros((2, 3), dtype=np.float32), 32, np.arange(2)), batch_size=2)))
        self.assertEqual((tuple(sequence.shape), tuple(labels.shape)), ((2, 32, 2), (2, 3)))
        for architecture, target, shape in (("cnn", list(range(3)), (2, 3)),
                                            ("lstm", [1, 3, 5, 10], (2, 4, 3)),
                                            ("cnn-lstm", [1, 3, 5, 10], (2, 4, 3))):
            model = create_model(dict(architecture=architecture, features=["body", "atr"], labels=target, width=8, dropout=0))
            result = model(sequence)
            self.assertEqual(tuple(result.shape), shape)
            result.mean().backward()
            self.assertTrue(all(parameter.grad is not None for parameter in model.parameters()))

    def test_model_load_verifies_weights_only_artifact(self):
        import torch
        from app.intelligence.models import create_model

        metadata = {"id": "cnn-1d-01234567890123456789", "architecture": "cnn", "features": ["body"],
                    "labels": ["Doji"], "width": 8, "dropout": 0}
        with TemporaryDirectory() as directory, patch("app.intelligence.registry.ARTIFACTS", Path(directory)):
            weights = Path(directory) / "models" / metadata["id"] / "weights.pt"
            weights.parent.mkdir(parents=True)
            torch.save(create_model(metadata).state_dict(), weights)
            restored = load_model(dict(metadata, weightsSha256=file_hash(weights)))
            self.assertFalse(restored.training)
            with self.assertRaises(ArtifactError):
                load_model(dict(metadata, weightsSha256="incorrect"))
