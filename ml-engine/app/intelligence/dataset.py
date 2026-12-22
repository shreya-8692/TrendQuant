"""Versioned sliding windows and globally purged chronological partitions."""
from __future__ import annotations

import json
import os
from tempfile import NamedTemporaryFile
from pathlib import Path

import numpy as np

from .data import (ARTIFACTS, DAILY_GAP_POLICY, HORIZONS, INTERVALS, INTRADAY, LEGACY_HORIZONS, NSE,
                   bridge, clock, coverage, digest, gap_input, iso, load_inputs, missing_in_window, read_rows)
from .features import CORE, FEATURE_SCHEMAS, FEATURE_VERSION, GAP_FEATURE_VERSION, INTRADAY_FEATURE_VERSION, feature_frame
from .patterns import PATTERNS, annotate
from .signals import FEES, SLIPPAGE

WINDOWS = (32, 64, 128, 256)
SPLITS = ("train", "validation", "calibration", "test")
OHLCV = ("open", "high", "low", "close", "volume")
OUTCOME_FIELDS = ("return", "downside", "volatility", "continuation", "reversal", "breakout", "barrier")
TARGET_SCHEMA = "alpha-v2.1"
GAP_GROUPS = ("continuous", "naturalGap", "withheldInput")


def pattern_context(series, end):
    window = series[max(0, end - 31):end + 1]
    return [[bar["time"], bar["endTime"], *[bar[key] for key in OHLCV]]
            for bar in window if bar["segment"] == series[end]["segment"]]


def first_barrier(candles, reference, distance):
    """Return lower (0), time (1), upper (2) or unresolved (-1) at the first touch."""
    upper = reference * (1 + distance)
    lower = reference * (1 - distance)
    for opening, high, low, _ in candles:
        if opening <= lower:
            return 0
        if opening >= upper:
            return 2
        if low <= lower and high >= upper:
            return -1
        if low <= lower:
            return 0
        if high >= upper:
            return 2
    return 1


def build_samples(bars, values, length, volatility_multiplier=.4, minimum_move=.002, simulate=True,
                  *, horizons=LEGACY_HORIZONS, include_outcomes=False, gap_aware=False):
    if len(bars) < length:
        return []
    times = np.array([b["endTime"] for b in bars])
    availability = np.array([b["availableAt"] for b in bars])
    decisions = np.array([b.get("featureAvailableAt", b["availableAt"]) for b in bars])
    segments = np.array([b["segment"] for b in bars])
    valid = np.isfinite(values).all(axis=1)
    close = np.array([b["close"] for b in bars])
    opening = np.array([b["open"] for b in bars])
    candle = np.array([[bar[k] for k in ("open", "high", "low", "close")] for bar in bars])
    samples = []
    opens = np.array([bar["openTime"] for bar in bars])
    ordinals = np.array([bar["sessionOrdinal"] for bar in bars]) if gap_aware else None
    longest = max(horizons)
    for end in range(length - 1, len(bars) - longest):
        start = end - length + 1
        last = end + longest
        if segments[start] != segments[last] or not valid[start:end + 1].all():
            continue
        if gap_aware and (missing_in_window(bars, start, end) > 1 or ordinals[last] - ordinals[end] != longest):
            continue
        decision = decisions[end]
        if decision >= times[end + 1]:
            continue
        entry = max(end + 1, int(np.searchsorted(opens, decision, side="right")))
        entry_time = opens[entry] if simulate and entry < len(bars) and segments[entry] == segments[end] else np.nan
        target_end = max(availability[end + 1:last + 1])
        sigma = values[end, CORE.index("volatility")]
        actual, future, net, exits, outcomes = [], [], [], [], []
        for horizon in horizons:
            ret = close[end + horizon] / close[end] - 1
            limit = max(minimum_move, volatility_multiplier * sigma * np.sqrt(horizon))
            actual.append(int(ret > limit) * 2 + int(-limit <= ret <= limit))
            future.append(float(ret))
            exit_row = entry + horizon
            can_simulate = np.isfinite(entry_time) and exit_row < len(bars) and segments[exit_row] == segments[end]
            if can_simulate and gap_aware:
                can_simulate = ordinals[exit_row] - ordinals[end] == exit_row - end
            if can_simulate:
                net.append(float(opening[exit_row] / opening[entry] - 1))
                exits.append(opens[exit_row])
                target_end = max(target_end, availability[exit_row])
            else:
                net.append(np.nan)
                exits.append(np.nan)
            if include_outcomes:
                future_bars = candle[end + 1:end + horizon + 1]
                range_bars = candle[max(start, end - 19):end + 1]
                log_changes = np.diff(np.log(close[end:end + horizon + 1]))
                trend = np.sign(values[end, CORE.index("trend_5")])
                broken = (future_bars[:, 3].max() > range_bars[:, 1].max() or
                          future_bars[:, 3].min() < range_bars[:, 2].min())
                barrier_distance = max(2 * (FEES + SLIPPAGE), 1.5 * sigma * np.sqrt(horizon))
                barrier = first_barrier(candle[entry:exit_row], opening[entry], barrier_distance) if can_simulate else -1
                outcomes.append([float(ret), min(0., float(future_bars[:, 2].min() / close[end] - 1)),
                                 float(np.sqrt(np.sum(log_changes ** 2))), int(trend * ret > limit),
                                 int(trend * ret < -limit), int(broken), barrier])
        patterns = annotate(candle[start:end + 1])
        sample = (end, times[start], times[end], target_end, decision, actual, future, net,
                  [int(pattern in patterns) for pattern in PATTERNS], entry_time, exits)
        samples.append((*sample, outcomes) if include_outcomes else sample)
    return samples


