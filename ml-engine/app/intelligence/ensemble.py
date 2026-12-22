"""Evaluate an equal-weight blend against its strongest individual members."""
import json

import numpy as np
import torch
from scipy.special import softmax
from torch.utils.data import DataLoader

from .data import ARTIFACTS
from .dataset import SPLITS
from .evaluation import direction_metrics, temperature_scale
from .models import Windows
from .registry import load_model, models


def compare_ensemble(db, configuration, data, seed):
    members = {}
    for model in models(db, configuration["interval"]):
        if model["task"] != "forecast" or model["datasetVersion"] != configuration["version"]:
            continue
        architecture = model["architecture"]
        if architecture not in members or model["selectionScore"] > members[architecture]["selectionScore"]:
            members[architecture] = model
    if len(members) < 2:
        raise ValueError("Train at least two independent forecast architectures for this dataset.")
    splits = {name: np.flatnonzero(data["splits"] == SPLITS.index(name))
              for name in ("validation", "calibration", "test")}
    targets = {split: data["forecast"][indices] for split, indices in splits.items()}
    estimates = {split: {} for split in splits}
    for architecture, model in members.items():
        indices = [configuration["feature_order"].index(feature) for feature in model["features"]]
        values = data["features"][:, indices]
        norm = model["normalization"]
        features = np.clip((values - norm["mean"]) / norm["scale"], -norm["clip"], norm["clip"]).astype(np.float32)
        network = load_model(model)
        with torch.inference_mode():
            for split, rows in splits.items():
                loader = DataLoader(Windows(features, data["row"], data["forecast"], model["sequenceLength"], rows),
                                    batch_size=256)
                scores = np.concatenate([network(batch).numpy()[..., :3] for batch, _ in loader])
                estimates[split][architecture] = softmax(scores, axis=-1)
    comparison = ARTIFACTS / "baselines" / f"{configuration['version']}-{seed}" / "alpha-v2-predictions.npz"
    with np.load(comparison, allow_pickle=False) as archive:
        for name in ("randomForest", "xgboost"):
            for split in ("validation", "test"):
                key = f"{split}/{name}"
                if key in archive:
                    estimates[split][name] = archive[key]
    forest = estimates["validation"]
    def blend(split):
        # The candidate uses the common neural members across all splits. Trees are independent baselines.
        return np.mean([estimates[split][name] for name in members], axis=0)

    validation = direction_metrics(targets["validation"], blend("validation"))
    references = {name: direction_metrics(targets["validation"], prediction) for name, prediction in forest.items()}
    qualification = {}
    test = {}
    for index, horizon in enumerate(configuration["horizons"]):
        h = str(horizon)
        metric = validation[h]
        best_f1 = max(value[h]["macroF1"] for value in references.values())
        best_loss = min(value[h]["logLoss"] for value in references.values())
        accepted = metric["macroF1"] > best_f1 and metric["logLoss"] < best_loss
        qualification[h] = {"validated": accepted, "macroF1": metric["macroF1"], "bestIndividualMacroF1": best_f1,
                            "logLoss": metric["logLoss"], "bestIndividualLogLoss": best_loss}
        if accepted:
            calibration = np.log(np.maximum(blend("calibration")[:, index], 1e-12))
            temperature = temperature_scale(calibration, targets["calibration"][:, index])
            if temperature is not None:
                calibrated = blend("test")
                calibrated[:, index] = softmax(np.log(np.maximum(calibrated[:, index], 1e-12)) / temperature, axis=-1)
                test[h] = direction_metrics(targets["test"], calibrated)[h]
    report = {"dataset": configuration["version"], "models": {name: model["id"] for name, model in members.items()},
              "validation": qualification, "test": test}
    destination = ARTIFACTS / "ensembles" / f"{configuration['version']}-{seed}.json"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, indent=2, allow_nan=False))
    return {"path": str(destination), **report}
