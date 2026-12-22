"""Causal chart annotations, batch inference inputs and historical analogues."""
from collections import defaultdict

import numpy as np

from .data import DAILY_GAP_POLICY, HORIZONS, iso, missing_in_window
from .features import FEATURE_SCHEMAS, GAP_FEATURES, GAP_FEATURE_VERSION
from .patterns import CANDLES, THREE_CANDLE, TWO_CANDLE, candle_labels, chart_labels
from .registry import load_model

OHLC = ("open", "high", "low", "close")


def model_fields(metadata):
    fields = metadata["features"]
    schema = metadata["featureVersion"]
    if not set(fields) <= set(FEATURE_SCHEMAS.get(schema, ())):
        return []
    if schema == GAP_FEATURE_VERSION and (metadata.get("gapPolicy") != DAILY_GAP_POLICY or not set(GAP_FEATURES) <= set(fields)):
        return []
    if metadata.get("gapPolicy") and schema != GAP_FEATURE_VERSION:
        return []
    return fields


def valid_window(bars, finite, metadata, start, end):
    if start < 0 or bars[start]["segment"] != bars[end]["segment"] or not finite[start:end + 1].all():
        return False
    return not metadata.get("gapPolicy") or ("sessionOrdinal" in bars[start] and "sessionOrdinal" in bars[end]
                                             and missing_in_window(bars, start, end) <= 1)


def input_readiness(bars, frame, metadata, end):
    fields = model_fields(metadata)
    required = metadata["sequenceLength"]
    report = {"status": "unavailable", "validCandles": 0, "requiredCandles": required,
              "modelId": metadata["id"], "expectedTensorShape": [1, required, len(metadata["features"])],
              "policy": metadata.get("gapPolicy", "contiguous"), "missingSessions": []}
    if end is None or not fields:
        return report
    finite = np.isfinite(frame[fields].to_numpy(dtype=np.float32)).all(axis=1)
    start = end + 1
    while start > max(0, end - required + 1) and valid_window(bars, finite, metadata, start - 1, end):
        start -= 1
    length = end - start + 1
    window = bars[start:end + 1]
    return {**report, "status": "ready" if length == required else "insufficient", "validCandles": length,
            "source": bars[end]["source"], "windowStart": window[0]["sessionDate"] if window else None,
            "windowEnd": bars[end]["sessionDate"],
            "missingSessions": sorted({day for bar in window for day in bar.get("missingSessions", [])})}


def window_batches(bars, frame, metadata, indices, size=128):
    fields = model_fields(metadata)
    if not fields:
        return
    values = frame[fields].to_numpy(dtype=np.float32)
    finite = np.isfinite(values).all(axis=1)
    norm = metadata["normalization"]
    length = metadata["sequenceLength"]
    ends, tensors = [], []
    for end in indices:
        start = end - length + 1
        if not valid_window(bars, finite, metadata, start, end):
            continue
        normalized = np.clip((values[start:end+1] - norm["mean"]) / norm["scale"], -norm["clip"], norm["clip"])
        ends.append(end)
        tensors.append(normalized.astype(np.float32))
        if len(ends) >= size:
            yield ends, np.stack(tensors)
            ends, tensors = [], []
    if ends:
        yield ends, np.stack(tensors)


def infer_batches(bars, features, metadata, indices):
    import torch

    batches = window_batches(bars, features, metadata, indices)
    with torch.inference_mode():
        for ends, tensors in batches:
            yield ends, load_model(metadata)(torch.from_numpy(tensors)).cpu().numpy()


def shape_family(name):
    for fragment, family in (("Top", "Tops and bottoms"), ("Bottom", "Tops and bottoms"),
                             ("Shoulders", "Head and shoulders"), ("Triangle", "Triangles"), ("Wedge", "Wedges"),
                             ("Flag", "Flags"), ("Channel", "Channels"), ("Cup", "Cup and handle"),
                             ("Rectangle", "Rectangles")):
        if fragment in name:
            return family
    return "Breakouts and retests"