def partition(starts, ends, anchors, held_out=None):
    held_out = np.zeros(len(anchors), dtype=bool) if held_out is None else held_out
    unique = np.unique(anchors[~held_out])
    if len(unique) < 100:
        raise ValueError("Insufficient dated windows for purged chronological evaluation.")
    cuts = [unique[int(len(unique) * frac)] for frac in (.50, .67, .84)]
    bounds = [-np.inf, *cuts, np.inf]
    labels = np.full(len(starts), -1, dtype=np.int8)
    for i in range(len(SPLITS)):
        labels[(starts >= bounds[i]) & (ends < bounds[i + 1])] = i
    labels[held_out & (labels != len(SPLITS) - 1)] = -1
    counts = {name: int((labels == i).sum()) for i, name in enumerate(SPLITS)}
    if min(counts.values()) < 20:
        raise ValueError(f"Insufficient non-overlapping windows after purging: {counts}.")
    return labels, [iso(cut) for cut in cuts]


def prepare(db, *, interval, length, symbols=(), retrospective=True, volatility_multiplier=.4, minimum_move=.002,
            holdout_symbols=(), max_horizon=20, gap_aware=False):
    if interval not in INTERVALS or length not in WINDOWS or not (0 <= volatility_multiplier <= 10 and 0 < minimum_move < 1):
        raise ValueError("Use a registered interval, supported sequence length and finite return thresholds.")
    if max_horizon not in HORIZONS:
        raise ValueError("Select a supported maximum horizon.")
    if gap_aware and interval != "1d":
        raise ValueError("The reviewed gap policy is available for NSE daily data.")
    horizons = [horizon for horizon in HORIZONS if horizon <= max_horizon]
    feature_version = INTRADAY_FEATURE_VERSION if interval in INTRADAY else FEATURE_VERSION
    if gap_aware:
        feature_version = GAP_FEATURE_VERSION
    fields = list(FEATURE_SCHEMAS[feature_version])
    cfg = {"interval": interval, "sequence_length": length, "retrospective": retrospective,
           "volatility_multiplier": volatility_multiplier, "minimum_move": minimum_move,
           "feature_version": feature_version, "target_schema": TARGET_SCHEMA, "holdout_symbols": sorted(set(holdout_symbols)),
           "calendar": {key: os.getenv(key, "") for key in ("MARKET_HOLIDAYS", "MARKET_TRADING_DAYS")}}
    if gap_aware:
        cfg.update(gap_policy=DAILY_GAP_POLICY, reviewed_calendar=digest(NSE), stress_period=97)
    cutoff = clock()
    with db.transaction():
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        listings, raw, benchmarks = load_inputs(db, interval=interval, cutoff=cutoff, symbols=tuple(symbols),
            retrospective=retrospective, exchange="NSE" if gap_aware else None, active_only=gap_aware)
        raw_coverage = coverage(db)
        reviews = read_rows(db, """
            SELECT stock_id,extract(epoch FROM candle_time)::float8 AS anchor, labels, archived_ohlcv
            FROM pattern_annotations WHERE source='independent_review' AND interval=%s ORDER BY recorded_at,id
        """, (interval,))
    if not raw:
        raise ValueError("No validated stocks match the dataset selection.")
    matrices = []
    records = []
    stock_indices = []
    gap_groups = []
    counts = {}
    offsets = 0
    fingerprints = []
    review_keys = {(row["stock_id"], row["anchor"]) for row in reviews}
    active_contexts = {}
    model_intervals = []
    for cursor in range(0, len(listings), 6):
        group = listings[cursor:cursor + 6]
        jobs = [(listing, False, gap_input(raw[listing["id"]]) if gap_aware else raw[listing["id"]]) for listing in group]
        if gap_aware:
            jobs.extend((listing, True, gap_input(raw[listing["id"]], stress_offset=int(digest(listing["symbol"])[:8], 16) % 97))
                        for listing in group)
        inputs = [item for _, _, item in jobs]
        fingerprints.extend(digest({k: v for k, v in item.items() if k != "cutoff"}) for item in inputs)
        for (listing, stress, _), extracted in zip(jobs, bridge(inputs), strict=True):
            bars = extracted["bars"]
            model_intervals = extracted["modelIntervals"]
            symbol = listing["symbol"]
            features = feature_frame(bars, benchmarks, listing["sector"], retrospective, model_intervals)
            values = features[fields].to_numpy(dtype=np.float32)
            qualified = build_samples(bars, values, length, volatility_multiplier, minimum_move,
                                      horizons=horizons, include_outcomes=True, gap_aware=gap_aware)
            withheld = set(extracted.get("withheldSessions", []))
            if stress:
                qualified = [sample for sample in qualified if missing_in_window(bars, sample[0] - length + 1, sample[0]) == 1
                             and any(withheld.intersection(bar["missingSessions"]) for bar in bars[sample[0]-length+1:sample[0]+1])]
            else:
                counts[symbol] = {"stockId": listing["id"], "sector": listing["sector"], "exchange": listing["exchange"],
                                  "candles": len(bars), "windows": len(qualified),
                                  "first": bars[0]["sessionDate"] if bars else None,
                                  "last": bars[-1]["sessionDate"] if bars else None}
            if qualified:
                if not stress:
                    for end, *_ in qualified:
                        key = listing["id"], bars[end]["endTime"]
                        if key in review_keys:
                            active_contexts[key] = digest(pattern_context(bars, end))
                if gap_aware:
                    gap_groups.extend(2 if stress else missing_in_window(bars, end - length + 1, end) for end, *_ in qualified)
                matrices.append(values)
                records.extend((offsets + end, *sample) for end, *sample in qualified)
                stock_indices.extend([listing["id"]] * len(qualified))
                offsets += len(values)
    if not records:
        raise ValueError(f"No completed {interval} windows passed the selected continuity policy.")
    row, start, anchor, target, decision, labels, returns, replay_return, pattern_labels, entry, exits, outcomes = map(np.array, zip(*records))
    if any(counts.get(symbol, {}).get("windows", 0) == 0 for symbol in holdout_symbols):
        raise ValueError("Each holdout symbol must have eligible windows in the selected instrument universe.")
    held_out = np.isin(stock_indices, [counts[symbol]["stockId"] for symbol in holdout_symbols])
    splits, boundaries = partition(start, target, anchor, held_out)
    if held_out.any() and not np.any(held_out & (splits == SPLITS.index("test"))):
        raise ValueError("The holdout instruments have no eligible windows in the final test period.")
    reviewed = np.full((len(records), len(PATTERNS)), -1, dtype=np.int8)
    positions = {(int(stock), stamp): i for i, (stock, stamp) in enumerate(zip(stock_indices, anchor))
                 if not gap_aware or gap_groups[i] != 2}
    verified = set()
    conflicts = set()
    for review in reviews:
        key = review["stock_id"], review["anchor"]
        if key not in active_contexts or review["archived_ohlcv"].get("contextHash") != active_contexts[key]:
            continue
        number = positions[key]
        labels_here = np.array([int(label in review["labels"]) for label in PATTERNS])
        if number in verified and (reviewed[number] != labels_here).any():
            conflicts.add(number)
        reviewed[number] = labels_here
        verified.add(number)
    for number in conflicts:
        reviewed[number] = -1
    version = digest([cfg, *((horizons,) if horizons != list(HORIZONS) else ()), fingerprints,
                      digest(benchmarks), reviewed.tolist()])[:20]
    metadata = dict(cfg, version=version, input_cutoff=cutoff.isoformat(), feature_order=fields,
                    horizons=horizons, outcome_fields=list(OUTCOME_FIELDS), patterns=list(PATTERNS), symbols=counts, boundaries=boundaries,
                    independent_reviews=len(verified - conflicts), conflicting_reviews=len(conflicts),
                    coverage={"raw": raw_coverage, "interval": interval}, model_comparisons=model_intervals,
                    split_counts={name: int((splits == index).sum()) for index, name in enumerate(SPLITS)},
                    prepared_windows=len(row), purged_windows=int((splits < 0).sum()),
                    holdout_test_windows=int((held_out & (splits == SPLITS.index("test"))).sum()),
                    latest_observation={ "from": iso(np.min(anchor)), "to": iso(np.max(anchor)) })
    groups = np.array(gap_groups, dtype=np.int8)
    if gap_aware:
        metadata["gap_counts"] = {split: {kind: int(((splits == index) & (groups == code)).sum())
                                             for code, kind in enumerate(GAP_GROUPS)} for index, split in enumerate(SPLITS)}
    directory = ARTIFACTS / "datasets"
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / (version + ".npz")
    with NamedTemporaryFile(dir=directory, suffix=".npz", delete=False) as handle:
        temp = Path(handle.name)
    try:
        np.savez_compressed(temp, config=json.dumps(metadata), features=np.concatenate(matrices), row=row.astype(np.int64),
            stock=np.array(stock_indices), start=start, anchor=anchor, target=target, decision=decision, splits=splits,
            forecast=labels.astype(np.int64), returns=returns, replay_return=replay_return, pattern=pattern_labels.astype(np.int8),
            reviewed=reviewed, entry=entry, exits=exits, held_out=held_out, outcomes=outcomes.astype(np.float32),
            **({"gap_group": groups} if gap_aware else {}))
        try:
            os.link(temp, output)
        except FileExistsError:
            metadata, _ = load_dataset(output)
    finally:
        temp.unlink()
    return output, metadata


def load_dataset(path):
    with np.load(Path(path), allow_pickle=False) as archive:
        config = json.loads(archive["config"].item())
        if tuple(config["feature_order"]) != FEATURE_SCHEMAS.get(config["feature_version"]):
            raise ValueError("Unsupported feature schema or feature order.")
        return config, {key: archive[key] for key in archive.files if key != "config"}
