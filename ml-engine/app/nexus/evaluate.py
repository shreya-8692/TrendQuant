"""Reproduce offline price and text baselines on the same untouched test rows."""
from collections import Counter
from importlib.metadata import version

import numpy as np
from scipy.sparse import csr_matrix, hstack
from scipy.special import softmax
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import log_loss, mean_absolute_error, mean_pinball_loss
from sklearn.preprocessing import StandardScaler

from app.intelligence.dataset import SPLITS
from app.intelligence.evaluation import direction_metrics, replay_signals, temperature_scale, trading_thresholds

from .dataset import load_snapshot

REGULARIZATION = (.1, 1., 10.)
QUANTILES = (.1, .5, .9)


def summarize_prices(data, config):
    back = np.arange(1 - config["sequenceLength"], 1)
    windows = data["features"][data["row"][:, None] + back]
    return np.column_stack((windows[:, -1], windows.mean(axis=1), windows.std(axis=1)))


def news_features(articles, data, partitions):
    offsets = data["news_offsets"]
    item = data["news_index"]
    counts = np.diff(offsets)
    # Fit IDF on each distinct training article text once. Link it to every decision that could see it.
    documents = [" ".join(filter(None, (row["headline"], row["permitted_text"]))) for row in articles]
    index = csr_matrix((np.repeat(1. / np.maximum(counts, 1), counts), item, offsets),
                       shape=(len(counts), len(articles)))
    train_documents = sorted({documents[i] for i in index[partitions["train"]].indices})
    if not train_documents:
        return None, "No training decisions have eligible news text."
    vectorizer = TfidfVectorizer(ngram_range=(1, 2), max_features=2048, sublinear_tf=True)
    try:
        vectorizer.fit(train_documents)
    except ValueError as error:
        if "empty vocabulary" not in str(error):
            raise
        return None, "The training news yields an empty text vocabulary."
    return index @ vectorizer.transform(documents), None


def fit_model(values, actual, returns, partitions):
    train, validation = (partitions[name] for name in ("train", "validation"))
    candidates = []
    for strength in REGULARIZATION:
        model = LogisticRegression(C=strength, max_iter=1000, random_state=7)
        model.fit(values[train], actual[train])
        probabilities = model.predict_proba(values[validation])
        # Proper scoring rule, applied before viewing calibration and test.
        loss = log_loss(actual[validation], probabilities, labels=[0, 1, 2])
        candidates.append((loss, strength, model))
    loss, strength, model = min(candidates, key=lambda row: (row[0], row[1]))
    regression = Ridge(alpha=10, solver="lsqr").fit(values[train], returns[train])
    return model.decision_function(values), regression.predict(values), {"C": strength, "validationLogLoss": loss}


def score(actual, returns, logits, estimates, data, partitions, horizon, head):
    validation, calibration, test = (partitions[name] for name in ("validation", "calibration", "test"))
    temp = temperature_scale(logits[calibration], actual[calibration])
    probabilities = softmax(logits / (temp or 1.), axis=1)
    key = str(horizon)

    def metrics(indices, scores):
        return direction_metrics(actual[indices, None], scores[:, None], horizons=(horizon,))[key]

    calibration_residual_offsets = np.quantile(returns[calibration] - estimates[calibration], QUANTILES)
    quantiles = estimates[test, None] + calibration_residual_offsets
    forecast = {
        "MAE": mean_absolute_error(returns[test], estimates[test]),
        "pinballLoss": {str(q): mean_pinball_loss(returns[test], quantiles[:, i], alpha=q) for i, q in enumerate(QUANTILES)},
        "quantileCoverage": {str(q): float((returns[test] <= quantiles[:, i]).mean()) for i, q in enumerate(QUANTILES)},
        "central80Coverage": float(((returns[test] >= quantiles[:, 0]) & (returns[test] <= quantiles[:, 2])).mean()),
    }
    qualified = None
    replay = None
    if temp is not None:
        qualified = trading_thresholds(actual[calibration, None], probabilities[calibration, None],
                                        data["replay_return"][calibration, head, None],
                                        learned=True, horizons=(horizon,))[key]["bullish"]["selected"]
        if qualified:
            replay = replay_signals(probabilities[test, None], data["entry"][test], data["exits"][test, head, None],
                                    data["replay_return"][test, head, None], 0, qualified["threshold"])
    with_news = test[data["news_present"][test]]
    return {"temperature": temp, "validation": metrics(validation, softmax(logits[validation], axis=1)),
            "test": metrics(test, probabilities[test]),
            "testOnNewsWindows": metrics(with_news, probabilities[with_news]) if len(with_news) else None, "returnTest": forecast,
            "researchReplay": {"calibrationThreshold": qualified, "test": replay,
                               "signalCoverage": replay["qualifyingSignals"] / len(test) if replay else 0.}}


def evaluate(path, horizon):
    config, articles, data = load_snapshot(path)
    if horizon not in config["horizons"]:
        raise ValueError("The snapshot does not cover the selected horizon.")
    head = config["horizons"].index(horizon)
    partitions = {name: np.flatnonzero(data["splits"] == index) for index, name in enumerate(SPLITS)}
    support = {name: dict(sorted(Counter(map(int, data["forecast"][rows, head])).items())) for name, rows in partitions.items()}
    if not all(len(rows) for rows in partitions.values()) or len(support["train"]) != 3:
        raise ValueError(f"Evaluation needs nonempty temporal splits and all three training labels. Observed support: {support}")
    train = partitions["train"]
    actual, returns = (data[key][:, head] for key in ("forecast", "returns"))
    numerical = summarize_prices(data, config)
    core = np.tile(np.isin(config["featureOrder"], config["priceFeatures"]), 3)
    scaled = StandardScaler().fit(numerical[train]).transform(numerical)
    mask = csr_matrix(data["news_present"][:, None].astype(float))
    experiments = {"A_price": scaled[:, core], "B_price_technical": scaled}
    text, reason = news_features(articles, data, partitions)
    if not reason and any(not data["news_present"][rows].any() for rows in partitions.values()):
        reason = "At least one temporal split has zero eligible news decisions."
    if reason:
        results = {key: {"status": "insufficient_coverage", "reason": reason}
                   for key in ("C_news", "D_price_technical_news", "D_price_technical_news_mask")}
    else:
        results = {}
        experiments.update({"C_news": hstack((mask, text), format="csr"),
                            "D_price_technical_news": hstack((scaled, mask, text), format="csr"),
                            "D_price_technical_news_mask": hstack((scaled, mask), format="csr")})
    for key, values in experiments.items():
        logits, predictions, selection = fit_model(values, actual, returns, partitions)
        results[key] = {"status": "scored", "selection": selection,
                        **score(actual, returns, logits, predictions, data, partitions, horizon, head)}
    prior = np.bincount(actual[train], minlength=3) / len(train)
    prior_logits = np.broadcast_to(np.log(prior), (len(actual), 3))
    results["train_class_prior"] = {"status": "scored", **score(
        actual, returns, prior_logits, np.full(len(actual), returns[train].mean()), data, partitions, horizon, head)}
    return {"schema": "nexus-evaluation-v1", "dataset": config["version"], "horizon": horizon,
            "interval": config["interval"], "priceAvailability": config["priceAvailability"],
            "libraries": {name: version(name) for name in ("numpy", "scipy", "scikit-learn")},
            "splitNews": config["coverage"]["splitNews"], "classSupport": support, "experiments": results}