def scan_chart(bars, indices, pattern_model=None, model_features=None, *, model_bars=None, model_indices=None):
    scores = {}
    if pattern_model:
        from scipy.special import expit

        source = bars if model_bars is None else model_bars
        by_time = {bar["time"]: i for i, bar in enumerate(bars)}
        for ends, logits in infer_batches(source, model_features, pattern_model, indices if model_indices is None else model_indices):
            for end, probabilities in zip(ends, expit(logits.astype(np.float64)), strict=True):
                scores[by_time[source[end]["time"]]] = {name: (float(value), threshold) for name, value, threshold in zip(
                    pattern_model["labels"], probabilities, pattern_model["thresholds"], strict=True)
                    if value >= threshold and name != "No Pattern"}

    rows, formations = [], {}
    previous_model_formations = {}
    candles = np.array([[bar[key] for key in OHLC] for bar in bars])
    first_in_segment = {}
    for index, bar in enumerate(bars):
        first_in_segment.setdefault(bar["segment"], index)

    def detection(name, start, end, category, details):
        completed = bars[end]
        match = scores.get(end, {}).get(name)
        row = {"name": name, "category": category, "family": shape_family(name) if category == "formation" else "Candlesticks",
               "startTime": iso(bars[start]["time"]) if start is not None else None, "endTime": iso(completed["endTime"]),
               "confirmationTime": iso(completed["endTime"]), "chartTime": completed["time"], **details}
        if match:
            row.update(confidence=match[0], threshold=match[1], modelId=pattern_model["id"],
                       modelTrainedAt=pattern_model["trainedAt"], calibrated=False,
                       retrospectiveModel=pattern_model["retrospective"] or pattern_model["trainedAt"] > row["confirmationTime"])
        return row

    for end in indices:
        bar = bars[end]
        segment_start = first_in_segment[bar["segment"]]
        observed = set()
        for name in sorted(candle_labels(candles[max(segment_start, end - 7):end+1])):
            start = end - (2 if name in THREE_CANDLE else 1 if name in TWO_CANDLE else 0)
            window = candles[start:end+1]
            observed.add(name)
            rows.append(detection(name, start, end, "candlestick", {"evidence": "OHLC rule geometry",
                        "level": bar["close"], "zone": {"from": bars[start]["time"], "to": bar["time"],
                        "low": float(window[:, 2].min()), "high": float(window[:, 1].max())}}))
        offset = max(segment_start, end - 31)
        for name, (start, level, paths) in chart_labels(candles[offset:end+1], geometry=True).items():
            start += offset
            observed.add(name)
            key = (bar["segment"], name)
            previous = formations.get(key)
            if previous is not None and start <= previous:
                continue
            formations[key] = end
            geometry = [[{"time": bars[offset + at]["time"], "price": price} for at, price in path] for path in paths]
            rows.append(detection(name, start, end, "formation", {"evidence": "OHLC rule geometry", "level": float(level), "paths": geometry}))
        for name in sorted(scores.get(end, {}).keys() - observed):
            category = "candlestick" if name in CANDLES else "formation"
            if category == "formation":
                key = (bar["segment"], name)
                previous = previous_model_formations.get(key)
                previous_model_formations[key] = end
                if previous == end - 1:
                    continue
            rows.append(detection(name, None, end, category, {"evidence": "CNN classification only", "level": bar["close"]}))

    return {"candles": len(indices), "cnnWindows": len(scores), "patterns": rows,
            "countByCategory": {category: sum(row["category"] == category for row in rows) for category in ("candlestick", "formation")},
            "window": {"formationCandles": 32, "candlestickContextCandles": 8}}


def sequence_distance(first, second, radius=3):
    costs = np.full(len(second) + 1, np.inf)
    costs[0] = 0
    for index, value in enumerate(first, start=1):
        next_cost = np.full_like(costs, np.inf)
        for peer in range(max(1, index - radius), min(len(second), index + radius) + 1):
            next_cost[peer] = (value - second[peer - 1]) ** 2 + min(costs[peer], costs[peer - 1], next_cost[peer - 1])
        costs = next_cost
    return float(np.sqrt(costs[-1] / len(first)))


def normalized_path(values):
    anchored = values - values[0]
    return anchored / max(float(np.std(anchored)), 1e-6)


def historical_similarity(bars, end, length=20, limit=8, *, known_cutoff=None):
    """Compare normalized close paths whose windows and outcomes precede the query."""
    first = end - length + 1
    empty = {"windowCandles": length, "method": "Nearest normalized paths reranked by constrained dynamic time warping",
             "candidates": 0, "matches": [], "observedOutcomes": []}
    if first < 0 or bars[first]["segment"] != bars[end]["segment"]:
        return empty
    closes = np.log([bar["close"] for bar in bars[:end+1]])
    query = normalized_path(closes[first:end+1])
    final = bars[end]
    cutoff = final["featureAvailableAt"] if known_cutoff is None else known_cutoff
    candidates = []
    for index in range(length - 1, first - max(HORIZONS)):
        start = index - length + 1
        outcome = bars[index+max(HORIZONS)]
        past = bars[index]
        if (outcome["segment"] != bars[start]["segment"] or past["source"] != final["source"] or
                past["priceAdjustment"] != final["priceAdjustment"] or
                outcome.get("featureStoredAt", outcome["featureAvailableAt"]) > cutoff):
            continue
        path = normalized_path(closes[start:index+1])
        distance = float(np.sqrt(np.mean((query - path) ** 2)))
        candidates.append((distance, index))
    matches = []
    outcomes = defaultdict(list)
    shortlist = sorted(candidates)[:max(64, 8 * limit)]
    ranked = sorted((sequence_distance(query, normalized_path(closes[index-length+1:index+1])), index)
                    for _, index in shortlist)
    for distance, index in ranked:
        if any(abs(index - previous) < length + max(HORIZONS) for previous, _ in matches):
            continue
        observed = {h: float(np.expm1(closes[index+h] - closes[index])) for h in HORIZONS}
        for h, value in observed.items():
            recent = np.diff(closes[max(0, index - 19):index+1])
            neutral = max(.002, .4 * float(np.std(recent)) * np.sqrt(h))
            outcomes[h].append((value, "bullish" if value > neutral else "bearish" if value < -neutral else "sideways"))
        matches.append((index, {"startTime": iso(bars[index-length+1]["time"]), "endTime": iso(bars[index]["endTime"]),
                                "chartTime": bars[index]["time"], "distance": distance, "observedReturns": observed}))
        if len(matches) == limit:
            break
    results = []
    for horizon, values in outcomes.items():
        returns, directions = zip(*values)
        frequencies = {name: directions.count(name) / len(values) for name in ("bullish", "bearish", "sideways")}
        results.append({"horizon": int(horizon), "count": len(values), "medianReturn": float(np.median(returns)),
                        "frequencies": frequencies, "observedReturnRange": [min(returns), max(returns)]})
    return {**empty, "candidates": len(candidates), "matches": [match for _, match in matches],
            "observedOutcomes": results}
