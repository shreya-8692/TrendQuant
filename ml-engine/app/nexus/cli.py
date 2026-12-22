"""Developer commands for the offline Nexus Stage A study."""
import argparse
import json
import math
from pathlib import Path
from xml.etree.ElementTree import ParseError

import psycopg

from app.intelligence.data import DIRECTIONS, database
from app.intelligence.dataset import load_dataset

from . import dataset, news


def api_audit(path):
    captures = json.loads(path.read_text(encoding="utf-8"))
    checks = []
    for capture in captures:
        forecast = capture["forecast"]
        scores = forecast["probabilities"]
        direction = max(scores, key=scores.get)
        valid = (
            capture["symbol"] == capture["responseSymbol"] and capture["interval"] == capture["responseInterval"]
            and set(scores) == set(DIRECTIONS) and all(0 <= value <= 1 for value in scores.values())
            and math.isclose(sum(scores.values()), 1., abs_tol=1e-6)
            and direction == forecast["direction"] and math.isclose(scores[direction], forecast["probability"], abs_tol=1e-6)
        )
        checks.append({"symbol": capture["symbol"], "interval": capture["interval"], "model": forecast["modelId"],
                       "horizon": forecast["horizon"], "close": capture["ohlcv"]["close"], "probabilities": scores,
                       "validMapping": valid})
    if not checks or not all(row["validMapping"] for row in checks):
        raise ValueError("An archived API capture failed symbol, interval, or probability mapping.")
    return {"source": "archived API captures", "checks": checks}


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    ingest = commands.add_parser("import-news", help="Import an authorized CSV or JSONL snapshot into PostgreSQL.")
    ingest.add_argument("path", type=Path)
    feed = commands.add_parser("import-feed", help="Import an authorized saved RSS or Atom snapshot.")
    feed.add_argument("path", type=Path)
    for field in ("symbol", "sector", "source", "rights", "captured-at"):
        feed.add_argument("--" + field, required=True)
    prepare = commands.add_parser("prepare", help="Freeze price and point-in-time news windows.")
    prepare.add_argument("price", type=Path)
    prepare.add_argument("--news", type=Path, action="append", help="Read authorized snapshots directly instead of querying PostgreSQL.")
    prepare.add_argument("--lookback-days", type=int, default=7)
    prepare.add_argument("--allow-retrospective-prices", action="store_true")
    evaluate = commands.add_parser("evaluate", help="Score frozen price and news baselines.")
    evaluate.add_argument("snapshot", type=Path)
    evaluate.add_argument("--horizon", type=int, default=5)
    audit = commands.add_parser("audit-api", help="Verify archived API symbol and probability mapping.")
    audit.add_argument("path", type=Path)
    return cli


def run(args):
    if args.command == "import-news":
        with database() as db:
            return news.store_news(db, news.load_news(args.path))
    if args.command == "import-feed":
        records = news.load_feed(args.path, symbol=args.symbol, sector=args.sector, source=args.source,
                                 rights=args.rights, captured_at=args.captured_at)
        with database() as db:
            return news.store_news(db, records)
    if args.command == "prepare":
        if args.news:
            records = [row for path in args.news for row in news.load_news(path)]
        else:
            config, _ = load_dataset(args.price)
            with database() as db:
                records = news.read_news(db, config["symbols"])
        path, metadata = dataset.prepare(args.price, records, lookback_days=args.lookback_days,
                                         allow_retrospective=args.allow_retrospective_prices)
        return {"path": str(path), **metadata}
    if args.command == "evaluate":
        from .evaluate import evaluate
        return evaluate(args.snapshot, args.horizon)
    return api_audit(args.path)


def main():
    cli = parser()
    try:
        print(json.dumps(run(cli.parse_args()), indent=2, allow_nan=False))
    except psycopg.Error as error:
        cli.exit(2, f"Nexus database command failed ({error.sqlstate or 'connection error'}). Apply migrations and check DATABASE_URL.\n")
    except (ValueError, OSError, ParseError) as error:
        cli.exit(2, f"{error}\n")


if __name__ == "__main__":
    main()
