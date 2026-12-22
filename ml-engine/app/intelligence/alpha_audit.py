"""Measure the original directional checkpoints on their genuine test windows."""
import json
from pathlib import Path

import numpy as np
import torch
from scipy.special import softmax

from .data import ARTIFACTS, DIRECTIONS, iso
from .dataset import load_dataset
from .registry import load_model
from .training import scale_features


def audit(dataset, identifier, horizon=5):
    config, data = load_dataset(Path(dataset))
    metadata = json.loads((ARTIFACTS / "models" / identifier / "model.json").read_text())
    if metadata["datasetVersion"] != config["version"] or metadata["interval"] != config["interval"]:
        raise ValueError("Use the checkpoint's original dataset and interval.")
    length = metadata["sequenceLength"]
    head = metadata["labels"].index(horizon)
    fields = [config["feature_order"].index(name) for name in metadata["features"]]
    values = data["features"][:, fields]
    rows = data["row"]
    labels = data["forecast"][:, head]
    train = np.flatnonzero(data["splits"] == 0)
    test = np.flatnonzero(data["splits"] == 3)
    scaler, training_normalization = scale_features(values, rows, train, length)
    norm = metadata["normalization"]
    serving_normalization = np.clip((values - norm["mean"]) / norm["scale"], -norm["clip"], norm["clip"]).astype(np.float32)
    model = load_model(metadata)

    def predict(indices):
        outputs = []
        with torch.inference_mode():
            for part in np.array_split(indices, max(1, (len(indices) + 255) // 256)):
                tensor = np.stack([serving_normalization[end-length+1:end+1] for end in rows[part]])
                outputs.append(model(torch.from_numpy(tensor)).numpy()[:, head, :3])
        logits = np.concatenate(outputs).astype(float)
        return softmax(logits, axis=1), softmax(logits / (metadata["temperatures"][head] or 1), axis=1)

    def counts(labels_here):
        return dict(zip(DIRECTIONS, map(int, np.bincount(labels_here, minlength=3)), strict=True))

    raw, probabilities = predict(test)
    _, train_probabilities = predict(train)
    examples = {}
    for direction, name in enumerate(DIRECTIONS):
        sample = int(np.flatnonzero(labels[test] == direction)[0])
        index = test[sample]
        examples[name] = {"stockIndex": int(data["stock"][index]), "time": iso(data["anchor"][index]),
                          "realizedReturn": float(data["returns"][index, head]),
                          "candleFeatures": dict(zip(metadata["features"], map(float, values[rows[index]]), strict=True)),
                          "normalizedFeatures": dict(zip(metadata["features"], map(float, serving_normalization[rows[index]]), strict=True)),
                          "probabilities": dict(zip(DIRECTIONS, map(float, probabilities[sample]), strict=True))}
    distinct = np.unique(probabilities, axis=0).shape[0]
    symbol_by_id = {int(row["stockId"]): name for name, row in config["symbols"].items()}
    stock_breakdown = {}
    for stock in np.unique(data["stock"][test]):
        member = data["stock"][test] == stock
        member_features = serving_normalization[rows[test[member]]]
        member_probabilities = probabilities[member]
        stock_breakdown[symbol_by_id[int(stock)]] = {
            "windows": int(member.sum()), "distinctProbabilityVectors": int(np.unique(member_probabilities, axis=0).shape[0]),
            "varyingDecisionFeatures": int((np.ptp(member_features, axis=0) > 1e-6).sum()),
            "labels": counts(labels[test[member]]), "predictions": counts(member_probabilities.argmax(axis=1)),
            "meanProbabilities": dict(zip(DIRECTIONS, map(float, member_probabilities.mean(axis=0)), strict=True)),
        }
    return {"checkpoint": identifier, "dataset": config["version"], "interval": config["interval"], "horizon": horizon,
            "inputShape": [1, length, len(fields)], "stockCount": int(np.unique(data["stock"][test]).size),
            "stocks": stock_breakdown,
            "temperature": metadata["temperatures"][head], "trainLabels": counts(labels[train]), "testLabels": counts(labels[test]),
            "testPredictions": counts(probabilities.argmax(axis=1)), "testDistinctProbabilities": distinct,
            "testDistinctRoundedProbabilityVectors": int(np.unique(np.round(probabilities, 3), axis=0).shape[0]),
            "testRawProbabilitySD": dict(zip(DIRECTIONS, map(float, raw.std(axis=0)), strict=True)),
            "testCalibratedProbabilitySD": dict(zip(DIRECTIONS, map(float, probabilities.std(axis=0)), strict=True)),
            "testMedianLead": float(np.median(np.sort(probabilities, axis=1)[:, -1] - np.sort(probabilities, axis=1)[:, -2])),
            "trainAccuracy": float((train_probabilities.argmax(axis=1) == labels[train]).mean()),
            "testAccuracy": float((probabilities.argmax(axis=1) == labels[test]).mean()),
            "majorityAccuracy": max(counts(labels[test]).values()) / len(test),
            "trainingNormalizationMatches": bool(np.allclose(scaler.mean_, norm["mean"]) and np.allclose(scaler.scale_, norm["scale"])),
            "maxNormalizedDifference": float(np.max(np.abs(training_normalization[rows[test]] - serving_normalization[rows[test]]))),
            "examples": examples}
