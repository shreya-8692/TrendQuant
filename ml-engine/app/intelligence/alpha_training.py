"""Local candidate meta-labeling, calibration and purged walk-forward comparisons."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import joblib
import numpy as np
import torch
from scipy.special import expit
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.utils.class_weight import compute_sample_weight
from torch import nn
from xgboost import XGBClassifier

from .alpha_events import ALPHA_ROOT, SPLITS, load_events, partitions
from .alpha_selection import calibrated, calibration, compare_policy, historical_rows, trade_stats
from .alpha_strategies import FIELDS, HORIZON, INTERVAL, SEQUENCE_FIELDS, VERSION
from .data import clock, digest, iso
from .models import DirectionLSTM, seed_everything
from .registry import file_hash, metrics, save_registration

TABULAR = ("Logistic Regression", "Random Forest", "XGBoost")
NEURAL = "CNN-LSTM"
ENSEMBLE = "Ensemble"
NEURAL_WIDTH = 16
NEURAL_FIELDS = len(SEQUENCE_FIELDS) + len(FIELDS) - FIELDS.index("direction")


def neural_model():
    return DirectionLSTM(NEURAL_FIELDS, width=NEURAL_WIDTH, hybrid=True, horizons=1)


def neural_inputs(features, sequence):
    setup = features[:, FIELDS.index("direction"):]
    return np.concatenate((sequence, np.broadcast_to(setup[:, None, :], (*sequence.shape[:2], setup.shape[1]))), axis=2)


def neural_scores(model, sequence, normalization):
    values = np.clip((sequence - normalization["mean"]) / normalization["scale"], -8, 8).astype(np.float32)
    parts = []
    with torch.inference_mode():
        for batch in torch.from_numpy(values).split(256):
            parts.append(model(batch)[:, 0, 0].numpy())
    return expit(np.concatenate(parts)).astype(float)


def fit_neural(sequence, labels, training, validation, seed, epochs):
    seed_everything(seed, threads=2)
    scaler = StandardScaler().fit(sequence[training].reshape(-1, sequence.shape[-1]))
    normalized = np.clip((sequence - scaler.mean_) / scaler.scale_, -8, 8).astype(np.float32)
    features = torch.from_numpy(normalized)
    target = torch.from_numpy(labels.astype(np.float32))
    weight = (len(training) - labels[training].sum()) / labels[training].sum()
    loss = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(float(weight)))
    model = neural_model()
    optimizer = torch.optim.AdamW(model.parameters(), lr=.001)
    random = np.random.default_rng(seed)
    best, best_loss, history = None, float("inf"), []
    for _ in range(epochs):
        model.train()
        for batch in np.array_split(random.permutation(training), (len(training) + 127) // 128):
            optimizer.zero_grad(set_to_none=True)
            error = loss(model(features[batch])[:, 0, 0], target[batch])
            error.backward()
            optimizer.step()
        model.eval()
        with torch.inference_mode():
            observed = torch.cat([model(value)[:, 0, 0] for value in features[validation].split(256)])
            validation_loss = float(nn.functional.binary_cross_entropy_with_logits(observed, target[validation]))
        history.append(validation_loss)
        if validation_loss < best_loss:
            best = {key: value.clone() for key, value in model.state_dict().items()}
            best_loss = validation_loss
    model.load_state_dict(best)
    return model.eval(), {"mean": scaler.mean_.tolist(), "scale": scaler.scale_.tolist()}, history


def measure(events, features, sequence, splits, seed, epochs):
    indices = [np.flatnonzero(splits == index) for index in range(4)]
    labels = np.array([int(row["success"]) for row in events])
    train, validation, calibrate, _ = indices
    if any(len(rows) < 60 or len(np.unique(labels[rows])) != 2 for rows in indices):
        raise ValueError("Insufficient purged events or outcome classes for all four periods.")
    estimators = dict(zip(TABULAR, (
        make_pipeline(StandardScaler(), LogisticRegression(class_weight="balanced", C=.35, max_iter=600)),
        RandomForestClassifier(n_estimators=200, max_depth=6, min_samples_leaf=18, n_jobs=2,
                               class_weight="balanced_subsample", random_state=seed),
        XGBClassifier(n_estimators=180, learning_rate=.035, max_depth=3, min_child_weight=10, subsample=.8,
                      colsample_bytree=.85, reg_lambda=4, n_jobs=2, random_state=seed, tree_method="hist"),
    ), strict=True))
    scalers, probabilities, reports, trades = {}, {}, {}, {}

    def evaluate(name, scores):
        scalers[name] = calibration(scores[calibrate], labels[calibrate])
        probabilities[name] = calibrated(scores, scalers[name])
        reports[name], trades[name] = compare_policy(events, probabilities[name], labels, indices,
                                                      valid_calibration=scalers[name][0] > 0)

    for name, model in estimators.items():
        kwargs = {"sample_weight": compute_sample_weight("balanced", labels[train])} if name == "XGBoost" else {}
        model.fit(features[train], labels[train], **kwargs)
        evaluate(name, model.predict_proba(features)[:, 1])

    normalize_sequence = neural_inputs(features, sequence)
    net, normalization, losses = fit_neural(normalize_sequence, labels, train, validation, seed, epochs)
    neural_raw = neural_scores(net, normalize_sequence, normalization)
    evaluate(NEURAL, neural_raw)
    tabular = min(TABULAR, key=lambda name: reports[name]["metrics"]["validation"]["logLoss"])
    evaluate(ENSEMBLE, (probabilities[tabular] + probabilities[NEURAL]) / 2)
    chosen = tabular
    for name in (NEURAL, ENSEMBLE):
        current = reports[chosen]["metrics"]["validation"]
        proposed = reports[name]["metrics"]["validation"]
        previous_trade = reports[chosen]["trades"]["validation"]["meanNetReturn"]
        proposed_trade = reports[name]["trades"]["validation"]["meanNetReturn"]
        if (proposed["logLoss"] < current["logLoss"] and proposed["brier"] < current["brier"] and
                proposed_trade is not None and (previous_trade is None or proposed_trade > previous_trade)):
            chosen = name
    return {"models": estimators, "network": net, "networkNormalization": normalization, "networkValidationLoss": losses,
            "calibrators": scalers, "probabilities": probabilities, "reports": reports, "trades": trades,
            "selected": chosen, "ensembleTabular": tabular, "indices": indices}


def train_alpha(db, dataset, *, seed=7, epochs=8):
    config, events, features, sequences, splits = load_events(dataset)
    options = {"seed": seed, "epochs": epochs, "walkForward": 2, "architecture": VERSION}
    dataset_hash = file_hash(Path(dataset))
    identifier = f"alpha-v3-{INTERVAL}-{digest([dataset_hash, options])[:20]}"
    directory = ALPHA_ROOT / "models" / identifier
    if metrics(db, identifier) is not None:
        return {"model": identifier, "report": str(directory / "evaluation.json"), "existing": True}

    finished = measure(events, features, sequences, splits, seed, epochs)
    generated_at = clock().isoformat()
    selected_name = finished["selected"]
    test = finished["indices"][-1]
    chosen_report = finished["reports"][selected_name]
    held_out = [i for i in test if events[i]["symbol"] in config["holdoutSymbols"]]
    walk = []
    historical = []
    dates = np.unique([row["chartTime"] for row in events])
    for end in np.quantile(dates, (.56, .72), method="nearest"):
        fold_splits, boundaries = partitions(events, (.52, .67, .82), before=end, holdout=config["holdoutSymbols"])
        fold = measure(events, features, sequences, fold_splits, seed, epochs)
        name = fold["selected"]
        report = fold["reports"][name]
        fold_test = fold["indices"][-1]
        rules = fold["trades"][name]
        rows = historical_rows(events, rules, fold["probabilities"][name], identifier, generated_at,
                               retrospective=config["retrospective"])
        walk.append({"boundaries": boundaries, "trainedThrough": iso(max(events[i]["labelAvailable"] for i in fold["indices"][2])),
                     "windowEnd": iso(end), "selected": name, "tested": len(fold_test), "models": fold["reports"],
                     "coveredSignals": len(rows)})
        if report["admitted"] and not config["retrospective"]:
            historical.extend(row for row in rows if row["dataCutoff"] <= row["decisionAt"] and
                              row["forecast"]["direction"] in report["admittedDirections"])

    reasons = list(chosen_report["reasons"])
    if config["retrospective"]:
        reasons.append("The dataset uses retrospective release times. Current paper signals require verified as-known coverage.")
    if not all(fold["models"][fold["selected"]]["admitted"] for fold in walk):
        reasons.append("The selected policy did not qualify in both purged walk-forward folds.")
    eligible = not reasons
    historical = [row for row in historical if eligible]
    report = {"id": identifier, "dataset": config, "configuration": options, "selected": selected_name, "generatedAt": generated_at,
              "ensembleTabular": finished["ensembleTabular"], "models": finished["reports"], "walkForward": walk,
              "networkValidationLoss": finished["networkValidationLoss"], "eligible": eligible, "reasons": reasons,
              "testHoldoutEvents": len(held_out), "testHoldoutCandidates": trade_stats(events, held_out),
              "candidateCoverage": len(finished["trades"][selected_name]), "historicalSignals": len(historical)}
    selected_rows = set(finished["trades"][selected_name])
    test_archive = [{**events[i], "probability": float(finished["probabilities"][selected_name][i]), "selectedByThreshold": i in selected_rows}
                    for i in test]

    directory.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=directory.parent) as working:
        stage = Path(working)
        joblib.dump(finished["models"], stage / "tabular.joblib", compress=3)
        torch.save(finished["network"].state_dict(), stage / "network.pt")
        (stage / "evaluation.json").write_text(json.dumps(report, indent=2, allow_nan=False))
        (stage / "test-events.json").write_text(json.dumps(test_archive, indent=2, allow_nan=False))
        (stage / "historical.json").write_text(json.dumps(historical, separators=(",", ":"), allow_nan=False))
        metadata = {"id": identifier, "featureVersion": VERSION, "datasetVersion": config["version"], "architecture": "alpha-v3",
                    "task": "meta-label", "sequenceLength": config["sequence"], "interval": INTERVAL, "horizon": HORIZON,
                    "trainedAt": generated_at, "inputCutoff": config["inputCutoff"], "retrospective": config["retrospective"],
                    "features": list(FIELDS), "sequenceFeatures": list(SEQUENCE_FIELDS), "model": selected_name,
                    "validationStatus": "signal_eligible" if eligible else "research_only", "reasons": reasons,
                    "selectionScore": chosen_report["metrics"]["validation"]["rocAuc"], "policy": chosen_report,
                    "networkNormalization": finished["networkNormalization"], "calibrators": finished["calibrators"],
                    "ensembleTabular": finished["ensembleTabular"],
                    "developmentPeriodEndsAt": iso(max(events[i]["labelAvailable"] for i in finished["indices"][2])),
                    "checksums": {name: file_hash(stage / name) for name in ("tabular.joblib", "network.pt", "historical.json")}}
        (stage / "model.json").write_text(json.dumps(metadata, indent=2, allow_nan=False))
        with db.transaction():
            db.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (identifier,))
            if metrics(db, identifier) is None:
                if not directory.exists():
                    os.rename(stage, directory)
                elif json.loads((directory / "model.json").read_text()) != metadata:
                    raise ValueError("An unregistered artifact already exists for this training run.")
                save_registration(db, metadata, config, options, {"validation": chosen_report["metrics"]["validation"],
                    "test": chosen_report["metrics"]["test"], "walk_forward": {"folds": walk}, "backtest": chosen_report})
    return {"model": identifier, "report": str(directory / "evaluation.json"), "eligible": eligible, "selected": selected_name}
