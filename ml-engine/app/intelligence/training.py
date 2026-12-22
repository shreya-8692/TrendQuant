"""Chronological CPU training, validation-led selection, held-out reporting."""
from __future__ import annotations

import json
import os
import uuid
from collections import defaultdict
from tempfile import NamedTemporaryFile

import joblib
import numpy as np
import torch
from scipy.special import expit, softmax
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import log_loss
from torch import nn
from torch.utils.data import DataLoader
from torch.utils.tensorboard import SummaryWriter

from .data import ARTIFACTS, DAILY_GAP_POLICY, clock, iso
from .dataset import GAP_GROUPS, SPLITS
from .evaluation import (calibrated_probabilities, direction_metrics, pattern_metrics, pattern_thresholds,
                         replay_signals, temperature_scale, trading_thresholds)
from .features import CORE, FEATURE_SETS, FEATURE_VERSION, GAP_FEATURE_VERSION, GAP_FEATURES, LEGACY_FEATURES
from .models import Windows, create_model, device_for, seed_everything
from .registry import file_hash, save_registration


def scale_features(values, ends, train, length):
    boundaries = np.zeros(len(values) + 1, dtype=int)
    np.add.at(boundaries, ends[train] - length + 1, 1)
    np.add.at(boundaries, ends[train] + 1, -1)
    mask = np.cumsum(boundaries)[:-1] > 0
    scaler = StandardScaler().fit(values[mask])
    return scaler, np.nan_to_num(np.clip(scaler.transform(values), -8, 8)).astype(np.float32)


def probabilities(model, loader, device):
    with torch.inference_mode():
        return np.concatenate([model(x.to(device)).cpu().numpy() for x, _ in loader])


def outcome_loss(prediction, actual):
    regression = nn.functional.smooth_l1_loss(prediction[..., 3:6], actual[..., 1:4] * 100)
    events = nn.functional.binary_cross_entropy_with_logits(prediction[..., 6:9], actual[..., 4:7])
    barrier = actual[..., 7].long()
    classification = nn.functional.cross_entropy(prediction[..., 9:12].flatten(0, 1), barrier.flatten(),
                                                   reduction="sum", ignore_index=-1) / (barrier >= 0).sum().clamp(min=1)
    return .1 * regression + .15 * events + .15 * classification


def fit(data, configuration, train, validation, metadata, args, device, writer=None, epochs=None):
    length = configuration["sequence_length"]
    selected = [configuration["feature_order"].index(key) for key in metadata["features"]]
    values = data["features"][:, selected]
    scaler, features = scale_features(values, data["row"], train, length)
    target = data["pattern"][:, metadata["labelIndices"]].astype(np.float32) if metadata["task"] == "pattern" else data["forecast"]
    outcomes = metadata.get("outcomeHeads", False)
    labels = np.concatenate((target[..., None], data["outcomes"]), axis=-1).astype(np.float32) if outcomes else target

    def loader(indices, shuffle=False):
        return DataLoader(Windows(features, data["row"], labels, length, indices), batch_size=args.batch_size,
                          shuffle=shuffle, generator=torch.Generator().manual_seed(args.seed), num_workers=0)

    training = loader(train, True)
    check = loader(validation)
    model = create_model(metadata).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate)
    schedule = torch.optim.lr_scheduler.ReduceLROnPlateau(optimizer, factor=.5, patience=1)
    if metadata["task"] == "pattern":
        positives = target[train].sum(axis=0)
        weights = np.clip((len(train) - positives) / np.maximum(positives, 1), .5, 12)
        objective = nn.BCEWithLogitsLoss(pos_weight=torch.tensor(weights, device=device, dtype=torch.float32))
        validation_loss = nn.BCEWithLogitsLoss()
    else:
        distributions = np.stack([np.bincount(target[train, i], minlength=3) for i in range(target.shape[1])])
        weights = np.clip(len(train) / (np.maximum(distributions, 1) * 3), .5, 4)
        objectives = [nn.CrossEntropyLoss(weight=torch.tensor(row, device=device, dtype=torch.float32)) for row in weights]
        def objective(prediction, actual):
            classes = actual[..., 0].long() if outcomes else actual
            direction = sum(loss(prediction[:, i, :3], classes[:, i]) for i, loss in enumerate(objectives)) / len(objectives)
            return direction + outcome_loss(prediction, actual) if outcomes else direction
        def validation_loss(prediction, actual):
            classes = actual[..., 0].long() if outcomes else actual
            return nn.functional.cross_entropy(prediction[..., :3].flatten(0, 1), classes.flatten())
    best = None
    score = np.inf
    wait = 0
    progress = []
    for epoch in range(epochs or args.epochs):
        model.train()
        train_total = 0
        for batch, y in training:
            batch, y = batch.to(device), y.to(device)
            optimizer.zero_grad(set_to_none=True)
            loss = objective(model(batch), y)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 3.0)
            optimizer.step()
            train_total += float(loss.detach().cpu()) * len(batch)
        model.eval()
        with torch.inference_mode():
            check_total = sum(float(validation_loss(model(x.to(device)), y.to(device)).cpu()) * len(x) for x, y in check)
        train_loss, val_loss = train_total / len(train), check_total / len(validation)
        improved = val_loss < score - .00001
        progress.append({"epoch": epoch+1, "trainLoss": train_loss, "validationLoss": val_loss,
                         "learningRate": optimizer.param_groups[0]["lr"], "checkpoint": improved})
        schedule.step(val_loss)
        if writer:
            writer.add_scalars("loss", {"train": train_loss, "validation": val_loss}, epoch + 1)
        if improved:
            best = {key: value.detach().cpu().clone() for key, value in model.state_dict().items()}
            score, wait = val_loss, 0
        else:
            wait += 1
            if wait >= args.patience:
                break
    if best is None:
        raise ValueError("Training did not produce a finite validation checkpoint.")
    model.load_state_dict(best)
    return model.eval(), scaler, target, loader, progress


