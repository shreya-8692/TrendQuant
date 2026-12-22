"""Freeze price windows and the actual news versions visible at each decision."""
import json
import os
from collections import defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np

from app.intelligence.data import ARTIFACTS, digest
from app.intelligence.dataset import SPLITS, load_dataset
from app.intelligence.features import CORE, INTRADAY_WARMUP
from app.intelligence.registry import file_hash

from .news import text_key, timestamp

VERSION = "nexus-stage-a-v1"
DAY = 86400
TECHNICAL = (*INTRADAY_WARMUP, "relative-volume", "swing-levels0", "swing-levels1", "swing-levels0_known",
             "swing-levels1_known", "higherHigh", "higherLow", "lowerHigh", "lowerLow", "bos", "choch",
             "breakout", "retest", *(key + "_known" for key in INTRADAY_WARMUP))


def visible_news(records, decisions, lookback):
    """Select eligible revisions first, then deduplicate within each decision's evidence."""
    available = np.array([timestamp(row["first_available_at"]).timestamp() for row in records])
    published = np.array([timestamp(row["published_at"]).timestamp() for row in records])
    headlines = [text_key(row["headline"]) for row in records]
    bodies = [text_key(row["permitted_text"] or "") for row in records]
    revision_order = sorted(range(len(records)), key=lambda i: (available[i], records[i]["id"]))
    available = available[revision_order]
    for at in decisions:
        stop = available.searchsorted(at, side="left")
        current = {}
        for index in reversed(revision_order[:stop]):
            row = records[index]
            current.setdefault((row["source"], row["source_item_id"]), index)
        picked = []
        candidates = [index for index in current.values() if at - lookback <= published[index] < at]
        for index in sorted(candidates, key=lambda i: (published[i], records[i]["id"])):
            duplicate = any(
                abs(published[index] - published[earlier]) <= 2 * DAY
                and (records[index]["source_url"] == records[earlier]["source_url"]
                     or headlines[index] == headlines[earlier]
                     or (bodies[index] and bodies[index] == bodies[earlier]))
                for earlier in picked
            )
            if not duplicate:
                picked.append(index)
        yield picked


def retained_rows(price, config, lookback):
    cuts = np.array([timestamp(value).timestamp() for value in config["boundaries"]])
    bounds = np.r_[-np.inf, cuts, np.inf]
    retained = np.zeros(len(price["row"]), dtype=bool)
    start = np.minimum(price["start"], price["decision"] - lookback)
    for split in range(len(SPLITS)):
        retained |= (price["splits"] == split) & (start >= bounds[split]) & (price["target"] < bounds[split + 1])
    # The archived Alpha gap stress sets intentionally withheld genuine candles.
    if "gap_group" in price:
        retained &= price["gap_group"] != 2
    return np.flatnonzero(retained & (price["start"] <= price["anchor"])
                          & (price["anchor"] <= price["decision"]) & (price["decision"] < price["target"]))


def attach_news(price, rows, stock_symbols, articles, lookback):
    relevant = defaultdict(list)
    for article in articles:
        if article["event_state"] == "released":
            relevant[article["symbol"]].append(article)
    grouped = defaultdict(list)
    for position, stock_id in enumerate(price["stock"][rows]):
        grouped[stock_symbols[int(stock_id)]].append(position)
    joined = [[] for _ in rows]
    article_index = {article["id"]: index for index, article in enumerate(articles)}
    for symbol, positions in grouped.items():
        candidates = relevant[symbol]
        if candidates:
            matches = visible_news(candidates, price["decision"][rows[positions]], lookback)
            for position, indices in zip(positions, matches, strict=True):
                joined[position] = [article_index[candidates[index]["id"]] for index in indices]
    return joined


