"""Versioned, purged candidate datasets and cost-inclusive barrier outcomes."""
import json
import os
from bisect import bisect_right
from collections import Counter, defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np

from .alpha_strategies import (FIELDS, HORIZON, INTERVAL, LOOKBACK, REGIMES, SEQUENCE, SEQUENCE_FIELDS, STRATEGIES,
                               VERSION, candidate_sequence, candidate_set)
from .data import ARTIFACTS, NSE, bridge, clock, digest, gap_input, iso, load_inputs
from .signals import FEES, SLIPPAGE, long_return

SPLITS = ("train", "validation", "calibration", "test")
ALPHA_ROOT = ARTIFACTS / "alpha-v3"


def net_return(direction, entry, exit_price):
    if direction > 0:
        return long_return(exit_price / entry - 1)
    proceeds = entry * (1 - FEES) * (1 - SLIPPAGE)
    buyback = exit_price * (1 + FEES) * (1 + SLIPPAGE)
    return (proceeds - buyback) / (entry * (1 + FEES) * (1 + SLIPPAGE))


def barrier_outcome(candidate, bars, end, opens, retrospective):
    first = bisect_right(opens, candidate.decision, lo=end + 1)
    if first > end + 1:
        return None, "late_input"
    if first + HORIZON > len(bars):
        return None, "unmatured"
    opening = bars[first]["open"]
    upper, lower = max(candidate.stop, candidate.target), min(candidate.stop, candidate.target)
    if not lower < opening < upper:
        return None, "entry_outside_barriers"
    for index in range(first, first + HORIZON):
        row = bars[index]
        if row["segment"] != bars[end]["segment"] or row["sessionOrdinal"] - bars[end]["sessionOrdinal"] != index - end:
            return None, "missing_outcome_session"
        if row["open"] >= upper or row["open"] <= lower:
            hit = "upper" if row["open"] >= upper else "lower"
            exit_price, exit_at = row["open"], row["openTime"]
        elif row["high"] >= upper and row["low"] <= lower:
            return None, "ambiguous_barrier_order"
        elif row["high"] >= upper or row["low"] <= lower:
            hit = "upper" if row["high"] >= upper else "lower"
            exit_price, exit_at = upper if hit == "upper" else lower, row["endTime"]
        elif index == first + HORIZON - 1:
            hit, exit_price, exit_at = "expired", row["close"], row["endTime"]
        else:
            continue
        disposition = hit if hit == "expired" else "target" if (hit == "upper") == (candidate.direction > 0) else "stop"
        result = net_return(candidate.direction, opening, exit_price)
        return {"disposition": disposition, "success": disposition == "target" and result > 0,
                "netReturn": result, "executionOpen": opening, "exitPrice": exit_price,
                "eligibleOpen": opens[first], "exitAt": exit_at,
                "labelAvailable": max(item["endTime"] if retrospective else item["availableAt"] for item in bars[first:index + 1]),
                "outcomeStoredAt": max(item["storedAt"] for item in bars[first:index + 1])}, None
    raise AssertionError("The outcome must resolve or expire at its final observation.")


def partitions(events, fractions=(.6, .73, .86), *, before=None, holdout=()):
    """Use global calendar boundaries and purge overlapping feature and label intervals."""
    anchors = np.array([row["chartTime"] for row in events])
    start = np.array([row["contextStart"] for row in events])
    end = np.array([row["labelAvailable"] for row in events])
    decision = np.array([row["decision"] for row in events])
    held = np.array([row["symbol"] in holdout for row in events])
    eligible = (end < before) if before is not None else np.ones(len(events), dtype=bool)
    dates = np.unique(anchors[eligible & ~held])
    if len(dates) < 60:
        raise ValueError("Fewer than 60 distinct daily candidate dates are available.")
    boundaries = np.quantile(dates, fractions, method="nearest")
    labels = np.full(len(events), -1, dtype=np.int8)
    for split, (lower, upper) in enumerate(zip((-np.inf, *boundaries), (*boundaries, np.inf), strict=True)):
        member = eligible & (anchors >= lower) & (anchors < upper) & (decision < upper) & (end < upper)
        if split < 3:
            member &= ~held
        labels[member & (start >= lower)] = split
    return labels, [iso(value) for value in boundaries]


