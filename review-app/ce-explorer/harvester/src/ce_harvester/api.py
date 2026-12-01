"""Static API emission.

Alongside the primary Aggregate feed, the harvester emits a small set of
**versioned static JSON files** at stable paths so other consumers (the 11ty
site, downstream tools, agencies checking their data) can fetch pre-computed
views without re-parsing the whole feed. The contract is file-based so it can be
served by any static-file host; a runtime service later is a strict extension
(v1 URLs stay stable; v2 lives under a new prefix).

Layout, relative to a caller-chosen root (typically ``harvester/dist``)::

    feed.json                          # canonical Aggregate feed
    api/v1/exclusions.json             # same feed, plus a `generated_at` copy
    api/v1/agencies.json               # per-agency index with CE counts
    api/v1/agencies/<abbrev>.json      # per-agency slice: provenance + CEs

All emitted files go through :func:`ce_harvester.serialize.dumps` so they are
byte-identical for identical input.
"""

from pathlib import Path

from ce_harvester.serialize import dumps

API_VERSION = "v1"


def _api_root(dist_root: Path) -> Path:
    return dist_root / "api" / API_VERSION


def _by_agency(ces: object) -> dict[str, list[dict]]:
    """Group the relational core_exclusions rows by agency_abbreviation."""
    grouped: dict[str, list[dict]] = {}
    core = ces.get("core_exclusions", []) if isinstance(ces, dict) else []
    for ce in core:
        abbrev = ce.get("agency_abbreviation")
        if not isinstance(abbrev, str):
            continue
        grouped.setdefault(abbrev, []).append(ce)
    return grouped


def _agency_slice(ces: dict, abbrev: str) -> dict:
    """Return the relational CE tables filtered to one agency."""
    tables = (
        "core_exclusions",
        "exclusion_details",
        "exclusion_conditions",
        "exclusion_extraordinary_circumstances",
        "classifications",
        "adoption_relationships",
    )
    out: dict[str, list[dict]] = {}
    for table in tables:
        rows = ces.get(table, []) if isinstance(ces, dict) else []
        out[table] = [r for r in rows if r.get("agency_abbreviation") == abbrev]
    return out


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(dumps(data, canonicalize_feed=True), encoding="utf-8")


def write_static_api(feed: dict, dist_root: Path | str) -> list[Path]:
    """Emit the v1 static API files under ``<dist_root>/api/v1/``.

    The Aggregate ``feed.json`` itself is written by ``PublishedState`` — this
    function adds the API-shaped siblings. Returns the list of files written
    (for the changelog / caller logging).
    """
    dist = Path(dist_root)
    api = _api_root(dist)
    written: list[Path] = []

    # /api/v1/exclusions.json — the same feed under an API-shaped path. The
    # duplication is intentional: consumers pin to the API URL without knowing
    # where the canonical artifact lives; determinism keeps the two identical.
    exclusions_path = api / "exclusions.json"
    _write_json(exclusions_path, feed)
    written.append(exclusions_path)

    ces = feed.get("categorical_exclusions", {})
    sources = feed.get("sources", [])
    grouped = _by_agency(ces)

    # /api/v1/agencies.json — one entry per agency in sources[], enriched with
    # the CE count from this feed.
    agencies_payload = {
        "schema_version": feed.get("schema_version"),
        "generated_at": feed.get("generated_at"),
        "agencies": [
            {**src, "ce_count": len(grouped.get(src.get("abbreviation", ""), []))}
            for src in sources
        ],
    }
    agencies_path = api / "agencies.json"
    _write_json(agencies_path, agencies_payload)
    written.append(agencies_path)

    # /api/v1/agencies/<abbrev>.json — per-agency slice with provenance + CEs.
    agencies_dir = api / "agencies"
    by_abbrev = {src.get("abbreviation"): src for src in sources}
    for abbrev in grouped:
        payload = {
            "schema_version": feed.get("schema_version"),
            "generated_at": feed.get("generated_at"),
            "agency": by_abbrev.get(abbrev, {"abbreviation": abbrev}),
            "categorical_exclusions": _agency_slice(ces, abbrev),
        }
        agency_path = agencies_dir / f"{abbrev}.json"
        _write_json(agency_path, payload)
        written.append(agency_path)

    return sorted(written)