def summarize(config, price, rows, joined, articles):
    interval = config["interval"]
    snapshots = price["splits"][rows]
    split_counts = {name: int((snapshots == index).sum()) for index, name in enumerate(SPLITS)}
    coverage = {}
    news_rows = np.fromiter((bool(match) for match in joined), dtype=bool)
    sources = defaultdict(set)
    for index, article in enumerate(articles):
        sources[article["source"]].add(index)
    used = {index for match in joined for index in match}
    for symbol, source in config["symbols"].items():
        mask = price["stock"][rows] == source["stockId"]
        matches = {index for position in np.flatnonzero(mask & news_rows) for index in joined[position]}
        coverage[symbol] = {"interval": interval, "priceCandles": source["candles"],
                            "priceFrom": source.get("first"), "priceTo": source.get("last"),
                            "windows": int(mask.sum()), "newsWindows": int((mask & news_rows).sum()),
                            "matchedNewsVersions": len(matches),
                            "importedNewsVersions": sum(article["symbol"] == symbol for article in articles)}
    split_news = {}
    for index, name in enumerate(SPLITS):
        mask = snapshots == index
        matches = {article for position in np.flatnonzero(mask & news_rows) for article in joined[position]}
        split_news[name] = {"windows": int((mask & news_rows).sum()), "newsVersions": len(matches)}
    return {"windows": len(rows), "splitCounts": split_counts, "newsWindows": int(news_rows.sum()),
            "newsVersions": len(articles), "matchedNewsVersions": len(used), "splitNews": split_news, "symbols": coverage,
            "sources": {source: {"newsVersions": len(indices), "matchedNewsVersions": len(indices & used)}
                        for source, indices in sorted(sources.items())},
            "firstNewsPublication": min((row["published_at"] for row in articles), default=None),
            "lastNewsPublication": max((row["published_at"] for row in articles), default=None)}


def prepare(price_path, news, *, lookback_days=7, allow_retrospective=False, output_dir=None):
    if not 1 <= lookback_days <= 30:
        raise ValueError("Choose a news lookback from 1 to 30 calendar days.")
    config, price = load_dataset(price_path)
    retrospective = config.get("retrospective")
    if retrospective is not False and not (retrospective is True and allow_retrospective):
        raise ValueError("Use an as-known price snapshot. To label an archival research run, pass --allow-retrospective-prices.")
    stock_symbols = {int(info["stockId"]): symbol for symbol, info in config["symbols"].items()}
    articles = sorted({row["id"]: row for row in news if row["symbol"] in config["symbols"]}.values(),
                      key=lambda row: (row["published_at"], row["id"]))
    lookback = lookback_days * DAY
    rows = retained_rows(price, config, lookback)
    if not len(rows):
        raise ValueError("No eligible price windows survived the global price and news boundary purge.")
    joined = attach_news(price, rows, stock_symbols, articles, lookback)
    coverage = summarize(config, price, rows, joined, articles)
    fields = [name for name in (*CORE, *TECHNICAL) if name in config["feature_order"]]
    feature_indices = [config["feature_order"].index(name) for name in fields]
    horizons = config.get("horizons", [1, 3, 5, 10])
    metadata = {"schema": VERSION, "priceDataset": config["version"], "priceSnapshotSha256": file_hash(Path(price_path)),
                "priceAvailability": "retrospective" if retrospective else "as-known", "interval": config["interval"],
                "priceFeatureVersion": config["feature_version"], "featureOrder": fields, "priceFeatures": list(CORE),
                "horizons": horizons, "sequenceLength": config["sequence_length"], "boundaries": config["boundaries"],
                "targetSchema": config.get("target_schema"), "minimumMove": config["minimum_move"],
                "volatilityMultiplier": config["volatility_multiplier"], "lookbackDays": lookback_days,
                "newsAvailability": "first_available_at and published_at strictly before decision", "coverage": coverage}
    version = digest([metadata, [row["id"] for row in articles]])[:20]
    metadata["version"] = version
    keys = ("row", "stock", "start", "anchor", "target", "decision", "splits", "forecast", "returns",
            "replay_return", "entry", "exits")
    output_dir = Path(output_dir or ARTIFACTS / "nexus" / "datasets")
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / (version + ".npz")
    with NamedTemporaryFile(dir=output_dir, suffix=".npz", delete=False) as handle:
        temp = Path(handle.name)
    try:
        np.savez_compressed(
            temp, config=json.dumps(metadata), news=json.dumps(articles, ensure_ascii=False),
            features=price["features"][:, feature_indices], news_offsets=np.r_[0, np.cumsum([len(match) for match in joined])],
            news_index=np.fromiter((index for match in joined for index in match), dtype=np.int64),
            news_present=np.fromiter((bool(match) for match in joined), dtype=bool),
            **{key: price[key][rows] for key in keys},
        )
        try:
            os.link(temp, output)
        except FileExistsError:
            pass
    finally:
        temp.unlink()
    return output, metadata


def load_snapshot(path):
    with np.load(Path(path), allow_pickle=False) as snapshot:
        config = json.loads(snapshot["config"].item())
        if config["schema"] != VERSION:
            raise ValueError("Unsupported Nexus dataset version.")
        articles = json.loads(snapshot["news"].item())
        arrays = {key: snapshot[key] for key in snapshot.files if key not in ("config", "news")}
    return config, articles, arrays