def simple_baselines(data, configuration, train, evaluation, args):
    row = data["row"]
    vector = data["features"][row]
    selected = len(CORE)
    standard = [i for i, column in enumerate(configuration["feature_order"]) if column in FEATURE_SETS["standard"]]
    scaler = StandardScaler().fit(vector[train])
    matrix = scaler.transform(vector)
    outputs = {split: defaultdict(list) for split in evaluation}
    try:
        from xgboost import XGBClassifier
    except ImportError:
        XGBClassifier = None
    baseline_dir = ARTIFACTS / "baselines" / f"{configuration['version']}-{args.seed}"
    baseline_dir.mkdir(parents=True, exist_ok=True)
    (baseline_dir / "features.json").write_text(json.dumps({"features": configuration["feature_order"],
        "mean": scaler.mean_.tolist(), "scale": scaler.scale_.tolist()}))
    for index, horizon in enumerate(configuration["horizons"]):
        labels = data["forecast"][:, index]
        values = np.bincount(labels[train], minlength=3) + 1
        prevalence = values / values.sum()
        estimators = {
            "logistic": (LogisticRegression(max_iter=700, random_state=args.seed), matrix),
            "randomForest": (RandomForestClassifier(n_estimators=35, max_depth=8, min_samples_leaf=15,
                                                    n_jobs=args.threads, random_state=args.seed), matrix),
            "coreOnlyLogistic": (LogisticRegression(max_iter=700, random_state=args.seed), matrix[:, :selected]),
        }
        if len(standard) < matrix.shape[1]:
            estimators["standardLogistic"] = (LogisticRegression(max_iter=700, random_state=args.seed), matrix[:, standard])
        if XGBClassifier:
            estimators["xgboost"] = (XGBClassifier(n_estimators=48, max_depth=4, tree_method="hist",
                                                   n_jobs=args.threads, random_state=args.seed), matrix)
        for title, (estimator, features) in estimators.items():
            estimator.fit(features[train], labels[train])
            if title == "xgboost":
                estimator.save_model(baseline_dir / f"xgboost-{horizon}.json")
            elif title == "randomForest":
                joblib.dump(estimator, baseline_dir / f"random-forest-{horizon}.joblib", compress=2)
            for split, members in evaluation.items():
                prediction = np.full((len(members), 3), 1e-8)
                prediction[:, estimator.classes_] = estimator.predict_proba(features[members])
                prediction /= prediction.sum(axis=1, keepdims=True)
                outputs[split][title].append(prediction)
        for split, members in evaluation.items():
            outputs[split]["majority"].append(np.tile(prevalence, (len(members), 1)))
            vol = vector[members, CORE.index("volatility")]
            momentum = vector[members, CORE.index("trend_5")]
            exposed = np.where(momentum > vol, 2, np.where(momentum < -vol, 0, 1))
            strength = np.full((len(members), 3), .15)
            strength[np.arange(len(members)), exposed] = .70
            outputs[split]["trendRule"].append(strength)
            if "ema_spread" in configuration["feature_order"]:
                spread = vector[members, configuration["feature_order"].index("ema_spread")]
                crossover = np.where(spread > 0, 2, np.where(spread < 0, 0, 1))
                votes = np.full((len(members), 3), .15)
                votes[np.arange(len(members)), crossover] = .70
                outputs[split]["emaCrossover"].append(votes)
    return {split: {name: np.stack(series, axis=1) for name, series in value.items()} for split, value in outputs.items()}