def prepare_events(db, *, holdout=(), retrospective=True):
    cutoff = clock()
    with db.transaction():
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        listings, raw, _ = load_inputs(db, cutoff=cutoff, interval=INTERVAL, exchange="NSE", active_only=True)
    unknown = set(holdout) - {row["symbol"] for row in listings}
    if unknown:
        raise ValueError("Unknown holdout symbols: " + ", ".join(sorted(unknown)))
    events, features, sequences, fingerprints = [], [], [], []
    counts = defaultdict(Counter)
    regimes, candles = Counter(), {}
    for offset in range(0, len(listings), 5):
        group = listings[offset:offset + 5]
        inputs = [gap_input({**raw[row["id"]], "retrospective": retrospective}) for row in group]
        for request in inputs:
            fingerprints.append(digest({key: value for key, value in request.items() if key != "cutoff"}))
        for listing, extracted in zip(group, bridge(inputs), strict=True):
            symbol, bars = listing["symbol"], extracted["bars"]
            candles[symbol] = len(bars)
            opens = [row["openTime"] for row in bars]
            for end in range(LOOKBACK - 1, len(bars)):
                snapshot, candidates = candidate_set(symbol, bars, end)
                if snapshot:
                    regimes[snapshot["regime"]] += 1
                for candidate in candidates:
                    counts[candidate.strategy]["candidates"] += 1
                    outcome, reason = barrier_outcome(candidate, bars, end, opens, retrospective)
                    if reason:
                        counts[candidate.strategy][reason] += 1
                        continue
                    counts[candidate.strategy][outcome["disposition"]] += 1
                    counts[candidate.strategy]["successes"] += outcome["success"]
                    counts[candidate.strategy]["knownAtDecision"] += candidate.stored_cutoff <= candidate.decision
                    events.append({**candidate.public(), **outcome, "decision": candidate.decision,
                                   "contextStart": candidate.context_start, "storedCutoff": candidate.stored_cutoff})
                    features.append(candidate.features())
                    sequences.append(candidate_sequence(bars, end))
    if not events:
        raise ValueError("No labeled candidate events are available under this availability policy.")

    splits, boundaries = partitions(events, holdout=holdout)
    order = sorted(range(len(events)), key=lambda index: (events[index]["chartTime"], events[index]["symbol"], events[index]["strategy"]))
    metadata = {"feature_version": VERSION, "interval": INTERVAL, "horizon": HORIZON, "retrospective": retrospective,
                "lookback": LOOKBACK, "sequence": SEQUENCE, "features": list(FIELDS), "sequenceFeatures": list(SEQUENCE_FIELDS),
                "holdoutSymbols": sorted(holdout), "calendar": digest(NSE), "feePerSide": FEES, "slippagePerSide": SLIPPAGE}
    metadata.update(version=digest([metadata, fingerprints])[:20], inputCutoff=cutoff.isoformat(),
                    candidates={strategy: dict(counts[strategy]) for strategy in STRATEGIES},
                    regimes={name: regimes[name] for name in REGIMES}, candles=candles,
                    splits={split: int((splits == index).sum()) for index, split in enumerate(SPLITS)},
                    purged=int((splits < 0).sum()), boundaries=boundaries, labeled=len(events),
                    first=iso(min(row["chartTime"] for row in events)), last=iso(max(row["chartTime"] for row in events)))
    directory = ALPHA_ROOT / "datasets"
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / (metadata["version"] + ".npz")
    with NamedTemporaryFile(dir=directory, suffix=".npz", delete=False) as temporary:
        temp = Path(temporary.name)
    try:
        np.savez_compressed(temp, config=json.dumps(metadata), events=[json.dumps(events[i]) for i in order],
                            features=np.asarray(features, dtype=np.float32)[order],
                            sequences=np.asarray(sequences, dtype=np.float32)[order], splits=splits[order])
        try:
            os.link(temp, output)
        except FileExistsError:
            metadata, _, _, _, _ = load_events(output)
    finally:
        temp.unlink()
    return output, metadata


def load_events(path):
    with np.load(path, allow_pickle=False) as saved:
        config = json.loads(saved["config"].item())
        if (config["feature_version"] != VERSION or config["interval"] != INTERVAL or config["horizon"] != HORIZON or
                tuple(config["features"]) != FIELDS or tuple(config["sequenceFeatures"]) != SEQUENCE_FIELDS):
            raise ValueError("The candidate dataset uses an incompatible feature schema.")
        return config, [json.loads(row) for row in saved["events"]], saved["features"], saved["sequences"], saved["splits"]
