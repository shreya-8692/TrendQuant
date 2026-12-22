"""Explicit, local-only research commands. The web API cannot start training."""
import argparse
import csv
import json
from datetime import date
from pathlib import Path

from psycopg.types.json import Jsonb

from .data import HORIZONS, INTERVALS, bridge, clock, coverage, database, digest, load_inputs, import_authorized, import_nse_bhavcopy
from .dataset import OHLCV, WINDOWS, load_dataset, pattern_context, prepare
from .features import FEATURE_SETS
from .patterns import PATTERNS, annotate


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    check = commands.add_parser("coverage")
    check.add_argument("--derived", action="store_true", help="Include complete bars aggregated from genuine inputs.")
    build = commands.add_parser("prepare")
    build.add_argument("--interval", choices=INTERVALS, default="1d")
    build.add_argument("--sequence", choices=WINDOWS, type=int, default=32)
    build.add_argument("--max-horizon", choices=HORIZONS, type=int, default=20)
    build.add_argument("--symbol", action="append", default=[])
    build.add_argument("--holdout-symbol", action="append", default=[])
    build.add_argument("--as-known", action="store_true")
    build.add_argument("--gap-aware", action="store_true", help="Train on NSE Yahoo daily data with at most one missing input session.")
    build.add_argument("--volatility-multiplier", type=float, default=.4)
    build.add_argument("--minimum-move", type=float, default=.002)
    authorized = commands.add_parser("import")
    authorized.add_argument("path", type=Path)
    authorized.add_argument("--symbol", required=True)
    authorized.add_argument("--interval", choices=INTERVALS, required=True)
    authorized.add_argument("--source", required=True)
    authorized.add_argument("--adjustment", choices=("provider_ohlc", "corporate_action_adjusted"), required=True)
    bhavcopy = commands.add_parser("import-nse-bhavcopy", help="Backfill a reviewed session from the official NSE daily archive.")
    bhavcopy.add_argument("path", type=Path)
    bhavcopy.add_argument("--session", required=True, type=date.fromisoformat)
    training = commands.add_parser("train")
    training.add_argument("dataset", type=Path)
    training.add_argument("--model", choices=("cnn", "lstm", "cnn-lstm", "gru"), required=True)
    training.add_argument("--features", choices=tuple(FEATURE_SETS))
    training.add_argument("--epochs", type=int, default=8)
    training.add_argument("--batch-size", type=int, default=128)
    training.add_argument("--width", type=int, default=32)
    training.add_argument("--learning-rate", type=float, default=.001)
    training.add_argument("--dropout", type=float, default=.2)
    training.add_argument("--patience", type=int, default=3)
    training.add_argument("--seed", type=int, default=7)
    training.add_argument("--device", choices=("auto", "cpu"), default="auto")
    training.add_argument("--threads", type=int, default=2)
    training.add_argument("--walk-forward", type=int, choices=(0, 1, 2), default=2)
    ensemble = commands.add_parser("ensemble")
    ensemble.add_argument("dataset", type=Path)
    ensemble.add_argument("--seed", type=int, default=7)
    audit = commands.add_parser("alpha-v2-audit", help="Audit a directional model on its genuine archived test windows.")
    audit.add_argument("dataset", type=Path)
    audit.add_argument("model")
    audit.add_argument("--horizon", type=int, choices=HORIZONS, default=5)
    candidates = commands.add_parser("alpha-v3-prepare", help="Prepare daily candidate outcomes from stored NSE history.")
    candidates.add_argument("--holdout-symbol", action="append", default=[])
    candidates.add_argument("--as-known", action="store_true")
    hybrid = commands.add_parser("alpha-v3-train", help="Fit and evaluate candidate meta-labels and register the local result.")
    hybrid.add_argument("dataset", type=Path)
    hybrid.add_argument("--seed", type=int, default=7)
    hybrid.add_argument("--epochs", type=int, choices=range(1, 31), default=8)
    for name in ("evaluate", "replay"):
        action = commands.add_parser(name)
        action.add_argument("model")
    export = commands.add_parser("labels")
    export.add_argument("--symbol", required=True)
    export.add_argument("--interval", choices=INTERVALS, default="1d")
    export.add_argument("--output", required=True, type=Path)
    export.add_argument("--record-weak", action="store_true")
    export.add_argument("--blind", action="store_true")
    review = commands.add_parser("review")
    review.add_argument("input", type=Path)
    review.add_argument("--reviewer", required=True)
    outcomes = commands.add_parser("observe-outcomes")
    outcomes.add_argument("--after", type=int, default=0)
    outcomes.add_argument("--limit", type=int, default=100)
    return cli


def derived_coverage(db):
    now = clock()
    with db.transaction():
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        listings, raw, _ = load_inputs(db, cutoff=now, interval="1d")
    result = []
    for offset in range(0, len(listings), 6):
        group = listings[offset:offset + 6]
        bars = bridge([dict(raw[row["id"]], coverageOnly=True) for row in group])
        for listing, coverage_rows in zip(group, bars, strict=True):
            result.extend(dict(coverage_row, symbol=listing["symbol"], exchange=listing["exchange"], sector=listing["sector"])
                          for coverage_row in coverage_rows)
    return result