def baseline_predictions(data, configuration, train, evaluation, args):
    directory = ARTIFACTS / "baselines" / f"{configuration['version']}-{args.seed}"
    archive = directory / "alpha-v2-predictions.npz"
    if archive.exists():
        with np.load(archive, allow_pickle=False) as stored:
            return {split: {key.split("/", 1)[1]: stored[key] for key in stored.files if key.startswith(split + "/")}
                    for split in evaluation}
    result = simple_baselines(data, configuration, train, evaluation, args)
    with NamedTemporaryFile(dir=directory, suffix=".npz") as temporary:
        np.savez_compressed(temporary, **{f"{split}/{key}": values for split, models in result.items()
                                       for key, values in models.items()})
        try:
            os.link(temporary.name, archive)
        except FileExistsError:
            pass
    return result


def outcome_metrics(actual, raw, splits, horizons):
    fields = ("expectedReturn", "expectedDownside", "futureVolatility", "continuation", "reversal", "breakout")
    validation = {}
    measured = {split: {} for split in ("validation", "test")}
    for index, horizon in enumerate(horizons):
        name = str(horizon)
        validation[name] = {}
        train = actual[splits["train"], index]
        for split in measured:
            values = actual[splits[split], index]
            logits = raw[split][:, index]
            predictions = np.column_stack((logits[:, 3] / 100, np.minimum(logits[:, 4], 0) / 100,
                                           np.maximum(logits[:, 5], 0) / 100, expit(logits[:, 6:9])))
            row = measured[split][name] = {}
            for column, field in enumerate(fields):
                truth = values[:, column]
                score = np.abs if column < 3 else np.square
                error = float(score(truth - predictions[:, column]).mean())
                baseline = float(score(truth - train[:, column].mean()).mean())
                row[field] = {"error": error, "baseline": baseline, "metric": "MAE" if column < 3 else "Brier"}
                if split == "validation":
                    validation[name][field] = error < baseline
            known = values[:, 6] >= 0
            calibration = actual[splits["calibration"], index, 6]
            usable = calibration >= 0
            temperature = temperature_scale(raw["calibration"][usable, index, 9:12], calibration[usable].astype(int))
            if known.any():
                labels = values[known, 6].astype(int)
                base = np.bincount(train[train[:, 6] >= 0, 6].astype(int), minlength=3) + 1
                scale = (temperature or 1) if split == "test" else 1
                error = float(log_loss(labels, softmax(logits[known, 9:12] / scale, axis=-1), labels=[0, 1, 2]))
                baseline = float(log_loss(labels, np.tile(base / base.sum(), (len(labels), 1)), labels=[0, 1, 2]))
                row["tripleBarrier"] = {"logLoss": error, "baseline": baseline, "evaluated": len(labels),
                                        "ambiguousOrUnavailable": int((~known).sum())}
                if split == "validation":
                    validation[name]["barrierTemperature"] = temperature if error < baseline else None
    return validation, measured


def test_breakdown(data, rows, probabilities, configuration):
    predicted = probabilities.argmax(axis=-1)
    correct = predicted == data["forecast"][rows]
    symbols = {value["stockId"]: name for name, value in configuration["symbols"].items()}
    ids = data["stock"][rows]
    regime = data["features"][data["row"][rows], configuration["feature_order"].index("trend_regime")]
    groups = {"bySymbol": {name: ids == key for key, name in symbols.items()},
              "byRegime": {name: regime == key for key, name in ((-1, "bearish"), (0, "sideways"), (1, "bullish"))}}
    return {kind: [{"id": label, "samples": int(mask.sum()),
                    "accuracy": dict(zip(map(str, configuration["horizons"]), correct[mask].mean(axis=0).tolist(), strict=True))}
                   for label, mask in members.items() if mask.any()] for kind, members in groups.items()}


