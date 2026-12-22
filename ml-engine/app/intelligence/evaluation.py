"""Classification, calibration and long-only signal replay on held-out observations."""
from __future__ import annotations

from math import sqrt

import numpy as np
from scipy.optimize import minimize_scalar
from scipy.special import expit, softmax
from sklearn.metrics import accuracy_score, balanced_accuracy_score, confusion_matrix, f1_score, log_loss, precision_recall_fscore_support

from .data import DIRECTIONS, HORIZONS
from .signals import FEES, PROBABILITY_MARGIN, SLIPPAGE, long_return

CONFIDENCE_THRESHOLDS = (.55, .60, .65, .70, .75, .80, .85, .90)


def class_stats(actual, predicted, classes):
    precision, recall, f1, count = precision_recall_fscore_support(actual, predicted, labels=range(len(classes)), zero_division=0)
    return {name: {"precision": float(precision[i]), "recall": float(recall[i]), "f1": float(f1[i]), "support": int(count[i])}
            for i, name in enumerate(classes)}


def session_blocks(anchors, repeats=200, block_length=5):
    dates = np.floor(np.asarray(anchors) / 86400)
    members = [np.flatnonzero(dates == day) for day in np.unique(dates)]
    if len(members) < 2 * block_length:
        return []
    rng = np.random.default_rng(7)
    count = int(np.ceil(len(members) / block_length))
    return [np.concatenate([members[index] for index in
                            (rng.integers(0, len(members) - block_length + 1, count)[:, None] +
                             np.arange(block_length)).ravel()[:len(members)]]) for _ in range(repeats)]


def interval95(values):
    return np.quantile(values, [.025, .975]).tolist() if len(values) else None


def direction_metrics(actual, probabilities, anchors=None, *, horizons=None):
    horizons = HORIZONS[:actual.shape[1]] if horizons is None else horizons
    predicted = probabilities.argmax(axis=-1)
    scores = {str(h): {"accuracy": float(accuracy_score(actual[:, i], predicted[:, i])),
        "balancedAccuracy": float(balanced_accuracy_score(actual[:, i], predicted[:, i])),
        "macroF1": float(f1_score(actual[:, i], predicted[:, i], labels=[0, 1, 2], average="macro", zero_division=0)),
        "confusion": confusion_matrix(actual[:, i], predicted[:, i], labels=[0, 1, 2]).tolist(),
        "classes": class_stats(actual[:, i], predicted[:, i], DIRECTIONS),
        "brier": float(np.mean(np.sum((probabilities[:, i] - np.eye(3)[actual[:, i]])**2, axis=1))),
        "logLoss": float(log_loss(actual[:, i], probabilities[:, i], labels=[0, 1, 2])),
        "reliability": reliability(actual[:, i], probabilities[:, i])} for i, h in enumerate(horizons)}
    if anchors is not None:
        blocks = session_blocks(anchors)
        for i, h in enumerate(horizons):
            scores[str(h)]["accuracy95"] = interval95([(actual[rows, i] == predicted[rows, i]).mean() for rows in blocks])
    return scores


def pattern_metrics(actual, scores, labels, thresholds, anchors=None):
    predicted = (scores >= thresholds).astype(int)
    exact = (actual == predicted).all(axis=1)
    classes = {}
    for i, name in enumerate(labels):
        truth, guess = actual[:, i], predicted[:, i]
        row = class_stats(truth, guess, ("negative", "positive"))["positive"]
        row["balancedAccuracy"] = float(balanced_accuracy_score(truth, guess)) if np.unique(truth).size == 2 else None
        row["confusion"] = confusion_matrix(truth, guess, labels=[0, 1]).tolist()
        classes[name] = row
    class_balance = [row["balancedAccuracy"] for row in classes.values() if row["balancedAccuracy"] is not None]
    result = {"exactMatch": float(exact.mean()), "macroF1": float(np.mean([row["f1"] for row in classes.values()])),
              "balancedAccuracy": float(np.mean(class_balance)) if class_balance else None, "classes": classes}
    if anchors is not None:
        result["exactMatch95"] = interval95([exact[rows].mean() for rows in session_blocks(anchors)])
    return result


def reliability(actual, scores):
    output = {}
    for i, label in enumerate(DIRECTIONS):
        probability = scores[:, i]
        output[label] = []
        for j in range(10):
            mask = np.minimum((probability * 10).astype(int), 9) == j
            if mask.any():
                output[label].append({"count": int(mask.sum()), "probability": float(probability[mask].mean()),
                                      "frequency": float((actual[mask] == i).mean())})
    return output


def temperature_scale(logits, actual):
    if min(np.bincount(actual, minlength=3)) < 20:
        return None
    objective = lambda t: log_loss(actual, softmax(logits / t, axis=-1), labels=[0, 1, 2])
    result = minimize_scalar(objective, bounds=(.25, 8), method="bounded")
    return float(result.x) if result.success else None


