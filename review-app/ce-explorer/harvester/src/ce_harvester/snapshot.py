"""Snapshot store — archive every accepted fetch for provenance.

Each successful fetch is written to ``snapshots/<abbreviation>/<timestamp>.json``
with the raw body and its provenance (source URL, fetch time, SHA-256): the
tamper-evident record that backs the "authoritative" claim and lets any published
state be reconstructed. Snapshots are runtime artifacts and are gitignored.
"""

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from ce_harvester.fetcher import FetchResult


class SnapshotError(RuntimeError):
    """Raised when a snapshot cannot be written or an integrity check fails."""


@dataclass(frozen=True)
class Snapshot:
    """A written snapshot record."""

    abbreviation: str
    path: Path
    sha256: str
    fetched_at: str


def compute_sha256(body: bytes) -> str:
    """Return the hex SHA-256 digest of ``body``."""
    return hashlib.sha256(body).hexdigest()


def _timestamp_slug() -> str:
    # Filesystem-safe ISO 8601 UTC: 2026-08-20T16-30-00-000000Z
    return datetime.now(UTC).strftime("%Y-%m-%dT%H-%M-%S-%fZ")


def write_snapshot(
    result: FetchResult,
    *,
    root: str | Path,
    expected_sha256: str | None = None,
) -> Snapshot:
    """Archive a fetched payload under ``root/<abbreviation>/<timestamp>.json``.

    If ``expected_sha256`` is given (from the registry), the fetched body's digest
    must match or :class:`SnapshotError` is raised — the payload is not archived.
    """
    digest = compute_sha256(result.body)
    if expected_sha256 is not None and digest.lower() != expected_sha256.lower():
        raise SnapshotError(
            f"{result.abbreviation}: sha256 mismatch "
            f"(expected {expected_sha256.lower()}, got {digest})"
        )

    agency_dir = Path(root) / result.abbreviation
    agency_dir.mkdir(parents=True, exist_ok=True)
    path = agency_dir / f"{_timestamp_slug()}.json"

    record = {
        "abbreviation": result.abbreviation,
        "source_url": result.source_url,
        "final_url": result.final_url,
        "fetched_at": result.fetched_at,
        "status_code": result.status_code,
        "sha256": digest,
        "body": result.body.decode("utf-8", errors="replace"),
    }

    try:
        path.write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
    except OSError as exc:
        raise SnapshotError(f"{result.abbreviation}: failed to write snapshot: {exc}") from exc

    return Snapshot(
        abbreviation=result.abbreviation,
        path=path,
        sha256=digest,
        fetched_at=result.fetched_at,
    )