def walk_forward(data, configuration, metadata, train, args, device):
    dates = np.unique(data["anchor"][train])
    geometry = ((.60,.80), (.80,1.0))[-args.walk_forward:] if args.walk_forward else ()
    reports = []
    for left, right in geometry:
        split = dates[int(len(dates) * left)]
        stop = dates[min(len(dates) - 1, int(len(dates) * right))]
        earlier = train[data["target"][train] < split]
        later = train[(data["start"][train] >= split) & (data["target"][train] < stop)]
        if min(len(earlier), len(later)) < 50:
            continue
        seed_everything(args.seed, args.threads)
        # The later fold is scoring input only. Fit for a fixed single epoch
        # and use a trailing, purged block from earlier history for monitoring.
        development_dates = np.unique(data["anchor"][earlier])
        tuning = development_dates[int(len(development_dates) * .86)]
        tune = earlier[data["start"][earlier] >= tuning]
        fit_rows = earlier[data["target"][earlier] < tuning]
        if min(len(tune), len(fit_rows)) < 20:
            continue
        fold_model = metadata
        if metadata["task"] == "pattern":
            train_support = data["pattern"][fit_rows].sum(axis=0)
            tune_support = data["pattern"][tune].sum(axis=0)
            selected = np.flatnonzero((train_support >= 10) & (train_support < len(fit_rows)) & (tune_support >= 3))
            if not selected.size:
                continue
            fold_model = dict(metadata, labelIndices=selected.tolist(), labels=[configuration["patterns"][i] for i in selected])
        model, _scaler, labels, loader, _trace = fit(data, configuration, fit_rows, tune, fold_model, args, device, epochs=1)
        raw = probabilities(model, loader(later), device)
        measured = (pattern_metrics(labels[later], expit(raw), fold_model["labels"], .5)
                    if metadata["task"] == "pattern" else direction_metrics(labels[later], softmax(raw[..., :3], axis=-1)))
        reports.append({"train": len(fit_rows), "validation": len(tune), "evaluation": len(later),
                        "evaluationFrom": iso(data["anchor"][later].min()), "evaluationTo": iso(data["anchor"][later].max()),
                        "metrics": measured})
    return reports


