"""Ingest authorized snapshots and preserve the availability of each text version."""
import csv
import json
import re
import unicodedata
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from xml.etree import ElementTree

from datetime import datetime, timezone

from psycopg.types.json import Jsonb

from app.intelligence.data import digest, read_rows

SOURCE_KINDS = {"rss", "exchange", "issuer", "archive"}
AVAILABILITY = {"source_release", "archived_version", "captured"}
CATEGORIES = {
    "earnings", "guidance", "acquisition", "regulatory", "management", "dividend",
    "corporate_action", "policy", "economic", "company_announcement", "other",
}
FIELDS = (
    "symbol", "sector", "source", "source_kind", "source_url", "source_item_id", "headline", "permitted_text",
    "published_at", "first_available_at", "availability_basis", "event_category", "event_state", "source_metadata",
)


def timestamp(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Supply the original timestamp with an explicit UTC offset.")
    try:
        stamp = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        stamp = parsedate_to_datetime(value)
    if stamp is None or stamp.utcoffset() is None:
        raise ValueError("Supply the original timestamp with an explicit UTC offset.")
    return stamp.astimezone(timezone.utc)


def canonical_url(value):
    url = urlsplit(value)
    if url.scheme not in ("http", "https") or not url.hostname or url.username is not None or url.password is not None:
        raise ValueError("Use an absolute HTTP(S) source URL without credentials.")
    query = [(key, val) for key, val in parse_qsl(url.query, keep_blank_values=True)
             if not key.lower().startswith("utm_") and key.lower() not in ("gclid", "fbclid")]
    return urlunsplit((url.scheme, url.netloc.lower(), url.path or "/", urlencode(query), ""))


def text_key(value):
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", value).casefold()))


def normalize(raw):
    missing = set(raw) - set(FIELDS)
    if missing:
        raise ValueError(f"Unknown news fields: {', '.join(sorted(missing))}.")
    metadata = raw.get("source_metadata") or {}
    if isinstance(metadata, str):
        metadata = json.loads(metadata)
    if not isinstance(metadata, dict) or not isinstance(metadata.get("rights"), str) or not metadata["rights"].strip():
        raise ValueError("source_metadata must identify the permission or factual-summary basis under rights.")
    fields = {key: str(raw.get(key) or "").strip() for key in FIELDS if key != "source_metadata"}
    for key in ("symbol", "sector", "source", "headline"):
        if not fields[key]:
            raise ValueError(f"News field {key} is required.")
    fields["symbol"] = fields["symbol"].upper()
    fields["source_url"] = canonical_url(fields["source_url"])
    fields["source_item_id"] = fields["source_item_id"] or fields["source_url"]
    fields["permitted_text"] = fields["permitted_text"] or None
    fields["event_category"] = fields["event_category"] or "other"
    fields["event_state"] = fields["event_state"] or "released"
    if (fields["source_kind"] not in SOURCE_KINDS or fields["availability_basis"] not in AVAILABILITY
            or fields["event_category"] not in CATEGORIES or fields["event_state"] not in ("released", "scheduled")):
        raise ValueError("Unknown source kind, availability basis, event category or event state.")
    published, available = (timestamp(fields[key]) for key in ("published_at", "first_available_at"))
    if available < published:
        raise ValueError("First availability cannot precede publication.")
    fields.update(published_at=published.isoformat(), first_available_at=available.isoformat(), source_metadata=metadata)
    return {"id": digest(fields), **fields}


def load_news(path):
    path = Path(path)
    with path.open(encoding="utf-8-sig", newline="") as handle:
        if path.suffix.lower() == ".csv":
            rows = enumerate(csv.DictReader(handle), 2)
        elif path.suffix.lower() == ".jsonl":
            rows = ((index, line) for index, line in enumerate(handle, 1) if line.strip())
        else:
            raise ValueError("Use a CSV or JSONL news snapshot.")
        normalized = []
        for index, row in rows:
            try:
                normalized.append(normalize(json.loads(row) if isinstance(row, str) else row))
            except (ValueError, TypeError, AttributeError) as error:
                raise ValueError(f"{path.name} record {index}: {error}") from error
    return normalized


def load_feed(path, *, symbol, sector, source, rights, captured_at):
    """Parse an authorized saved RSS/Atom snapshot using its recorded observation time."""
    payload = Path(path).read_bytes()
    if len(payload) > 10_000_000 or re.search(br"<!DOCTYPE|<!ENTITY", payload.replace(b"\x00", b""), re.IGNORECASE):
        raise ValueError("Feed snapshots must be at most 10 MB and omit XML declarations for entities or DTDs.")
    root = ElementTree.fromstring(payload)
    for element in root.iter():
        element.tag = element.tag.rsplit("}", 1)[-1]
    if root.tag not in ("rss", "feed"):
        raise ValueError("Expected an RSS 2.0 or Atom feed.")
    captured = timestamp(captured_at)
    if captured > datetime.now(timezone.utc):
        raise ValueError("Feed capture time must be an observed time in the past.")
    output = []
    for item in root.findall("channel/item" if root.tag == "rss" else "entry"):
        link = next((node.get("href") or node.text for node in item.findall("link")
                     if node.get("rel", "alternate") == "alternate"), None)
        # Atom updated is a revision time. It cannot establish original publication.
        published = item.findtext("pubDate") or item.findtext("published")
        if not link or not published:
            continue
        output.append(normalize({
            "symbol": symbol, "sector": sector, "source": source, "source_kind": "rss",
            "source_url": link, "source_item_id": item.findtext("guid") or item.findtext("id"),
            "headline": "".join(item.find("title").itertext()).strip() if item.find("title") is not None else "",
            "published_at": published, "first_available_at": captured.isoformat(), "availability_basis": "captured",
            "source_metadata": {"rights": rights},
        }))
    return output


def store_news(db, records):
    columns = ("id", "stock_id", *FIELDS[1:])
    query = f"INSERT INTO nexus_news ({', '.join(columns)}) VALUES ({', '.join(['%s'] * len(columns))}) ON CONFLICT (id) DO NOTHING"
    symbols = sorted({row["symbol"] for row in records})
    with db.transaction(), db.cursor() as cursor:
        stock_ids = dict(cursor.execute(
            "SELECT provider_symbol,id FROM stocks WHERE provider_symbol=ANY(%s)", (symbols,)).fetchall())
        if unknown := set(symbols) - stock_ids.keys():
            raise ValueError(f"Unknown provider-qualified symbols: {', '.join(sorted(unknown))}.")
        cursor.executemany(query, [(row["id"], stock_ids[row["symbol"]], *(row[key] for key in FIELDS[1:-1]),
                                    Jsonb(row["source_metadata"])) for row in records])
        inserted = max(0, cursor.rowcount)
    return {"records": len(records), "inserted": inserted, "duplicates": len(records) - inserted}


def read_news(db, symbols):
    rows = read_rows(db, """
        SELECT n.*,s.provider_symbol AS symbol FROM nexus_news n JOIN stocks s ON s.id=n.stock_id
        WHERE s.provider_symbol=ANY(%s)
    """, (list(symbols),))
    return [{"id": row["id"], **{key: row[key].isoformat() if isinstance(row[key], datetime) else row[key] for key in FIELDS}}
            for row in rows]
