"""Out-of-sample evaluation and threshold policy shared with Alpha V3 inference."""
import numpy as np
from scipy.special import expit, logit
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

from .data import iso
from .evaluation import admission_lower_bound

MIN_TRADES = 35
MIN_DIRECTION_TRADES = 15
MAX_DOWNSIDE = .075


def calibration(probabilities, labels):
    scores = logit(np.clip(probabilities, 1e-6, 1 - 1e-6)).reshape(-1, 1)
    fitted = LogisticRegression().fit(scores, labels)
    return [float(fitted.coef_[0, 0]), float(fitted.intercept_[0])]


def calibrated(scores, coefficients):
    slope, intercept = coefficients
    return expit(logit(np.clip(scores, 1e-6, 1 - 1e-6)) * slope + intercept)


def classification(labels, probabilities):
    return {"events": len(labels), "successRate": float(np.mean(labels)), "meanProbability": float(np.mean(probabilities)),
            "brier": float(brier_score_loss(labels, probabilities)), "logLoss": float(log_loss(labels, probabilities, labels=[0, 1])),
            "rocAuc": float(roc_auc_score(labels, probabilities)) if len(np.unique(labels)) == 2 else None}


def non_overlapping(events, indices, probabilities=None):
    """Simulate one position at a time per symbol, with one candidate per decision."""
    def priority(index):
        row = events[index]
        return row["decision"], row["symbol"], -probabilities[index] if probabilities is not None else 0., row["strategy"]

    active = {}
    kept = []
    for index in sorted(indices, key=priority):
        row = events[index]
        if row["decision"] <= active.get(row["symbol"], -1):
            continue
        active[row["symbol"]] = row["exitAt"]
        kept.append(index)
    return np.array(kept, dtype=int)


def trade_stats(events, indices):
    actual = np.array([events[index]["netReturn"] for index in indices])
    if not len(actual):
        return {"count": 0, "meanNetReturn": None}
    wins = int((actual > 0).sum())
    losses = float(-actual[actual < 0].sum())
    return {"count": len(actual), "winRate": wins / len(actual), "winningTrades": wins, "losingTrades": int((actual < 0).sum()),
            "winRateLower95": float(admission_lower_bound(wins, len(actual))), "meanNetReturn": float(actual.mean()),
            "downsideP10": float(np.quantile(actual, .10)), "profitFactor": float(actual[actual > 0].sum() / losses) if losses else None,
            "targetFirst": sum(events[index]["disposition"] == "target" for index in indices),
            "stopFirst": sum(events[index]["disposition"] == "stop" for index in indices),
            "expired": sum(events[index]["disposition"] == "expired" for index in indices)}


def supported(stats, minimum):
    return stats["count"] >= minimum and stats["meanNetReturn"] > 0 and stats["downsideP10"] >= -MAX_DOWNSIDE


def compare_policy(events, probabilities, labels, splits, *, valid_calibration):
    train, validation, calibrate, test = splits
    baseline = {name: trade_stats(events, non_overlapping(events, indices)) for name, indices in
                (("validation", validation), ("calibration", calibrate), ("test", test))}
    benchmarks = {name: classification(labels[indices], np.full(len(indices), labels[train].mean())) for name, indices in
                  (("validation", validation), ("calibration", calibrate), ("test", test))}
    metrics = {name: classification(labels[indices], probabilities[indices]) for name, indices in
               (("train", train), ("validation", validation), ("calibration", calibrate), ("test", test))}
    choices = []
    if valid_calibration:
        for threshold in np.unique(np.quantile(probabilities[validation], (.4, .55, .65, .75, .85))):
            kept = non_overlapping(events, validation[probabilities[validation] >= threshold], probabilities)
            stats = trade_stats(events, kept)
            if supported(stats, MIN_TRADES) and stats["meanNetReturn"] > baseline["validation"]["meanNetReturn"]:
                choices.append((stats["meanNetReturn"], float(threshold), stats))
    selected = max(choices, default=None)
    threshold = selected[1] if selected else None
    chosen = {}
    for name, indices in (("validation", validation), ("calibration", calibrate), ("test", test)):
        chosen[name] = non_overlapping(events, indices[probabilities[indices] >= threshold], probabilities) if selected else []
    trades = {name: trade_stats(events, indices) for name, indices in chosen.items()}
    sides = {}
    admitted_sides = []
    for side in ("bullish", "bearish"):
        sides[side] = {name: trade_stats(events, [index for index in chosen[name] if events[index]["direction"] == side])
                       for name in ("validation", "calibration", "test")}
        if all(supported(sides[side][name], MIN_DIRECTION_TRADES) for name in ("validation", "calibration", "test")):
            admitted_sides.append(side)
    reasons = []
    if threshold is None:
        reasons.append("Validation selected no positive, cost-adjusted threshold with sufficient candidates.")
    if selected and (not supported(trades["calibration"], MIN_TRADES) or
                     trades["calibration"]["meanNetReturn"] <= baseline["calibration"]["meanNetReturn"]):
        reasons.append("The independent calibration-period trades failed the symmetric cost and risk requirements.")
    if selected and (not supported(trades["test"], MIN_TRADES) or
                     trades["test"]["meanNetReturn"] <= baseline["test"]["meanNetReturn"]):
        reasons.append("Held-out trades did not exceed the unfiltered strategy after risk and costs.")
    if (metrics["test"]["brier"] >= benchmarks["test"]["brier"] or metrics["test"]["logLoss"] >= benchmarks["test"]["logLoss"]):
        reasons.append("Held-out probabilities did not improve Brier score and log loss over the training prevalence.")
    if not admitted_sides:
        reasons.append("Neither direction had sufficient positive evidence across validation, calibration and test.")
    return {"threshold": threshold, "metrics": metrics, "prevalenceBaseline": benchmarks, "unfiltered": baseline,
            "trades": trades, "byDirection": sides, "admittedDirections": admitted_sides, "admitted": not reasons,
            "reasons": reasons}, chosen["test"]


def historical_rows(events, indices, scores, model_id, generated_at, *, retrospective):
    return [{"symbol": events[index]["symbol"], "type": "BUY" if events[index]["direction"] == "bullish" else "SELL",
             "engine": "alpha-v3", "chartTime": events[index]["chartTime"], "decisionAt": events[index]["decisionAt"],
             "dataCutoff": events[index]["dataCutoff"], "eligibleOpenTime": iso(events[index]["eligibleOpen"]),
             "generatedAt": generated_at, "classification": "retrospective evaluation" if retrospective else "walk-forward evaluation",
             "levels": events[index]["levels"], "strategy": events[index]["strategy"], "regime": events[index]["regime"],
             "observedNetReturn": events[index]["netReturn"], "disposition": events[index]["disposition"],
             "forecast": {"probability": float(scores[index]), "calibrated": True, "horizon": events[index]["horizon"],
                          "direction": events[index]["direction"], "modelId": model_id}}
            for index in indices]