def plot_reliability(report, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    values = report["test"]["direction"]
    fig, axes = plt.subplots((len(values) + 1) // 2, 2, figsize=(9, 9), sharex=True, sharey=True)
    for (name, metrics), ax in zip(values.items(), axes.flat):
        ax.plot([0, 1], [0, 1], color="#777777", linestyle="--")
        for direction, groups in metrics["reliability"].items():
            ax.plot([row["probability"] for row in groups], [row["frequency"] for row in groups], marker="o", label=direction)
        ax.set_title(f"{name} candles")
        ax.set_xlabel("Mean forecast probability")
        ax.set_ylabel("Observed frequency")
        ax.legend()
    fig.tight_layout()
    fig.savefig(destination, dpi=150)
    plt.close(fig)


def train_model(db, configuration, data, args):
    if not (1 <= args.epochs <= 200 and 2 <= args.batch_size <= 1024 and 8 <= args.width <= 128 and
            0 <= args.dropout < .8 and 0 < args.learning_rate < .1 and 1 <= args.threads <= 8 and 1 <= args.patience):
        raise ValueError("Invalid training hyperparameters.")
    seed_everything(args.seed, args.threads)
    device = device_for(args.device)
    splits = {name: np.flatnonzero(data["splits"] == i) for i, name in enumerate(SPLITS)}
    train, val, cal, test = (splits[name] for name in SPLITS)
    task = "pattern" if args.model == "cnn" else "forecast"
    gap_aware = configuration["feature_version"] == GAP_FEATURE_VERSION
    if gap_aware and (task != "forecast" or configuration.get("gap_policy") != DAILY_GAP_POLICY or "gap_group" not in data):
        raise ValueError("The NSE gap-aware dataset requires a directional architecture and matching gap policy.")
    horizons = configuration["horizons"]
    feature_set = getattr(args, "features", None) or "standard"
    allowed = FEATURE_SETS[feature_set]
    if task == "pattern" and getattr(args, "features", None) is None:
        allowed = (*LEGACY_FEATURES[:len(CORE) + 18], "swingHigh", "swingLow")
    if gap_aware:
        allowed = (*allowed, *GAP_FEATURES)
    features = [name for name in configuration["feature_order"] if name in allowed]
    counts = data["pattern"][train].sum(axis=0)
    val_count = data["pattern"][val].sum(axis=0)
    labels = np.flatnonzero((counts >= 30) & (len(train) - counts >= 30) & (val_count >= 10))
    if task == "pattern" and not labels.size:
        raise ValueError("Insufficient examples to train a CNN pattern model.")
    if task == "forecast" and any(min(np.bincount(data["forecast"][train, i], minlength=3)) < 30 for i in range(len(horizons))):
        raise ValueError("Insufficient examples across forecasting classes.")
    model_id = f"{args.model}-{configuration['interval']}-{uuid.uuid4().hex[:20]}"
    metadata = {
        "id": model_id, "architecture": args.model, "task": task, "interval": configuration["interval"],
        "datasetVersion": configuration["version"], "featureVersion": configuration["feature_version"],
        "features": features, "featureSet": "pattern" if task == "pattern" and getattr(args, "features", None) is None else feature_set,
        "comparisonIntervals": configuration.get("model_comparisons", []),
        "labels": [configuration["patterns"][label] for label in labels] if task == "pattern" else horizons,
        "labelIndices": labels.tolist() if task == "pattern" else [], "width": args.width, "dropout": args.dropout,
        "sequenceLength": configuration["sequence_length"], "retrospective": configuration["retrospective"],
        "inputCutoff": configuration["input_cutoff"],
        "developmentPeriodEndsAt": iso(max(data["target"][val].max(), data["target"][cal].max())),
        "fitStartsAt": iso(data["start"][train].min()), "fitEndsAt": iso(data["target"][train].max()),
        "outcomeHeads": task == "forecast" and "outcomes" in data,
    }
    if gap_aware:
        metadata["gapPolicy"] = DAILY_GAP_POLICY
    directory = ARTIFACTS / "models" / model_id
    directory.mkdir(parents=True, exist_ok=False)
    with SummaryWriter(log_dir=str(directory / "tensorboard")) as writer:
        model, scaler, target, loader, progress = fit(data, configuration, train, val, metadata, args, device, writer=writer)
    raw = {split: probabilities(model, loader(rows), device) for split, rows in splits.items() if split != "train"}
    metadata["normalization"] = {"mean": scaler.mean_.tolist(), "scale": scaler.scale_.tolist(), "clip": 8}
    best_epoch = next(row["epoch"] for row in reversed(progress) if row["checkpoint"])
    report = {"validation": {"epochHistory": progress, "samples": len(val), "bestEpoch": best_epoch}, "test": {"samples": len(test)},
              "walk_forward": {"folds": []}, "backtest": {}}
    held_out = data.get("held_out", np.zeros(len(data["splits"]), dtype=bool))[test]
    if task == "pattern":
        thresholds = pattern_thresholds(target[val], expit(raw["validation"]))
        metadata["thresholds"] = thresholds.tolist()
        metadata["validationStatus"] = "research_only"
        for split, rows in (("validation", val), ("test", test)):
            report[split]["weakRuleAgreement"] = pattern_metrics(target[rows], expit(raw[split]), metadata["labels"], thresholds,
                                                                  data["anchor"][rows] if split == "test" else None)
            review = data["reviewed"][rows][:, labels]
            mask = (review >= 0).all(axis=1)
            report[split]["independentReviewedCount"] = int(mask.sum())
            report[split]["independentReview"] = (pattern_metrics(review[mask], expit(raw[split][mask]), metadata["labels"], thresholds,
                                                                 data["anchor"][rows][mask] if split == "test" else None)
                                                   if mask.any() else None)
        if held_out.any():
            report["test"]["unseenInstruments"] = {"samples": int(held_out.sum()), "weakRuleAgreement":
                pattern_metrics(target[test][held_out], expit(raw["test"][held_out]), metadata["labels"], thresholds)}
        metadata["selectionScore"] = report["validation"]["weakRuleAgreement"]["macroF1"]
        metadata["independentReviewCount"] = report["test"]["independentReviewedCount"]
        metadata["unavailablePatterns"] = [name for name in configuration["patterns"] if name not in metadata["labels"]]
    else:
        gap_codes = data.get("gap_group", np.zeros(len(data["splits"]), dtype=np.int8))
        observed = {split: gap_codes[members] != 2 for split, members in splits.items()}
        if metadata["outcomeHeads"]:
            metadata["outcomeValidation"], outcomes = outcome_metrics(data["outcomes"], raw, splits, horizons)
            for split, measured in outcomes.items():
                report[split]["outcomes"] = measured
        raw = {split: logits[..., :3] for split, logits in raw.items()}
        # Model selection comes from the validation block, with calibration and
        # threshold selection fitted separately before untouched test scoring.
        validation_mask, calibration_mask, test_mask = (observed[split] for split in ("validation", "calibration", "test"))
        validation = direction_metrics(target[val][validation_mask], softmax(raw["validation"][validation_mask], axis=-1))
        temperatures = [temperature_scale(raw["calibration"][:, i], target[cal, i]) for i in range(len(horizons))]
        calibrated = {split: calibrated_probabilities(logits, temperatures) for split, logits in raw.items()}
        thresholds = trading_thresholds(target[cal][calibration_mask], calibrated["calibration"][calibration_mask],
                                         data["replay_return"][cal][calibration_mask], learned=True)
        candidates = {h: {side: [row["threshold"] for row in stats["curve"]] for side, stats in group.items()}
                      for h, group in thresholds.items()}
        comparison = baseline_predictions(data, configuration, train, {"validation": val, "test": test}, args)
        metadata["temperatures"] = temperatures
        metadata["signalThresholds"] = {h: {side: rows["selected"] for side, rows in checks.items()}
                                        for h, checks in thresholds.items()}
        metadata["qualifiedThresholds"] = {h: {side: [item for item in rows["curve"] if item["eligible"]]
                                                for side, rows in checks.items()} for h, checks in thresholds.items()}
        metadata["selectionScore"] = float(np.mean([row["macroF1"] for row in validation.values()]))
        for split, members in (("validation", val), ("test", test)):
            mask = observed[split]
            report[split]["baselines"] = {name: direction_metrics(target[members][mask], p[mask]) for name, p in comparison[split].items()}
        report["validation"]["direction"] = validation
        report["validation"]["calibration"] = {"samples": len(cal), "temperatures": temperatures,
            "uncalibrated": direction_metrics(target[cal], softmax(raw["calibration"], axis=-1)),
            "calibrated": direction_metrics(target[cal], calibrated["calibration"]), "confidenceThresholds": thresholds}
        real_test = test[test_mask]
        real_predictions = calibrated["test"][test_mask]
        report["test"]["direction"] = direction_metrics(target[real_test], real_predictions, data["anchor"][real_test])
        report["test"]["breakdown"] = test_breakdown(data, real_test, real_predictions, configuration)
        report["test"]["uncalibratedDirection"] = direction_metrics(target[real_test], softmax(raw["test"][test_mask], axis=-1))
        report["test"]["confidenceThresholds"] = trading_thresholds(target[real_test], real_predictions, data["replay_return"][real_test],
                                                                    select=False, learned=True, candidates=candidates)
        held_out = held_out & test_mask
        if held_out.any():
            report["test"]["unseenInstruments"] = {"samples": int(held_out.sum()), "direction":
                direction_metrics(target[test][held_out], calibrated["test"][held_out])}
        if gap_aware:
            for split, members in (("validation", val), ("test", test)):
                report[split]["gapInputs"] = {}
                for code, kind in enumerate(GAP_GROUPS):
                    mask = gap_codes[members] == code
                    report[split]["gapInputs"][kind] = {"samples": int(mask.sum()), "direction":
                        direction_metrics(target[members][mask], calibrated[split][mask]) if mask.any() else {}}
        eligible = {}
        for i, horizon in enumerate(horizons):
            h = str(horizon)
            supports = validation[h]["classes"]
            calibrated_ok = temperatures[i] is not None
            baseline_score = max(item[h]["macroF1"] for item in report["validation"]["baselines"].values())
            qualified = calibrated_ok and min(row["support"] for row in supports.values()) >= 20 and validation[h]["macroF1"] >= .28
            gap_checks = {}
            if gap_aware:
                for split in ("validation", "test"):
                    gap_checks[split] = {kind: {"samples": group["samples"], "macroF1": group["direction"].get(h, {}).get("macroF1")}
                        for kind, group in report[split]["gapInputs"].items()}
                stress_validation = report["validation"]["gapInputs"]["withheldInput"]["direction"].get(h)
                qualified = (qualified and stress_validation is not None and stress_validation["macroF1"] >= .28 and
                             min(row["support"] for row in stress_validation["classes"].values()) >= 20 and
                             gap_checks["test"]["withheldInput"]["samples"] > 0)
            rejections = []
            if not qualified:
                rejections.append("Direction validation or calibrated class support is insufficient.")
            if configuration["interval"] != "1d" or configuration["feature_version"] not in (FEATURE_VERSION, GAP_FEATURE_VERSION):
                rejections.append("Paper signals require a supported daily feature schema.")
            if configuration["retrospective"]:
                rejections.append("Model evaluation used modeled historical release times and cannot qualify point-in-time signals.")
            if validation[h]["macroF1"] <= baseline_score:
                rejections.append("Validation macro-F1 did not exceed the strongest baseline.")
            if not any(metadata["signalThresholds"][h][side] for side in ("bullish", "bearish")):
                rejections.append("No calibration threshold qualified after estimated fees and slippage.")
            if gap_aware:
                natural = report["validation"]["gapInputs"]["naturalGap"]["direction"].get(h, {})
                if (not natural or min(row["support"] for row in natural["classes"].values()) < 20 or natural["macroF1"] < .28 or
                        gap_checks["test"]["naturalGap"]["samples"] == 0):
                    rejections.append("Independent natural-gap evidence is insufficient for paper signals.")
            signal_ok = not rejections
            eligible[h] = {"evaluated": qualified, "signalsEligible": signal_ok, "validationMacroF1": validation[h]["macroF1"],
                           "baselineMacroF1": baseline_score, "testMacroF1": report["test"]["direction"][h]["macroF1"],
                           "signalRejectionReasons": rejections, **({"gapEvaluation": gap_checks} if gap_aware else {})}
            if configuration["interval"] in ("1d", "5m"):
                start, exit_, returns = (data[field][real_test] for field in ("entry", "exits", "replay_return"))
                winner = metadata["signalThresholds"][h]["bullish"]
                report["backtest"][h] = {
                    "evaluatedWindows": len(real_test), "candidateThresholdSignals": int((real_predictions[:, i, 2] >= winner["threshold"]).sum()) if winner else 0,
                    "selectedThreshold": replay_signals(real_predictions, start, exit_, returns, i, winner["threshold"] if winner else None),
                    "confidenceScenarios": [replay_signals(real_predictions, start, exit_, returns, i, limit)
                                            for limit in candidates[h]["bullish"]],
                    "trendRule": replay_signals(comparison["test"]["trendRule"][test_mask], start, exit_, returns, i, .65),
                    "logistic": replay_signals(comparison["test"]["logistic"][test_mask], start, exit_, returns, i, .65),
                    "label": "Retrospective research" if configuration["retrospective"] else "Chronological research simulation",
                }
        metadata["horizonValidation"] = eligible
        metadata["validationStatus"] = ("signal_eligible" if any(item["signalsEligible"] for item in eligible.values()) else
                                        "evaluated" if any(item["evaluated"] for item in eligible.values()) else "research_only")
        plot_reliability(report, directory / "reliability.png")
    report["walk_forward"]["folds"] = walk_forward(data, configuration, metadata, train, args, device)
    metadata["trainedAt"] = clock().isoformat()
    checkpoint = directory / "weights.pt"
    torch.save({key: value.detach().cpu() for key, value in model.state_dict().items()}, checkpoint)
    joblib.dump(scaler, directory / "scaler.joblib")
    metadata["weightsSha256"] = file_hash(checkpoint)
    (directory / "model.json").write_text(json.dumps(metadata, indent=2, allow_nan=False))
    report_path = directory / "metrics.json"
    report_path.write_text(json.dumps(report, indent=2, allow_nan=False))
    training = {key: value for key, value in vars(args).items() if key not in ("command", "dataset")}
    training.update({"actualDevice": str(device), "epochsUsed": len(progress)})
    save_registration(db, metadata, configuration, training, report)
    return metadata, report_path