def export_labels(db, args):
    import numpy as np
    when = clock()
    listings, stock, _ = load_inputs(db, cutoff=when, interval=args.interval, symbols=[args.symbol])
    listing = next((row for row in listings if row["symbol"] == args.symbol), None)
    if not listing:
        raise ValueError("Use an exact provider symbol.")
    bars = bridge([stock[listing["id"]]])[0]["bars"]
    rows = []
    for i in range(7, len(bars)):
        bar = bars[i]
        window = pattern_context(bars, i)
        if len(window) < 8:
            continue
        canvas = np.array([item[2:6] for item in window])
        labels = sorted(annotate(canvas)) if not args.blind else []
        rows.append({"symbol": listing["symbol"], "interval": args.interval, "candle_time": bar["endTime"],
                    "labels": "|".join(labels), "ohlcv": json.dumps({key: bar[key] for key in OHLCV}),
                    "context": json.dumps(window)})
    if not rows:
        raise ValueError("No complete historical examples are available.")
    if args.record_weak and args.blind:
        raise ValueError("Use either a blind review file or persistent weak labels.")
    with args.output.open("x", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    if args.record_weak:
        record_labels(db, rows, "phase7-rules", "weak_rule")
    return {"examples": len(rows), "path": str(args.output), "blind": args.blind}


def record_labels(db, rows, reviewer, source="independent_review"):
    if not reviewer.strip() or len(reviewer) > 100:
        raise ValueError("A named reviewer is required.")
    with db.transaction():
        count = 0
        for row in rows:
            if not row["labels"].strip():
                continue
            names = sorted(set(row["labels"].split("|")))
            if any(name not in PATTERNS for name in names) or ("No Pattern" in names and len(names) > 1):
                raise ValueError("Unknown or contradictory labels.")
            listing = db.execute("SELECT id FROM stocks WHERE provider_symbol=%s", (row["symbol"],)).fetchone()
            snapshot = json.loads(row["ohlcv"])
            window = json.loads(row["context"])
            if (not listing or row["interval"] not in INTERVALS or not 8 <= len(window) <= 32 or
                    window[-1][1] != float(row["candle_time"]) or window[-1][2:] != [snapshot[key] for key in OHLCV]):
                raise ValueError("Invalid instrument or timeframe.")
            snapshot["contextHash"] = digest(window)
            row_count = db.execute("""
                INSERT INTO pattern_annotations(stock_id,interval,candle_time,labels,archived_ohlcv,source,reviewer,dataset_version)
                VALUES (%s,%s,to_timestamp(%s),%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING
            """, (listing[0], row["interval"], float(row["candle_time"]), names, Jsonb(snapshot), source, reviewer,
                  digest([snapshot, names])[:20])).rowcount
            count += row_count
        return {"recorded": count}


def main():
    cli = parser()
    args = cli.parse_args()
    try:
        if args.command == "alpha-v2-audit":
            from .alpha_audit import audit
            print(json.dumps(audit(args.dataset, args.model, args.horizon), indent=2))
            return 0
        if args.command == "train":
            from .training import train_model
            config, dataset = load_dataset(args.dataset)
            with database() as db:
                metadata, report = train_model(db, config, dataset, args)
            print(json.dumps({"model": metadata["id"], "status": metadata["validationStatus"], "report": str(report)}))
            return 0
        with database() as db:
            if args.command == "coverage":
                result = derived_coverage(db) if args.derived else coverage(db)
            elif args.command == "prepare":
                path, meta = prepare(db, interval=args.interval, length=args.sequence, symbols=args.symbol,
                    retrospective=not args.as_known, volatility_multiplier=args.volatility_multiplier,
                    minimum_move=args.minimum_move, holdout_symbols=args.holdout_symbol, max_horizon=args.max_horizon, gap_aware=args.gap_aware)
                result = {"path": str(path), "dataset": meta["version"], "splits": meta["split_counts"], "windows": meta["prepared_windows"]}
                if args.gap_aware:
                    result["gapCounts"] = meta["gap_counts"]
            elif args.command == "import":
                result = {"imported": import_authorized(db, args.path, args.source, args.adjustment, args.interval, args.symbol)}
            elif args.command == "import-nse-bhavcopy":
                result = import_nse_bhavcopy(db, args.path, args.session)
            elif args.command == "labels":
                result = export_labels(db, args)
            elif args.command == "review":
                with args.input.open(newline="", encoding="utf-8") as file:
                    result = record_labels(db, csv.DictReader(file), args.reviewer)
            elif args.command == "observe-outcomes":
                from .outcomes import observe_outcomes
                result = observe_outcomes(db, after=args.after, limit=args.limit)
            elif args.command == "ensemble":
                from .ensemble import compare_ensemble
                result = compare_ensemble(db, *load_dataset(args.dataset), args.seed)
            elif args.command == "alpha-v3-prepare":
                from .alpha_events import prepare_events
                path, report = prepare_events(db, holdout=args.holdout_symbol, retrospective=not args.as_known)
                result = {"path": str(path), **report}
            elif args.command == "alpha-v3-train":
                from .alpha_training import train_alpha
                result = train_alpha(db, args.dataset, seed=args.seed, epochs=args.epochs)
            else:
                from .registry import metrics
                result = metrics(db, args.model)
                if result is None:
                    raise ValueError("Model not found.")
                if args.command == "replay":
                    result = result["metrics"].get("backtest", {})
        print(json.dumps(result, indent=2))
        return 0
    except (ValueError, OSError) as error:
        cli.exit(2, f"{error}\n")


if __name__ == "__main__":
    raise SystemExit(main())
