"""Database registry; only trusted, verified local state_dict artifacts are loadable."""
from __future__ import annotations

import hashlib
import re
from functools import lru_cache

from psycopg.types.json import Jsonb

from .data import ARTIFACTS, read_rows

MODEL_ID = re.compile(r"(?:cnn|lstm|cnn-lstm|gru)-[a-z0-9]+-[0-9a-f]{20}")


class ArtifactError(ValueError):
    pass


def file_hash(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def models(db, interval=None):
    rows = read_rows(db, """
        SELECT m.model_metadata FROM ml_models m
        WHERE (%s::text IS NULL OR m.interval=%s::text) ORDER BY m.created_at DESC,m.id
    """, (interval, interval))
    return [row["model_metadata"] for row in rows]


def metrics(db, identifier):
    rows = read_rows(db, """
        SELECT m.model_metadata,r.training_config,r.dataset_summary,k.split,k.metrics
        FROM ml_models m JOIN ml_training_runs r ON r.id=m.run_id LEFT JOIN ml_model_metrics k ON m.id=k.model_id
        WHERE m.id=%s
    """, (identifier,))
    if not rows:
        return None
    return {"model": rows[0]["model_metadata"], "training": rows[0]["training_config"],
            "dataset": rows[0]["dataset_summary"], "metrics": {r["split"]: r["metrics"] for r in rows if r["split"]}}


def save_registration(db, metadata, dataset, configuration, report):
    with db.transaction():
        db.execute("""
            INSERT INTO ml_training_runs(id,dataset_version,feature_version,interval,training_config,dataset_summary)
            VALUES (%s,%s,%s,%s,%s,%s)
        """, (metadata["id"], dataset["version"], dataset["feature_version"], dataset["interval"],
              Jsonb(configuration), Jsonb(dataset)))
        db.execute("""
            INSERT INTO ml_models(id,run_id,architecture,task,interval,model_metadata,validation_status)
            VALUES (%s,%s,%s,%s,%s,%s,%s)
        """, (metadata["id"], metadata["id"], metadata["architecture"], metadata["task"],
              metadata["interval"], Jsonb(metadata), metadata["validationStatus"]))
        for split, values in report.items():
            db.execute("INSERT INTO ml_model_metrics(model_id,split,metrics) VALUES (%s,%s,%s)",
                       (metadata["id"], split, Jsonb(values)))


def artifact_path(identifier):
    if not MODEL_ID.fullmatch(identifier):
        raise ArtifactError("Invalid model identifier.")
    root = (ARTIFACTS / "models").resolve()
    candidate = root / identifier / "weights.pt"
    if candidate.is_symlink() or candidate.resolve().parent != root / identifier:
        raise ArtifactError("Invalid artifact location.")
    return candidate


@lru_cache(maxsize=6)
def _load(identifier, checksum, configuration):
    import json
    import torch
    from .models import create_model
    torch.set_num_threads(min(2, torch.get_num_threads()))
    path = artifact_path(identifier)
    try:
        if not path.is_file() or file_hash(path) != checksum:
            raise ArtifactError("The recorded model artifact is missing or failed its checksum.")
        metadata = json.loads(configuration)
        model = create_model(metadata)
        model.load_state_dict(torch.load(path, weights_only=True, map_location="cpu"), strict=True)
    except (OSError, RuntimeError, EOFError) as error:
        raise ArtifactError("The recorded model artifact could not be read.") from error
    return model.eval()


def load_model(metadata):
    import json
    return _load(metadata["id"], metadata["weightsSha256"], json.dumps(metadata, sort_keys=True))