def calibrated_probabilities(logits, temperatures):
    factors = np.array([factor if factor is not None else 1 for factor in temperatures])
    return softmax(logits / factors[None, :, None], axis=-1)


def pattern_thresholds(actual, scores):
    return np.array([max((.35, .45, .50, .60, .70), key=lambda t: f1_score(actual[:, i], scores[:, i] >= t, zero_division=0))
                     for i in range(scores.shape[1])])


def admission_lower_bound(correct, count):
    if not count:
        return 0.
    z = 1.96
    p = correct / count
    return (p + z*z/(2*count) - z*sqrt(p*(1-p)/count + z*z/(4*count*count))) / (1+z*z/count)


def trading_thresholds(actual, probabilities, net_returns, *, select=True, learned=False, candidates=None, horizons=None):
    """Select on calibration rows. The same curve can be reported on held-out rows."""
    result = {}
    for i, horizon in enumerate(HORIZONS[:actual.shape[1]] if horizons is None else horizons):
        checks = {}
        scores = probabilities[:, i]
        ordered = np.sort(scores, axis=1)
        clear = ordered[:, -1] - ordered[:, -2] >= PROBABILITY_MARGIN
        for category, side in enumerate(DIRECTIONS):
            base = float((actual[:, i] == category).mean())
            entries = []
            dominant = clear & (scores.argmax(axis=1) == category)
            if candidates is not None:
                limits = candidates[str(horizon)][side]
            elif learned and dominant.any():
                limits = np.unique(np.quantile(scores[dominant, category], np.linspace(0, .98, 15))).tolist()
            else:
                limits = () if learned else CONFIDENCE_THRESHOLDS
            for threshold in limits:
                chosen = dominant & (scores[:, category] >= threshold)
                count = int(chosen.sum())
                hits = int((actual[chosen, i] == category).sum())
                moves = net_returns[chosen, i]
                moves = moves[np.isfinite(moves)]
                estimate = long_return(moves)
                expectancy = None
                if len(moves) and side != "sideways":
                    payoff = estimate if side == "bullish" else estimate - 2 * moves
                    expectancy = float(payoff.mean())
                downside = float(np.quantile(moves, .1)) if len(moves) else None
                lower = admission_lower_bound(hits, count)
                entries.append({"threshold": threshold, "count": count, "coverage": count / len(chosen),
                    "precision": hits / count if count else None, "precisionLower95": lower, "outcomes": len(moves),
                    "netExpectancy": expectancy, "downsideP10": downside,
                    "eligible": count >= 40 and lower > (base if learned else max(.55, base + .05)) and (side == "sideways" or
                        len(moves) >= 40 and expectancy > 0 and (side == "bearish" or downside >= -.04))})
            chosen = next((row for row in entries if row["eligible"]), None) if select else None
            checks[side] = {"selected": chosen, "curve": entries, "classFrequency": base}
        result[str(horizon)] = checks
    return result


def replay_signals(probabilities, starts, exits, raw_returns, horizon_index, threshold):
    """One fully funded long position at a time. Enter and exit at later opens."""
    if threshold is None:
        return None
    scores = probabilities[:, horizon_index, 2]
    valid = np.isfinite(starts) & np.isfinite(exits[:, horizon_index]) & np.isfinite(raw_returns[:, horizon_index])
    sorted_scores = np.sort(probabilities[:, horizon_index], axis=1)
    clear = sorted_scores[:, -1] - sorted_scores[:, -2] >= PROBABILITY_MARGIN
    eligible = np.flatnonzero(valid & clear & (probabilities[:, horizon_index].argmax(axis=1) == 2) & (scores >= threshold))
    ordered = sorted(eligible, key=lambda row: (starts[row], -scores[row], int(row)))
    equity, peak, drawdown = 1., 1., 0.
    exits_at = -np.inf
    results = []
    for row in ordered:
        entry = starts[row]
        if entry < exits_at:
            continue
        exits_at = exits[row, horizon_index]
        result = long_return(raw_returns[row, horizon_index])
        results.append(result)
        equity *= 1 + result
        peak = max(peak, equity)
        drawdown = min(drawdown, equity / peak - 1)
    count = len(results)
    gains = sum(value for value in results if value > 0)
    losses = -sum(value for value in results if value < 0)
    sessions = len(np.unique(starts[valid]))
    return {"threshold": threshold, "qualifyingSignals": len(eligible), "executedTrades": count, "observedDecisionTimes": sessions,
            "winRate": sum(value > 0 for value in results) / count if count else None,
            "netReturn": equity - 1 if count else None, "averagePnl": float(np.mean(results)) if count else None,
            "profitFactor": gains / losses if losses else None, "maximumDrawdown": drawdown if count else None,
            "tradesPer100DecisionTimes": 100 * count / sessions if sessions else None, "feesPerSide": FEES, "slippagePerSide": SLIPPAGE}
