"""Legacy CEQ-compiled seed → non-authoritative Source (Epic #452).

The pre-existing static site shipped a hand-curated ``_data/exclusions.json`` with
2,105 CEs across 78 "units". We reformat it into a single non-authoritative
**Source-schema** file (relational shape, ADR-0011) so the site is never empty and
the pipeline has real data to exercise from day one.

* The whole legacy dataset is **ONE** non-authoritative source (abbreviation
  ``LEGACY``) for now. (ADR-0012 will split it per agency abbreviation in a later
  increment; the ``unit`` granularity is dropped — there is no per-CE unit.)
* Stable ``source_exclusion_id`` = the legacy ``structuredID``. A UUIDv5 in a
  legacy namespace is used only when it is missing. NOTE: CEQ plans to reissue
  ``source_exclusion_id``s for all legacy CEs after the merge (ADR-0003); nothing
  here should assume the legacy id format is permanent.
* Field mapping (into the relational tables)::

    exclusion         -> core_exclusions[].ce_core
    origin            -> core_exclusions[].citation
    context           -> exclusion_details[].header
    additionalContext -> exclusion_details[].intro_text
    originUrl         -> exclusion_details[].source_url
    circumstances     -> exclusion_extraordinary_circumstances[] (unless "Not Catalogued")

The output validates against ``schema/ce-source.schema.json``.
"""

# Required: ``legacy_provenance`` uses ``SourceProvenance`` (a TYPE_CHECKING-only
# import, to avoid an aggregate<->legacy cycle) as a return annotation. Without
# this, Python < 3.14 evaluates that annotation at definition time and raises
# NameError. PEP 563 string annotations keep it a hint, not a runtime lookup.
from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ce_harvester.aggregate import SourceProvenance

# LEGACY is the abbreviation the whole seed source uses. Authoritative agency
# sources supersede it whole-source by matching abbreviation (ADR-0012).
LEGACY_ABBREVIATION = "LEGACY"
LEGACY_NAME = "Legacy CEQ-compiled dataset (pre-authoritative baseline)"
LEGACY_SOURCE_URL = "https://ce.permitting.innovation.gov/data/exclusions.json"
LEGACY_SCHEMA_VERSION = "1.0"
LEGACY_LEGAL_REFERENCE_CITATION = (
    "CEQ-compiled compendium of Federal categorical exclusions "
    "(historical, non-authoritative baseline)"
)
LEGACY_LEGAL_REFERENCE_URL = "https://ceq.doe.gov/"

# Namespace UUID for the id fallback (deterministic, stable across runs).
_LEGACY_NAMESPACE = uuid.UUID("11111111-1111-4111-8111-111111111111")

# Legacy sentinel used in the source data where an agency has no CE for a slot.
_NOT_CATALOGUED = "Not Catalogued"


def _s(value: object) -> str | None:
    """Return a stripped string, or None if empty / sentinel / non-string."""
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not s or s == _NOT_CATALOGUED:
        return None
    return s


def _mint_id(unit: str, citation: str, ce_id: object) -> str:
    """Return a stable source_exclusion_id.

    Prefers the legacy ``structuredID``. Falls back to a UUIDv5 of
    ``(unit + citation + int id)`` in the legacy namespace when it is missing.
    """
    return f"LEGACY-{uuid.uuid5(_LEGACY_NAMESPACE, f'{unit}|{citation}|{ce_id}')}"


def _convert_legacy_row(raw: dict) -> dict:
    """Convert one legacy CE row into relational-table fragments keyed by id."""
    unit = _s(raw.get("unit")) or "UNKNOWN"
    citation = _s(raw.get("origin")) or unit  # origin is the closest to a citation the legacy has
    structured_id = _s(raw.get("structuredID"))
    ce_id = structured_id if structured_id else _mint_id(unit, citation, raw.get("id"))

    core = {
        "source_exclusion_id": ce_id,
        "citation": citation,
        "ce_core": _s(raw.get("exclusion")) or "(no CE text on file)",
    }

    detail: dict[str, Any] = {"source_exclusion_id": ce_id}
    header = _s(raw.get("context"))
    if header:
        detail["header"] = header
    intro = _s(raw.get("additionalContext"))
    if intro:
        detail["intro_text"] = intro
    # Preserve the legacy `originUrl` as source_url — only real HTTPS links (some
    # legacy rows put prose here, which the schema's ^https:// rule would reject).
    origin_url = _s(raw.get("originUrl"))
    if origin_url and origin_url.startswith("https://"):
        detail["source_url"] = origin_url

    circumstances = _s(raw.get("circumstances"))
    ec_rows = (
        [{"source_exclusion_id": ce_id, "circumstance_text": circumstances}]
        if circumstances
        else []
    )

    return {
        "core": core,
        # A detail row is only emitted when it carries something beyond the id.
        "detail": detail if len(detail) > 1 else None,
        "ec_rows": ec_rows,
    }


def build_legacy_source(legacy_path: str | Path) -> dict:
    """Read the legacy exclusions.json and emit a relational Source-schema mapping.

    The returned dict validates against ``schema/ce-source.schema.json``
    and can be handed to ``aggregate.assemble`` via ``SourceInput.body``.
    """
    data = json.loads(Path(legacy_path).read_text(encoding="utf-8"))
    rows = data.get("exclusions") if isinstance(data, dict) else data
    if not isinstance(rows, list):
        raise ValueError(f"legacy file at {legacy_path} has no 'exclusions' list")

    core_exclusions: list[dict] = []
    exclusion_details: list[dict] = []
    exclusion_conditions: list[dict] = []  # legacy data has no structured conditions
    exclusion_extraordinary_circumstances: list[dict] = []

    for raw in rows:
        if not isinstance(raw, dict):
            continue
        frag = _convert_legacy_row(raw)
        core_exclusions.append(frag["core"])
        if frag["detail"] is not None:
            exclusion_details.append(frag["detail"])
        exclusion_extraordinary_circumstances.extend(frag["ec_rows"])

    return {
        "schema_version": LEGACY_SCHEMA_VERSION,
        "agency": {
            "name": LEGACY_NAME,
            "abbreviation": LEGACY_ABBREVIATION,
            "legal_reference": {
                "citation": LEGACY_LEGAL_REFERENCE_CITATION,
                "url": LEGACY_LEGAL_REFERENCE_URL,
            },
        },
        "categorical_exclusions": {
            "core_exclusions": core_exclusions,
            "exclusion_details": exclusion_details,
            "exclusion_conditions": exclusion_conditions,
            "exclusion_extraordinary_circumstances": exclusion_extraordinary_circumstances,
        },
    }


def legacy_provenance(fetched_at: str, snapshot_sha256: str) -> SourceProvenance:
    """Build a :class:`SourceProvenance` for the legacy seed source."""
    from ce_harvester.aggregate import SourceProvenance  # local import avoids a cycle

    return SourceProvenance(
        abbreviation=LEGACY_ABBREVIATION,
        name=LEGACY_NAME,
        source_url=LEGACY_SOURCE_URL,
        fetched_at=fetched_at,
        snapshot_sha256=snapshot_sha256,
        schema_version=LEGACY_SCHEMA_VERSION,
        authoritative=False,
        source_type="legacy_seed",
        legal_reference={
            "citation": LEGACY_LEGAL_REFERENCE_CITATION,
            "url": LEGACY_LEGAL_REFERENCE_URL,
        },
    )
