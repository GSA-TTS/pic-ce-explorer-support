"""Relational Source → internal CE model, and internal → relational Aggregate.

The published contracts (``schema/ce-source.schema.json`` and
``schema/ce-aggregate.schema.json``) are **relational**: CE data is split across
``core_exclusions`` + child tables joined on ``source_exclusion_id`` (ADR-0011).

To avoid duplicating the merge/overlay/supersession/correlation logic, the
harvester keeps a single **flat internal CE model** — one dict per CE with its
detail/conditions/EC nested inline — and converts at the edges:

* :func:`normalize_source` — relational Source doc → ``list[flat internal CE]``
  (consumed by overlay merge, supersession, correlation, exactly as before).
* :func:`to_relational_aggregate` — the assembled flat Aggregate CEs → the
  relational Aggregate feed tables (the published shape).

The flat internal CE dict shape (the contract between stages) is::

    {
      "id": str,                         # source_exclusion_id
      "citation": str,
      "text": str,                       # ce_core
      "adopted": bool,                   # optional
      "header": str, "intro_text": str, "source_url": str,   # optional
      "conditions": [str, ...],          # optional
      "extraordinary_circumstances": [str, ...],             # optional
      "adopted_from": {                  # optional, present iff adopted
        "agency_abbreviation": str,
        "source_exclusion_id": str,      # CEQ-issued join key (ADR-0005)
        "adopted_text": str,
        "citation": str, "agency": str, "notes": str,   # optional context
      },
    }
"""

from typing import Any

from ce_harvester.contract import (
    ADOPTION_FIELDS,
    CORE_FIELDS,
    DETAIL_FIELDS,
    copy_fields,
    qualifier_rows,
)


def _index_children(rows: object, id_key: str = "source_exclusion_id") -> dict[str, list[dict]]:
    """Group a child table's rows by their parent source_exclusion_id."""
    grouped: dict[str, list[dict]] = {}
    if not isinstance(rows, list):
        return grouped
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = row.get(id_key)
        if isinstance(key, str):
            grouped.setdefault(key, []).append(row)
    return grouped


def normalize_source(doc: dict) -> list[dict]:
    """Convert a validated relational Source doc into the flat internal CE model.

    Assumes the doc has already passed structural + referential validation
    (:func:`ce_harvester.validator.validate_source`), so child rows reference
    existing core ids and adoption rows exist for adopted CEs.
    """
    ces = doc.get("categorical_exclusions", {})
    if not isinstance(ces, dict):
        return []

    details = _index_children(ces.get("exclusion_details"))
    conditions = _index_children(ces.get("exclusion_conditions"))
    circumstances = _index_children(ces.get("exclusion_extraordinary_circumstances"))
    adoptions = _index_children(doc.get("adopted_categorical_exclusions"))

    out: list[dict] = []
    for core in ces.get("core_exclusions", []):
        if not isinstance(core, dict):
            continue
        ce_id = core.get("source_exclusion_id")
        if not isinstance(ce_id, str):
            continue

        flat: dict[str, Any] = {
            "id": ce_id,
            "citation": core.get("citation"),
            "text": core.get("ce_core"),
        }
        flat.update(copy_fields(core, CORE_FIELDS))

        # At most one detail row per CE (schema convention); take the first.
        detail_rows = details.get(ce_id)
        if detail_rows:
            detail = detail_rows[0]
            for src_key in DETAIL_FIELDS:
                value = detail.get(src_key)
                if isinstance(value, str):
                    flat[src_key] = value

        condition_texts = [
            row["condition_text"]
            for row in conditions.get(ce_id, [])
            if isinstance(row.get("condition_text"), str)
        ]
        if condition_texts:
            flat["conditions"] = condition_texts

        circumstance_texts = [
            row["circumstance_text"]
            for row in circumstances.get(ce_id, [])
            if isinstance(row.get("circumstance_text"), str)
        ]
        if circumstance_texts:
            flat["extraordinary_circumstances"] = circumstance_texts

        # Preserve optional qualifier identity, purpose, and provenance. Legacy
        # callers still receive text lists; relational output uses these rows.
        for indexed, row_key, text_key in (
            (conditions, "condition_rows", "condition_text"),
            (circumstances, "extraordinary_circumstance_rows", "circumstance_text"),
        ):
            rows = indexed.get(ce_id, [])
            if any(set(row) - {"source_exclusion_id", text_key} for row in rows):
                flat[row_key] = [
                    copy_fields(row, tuple(k for k in row if k != "source_exclusion_id"))
                    for row in rows
                ]

        if core.get("adopted"):
            flat["adopted"] = True
            adoption_rows = adoptions.get(ce_id)
            if adoption_rows:
                row = adoption_rows[0]
                lineage: dict[str, Any] = {
                    "agency_abbreviation": row.get("adopted_from_agency_abbreviation"),
                    "source_exclusion_id": row.get("adopted_from_source_exclusion_id"),
                    "adopted_text": row.get("adopted_text"),
                }
                for opt_src, opt_dst in (
                    ("adopted_from_citation", "citation"),
                    ("adopted_from_agency", "agency"),
                    ("notes", "notes"),
                ):
                    value = row.get(opt_src)
                    if isinstance(value, str) and value:
                        lineage[opt_dst] = value
                lineage.update(copy_fields(row, ADOPTION_FIELDS))
                flat["adopted_from"] = lineage

        out.append(flat)
    return out


def to_relational_aggregate(
    aggregate_ces: list[dict],
    *,
    schema_version: str,
    generated_at: str,
    sources: list[dict],
) -> dict:
    """Project the assembled flat Aggregate CEs into the relational Aggregate feed.

    Emits ``core_exclusions`` + child tables keyed on the composite identity
    ``(agency_abbreviation, source_exclusion_id)`` per ADR-0011.
    """
    core_exclusions: list[dict] = []
    exclusion_details: list[dict] = []
    exclusion_conditions: list[dict] = []
    exclusion_extraordinary_circumstances: list[dict] = []
    classifications: list[dict] = []
    adoption_relationships: list[dict] = []

    for ce in aggregate_ces:
        abbrev = ce.get("agency_abbreviation")
        ce_id = ce.get("source_exclusion_id")

        core: dict[str, Any] = {
            "agency_abbreviation": abbrev,
            "source_exclusion_id": ce_id,
            "citation": ce.get("citation"),
            "ce_core": ce.get("text"),
            "authoritative": ce.get("authoritative", False),
        }
        if ce.get("adopted"):
            core["adopted"] = True
        core.update(copy_fields(ce, CORE_FIELDS))
        core_exclusions.append(core)

        detail = copy_fields(ce, DETAIL_FIELDS)
        if detail:
            detail = {"agency_abbreviation": abbrev, "source_exclusion_id": ce_id, **detail}
            exclusion_details.append(detail)

        for row in qualifier_rows(ce, "condition_rows", "condition_text", "conditions"):
            exclusion_conditions.append(
                {
                    "agency_abbreviation": abbrev,
                    "source_exclusion_id": ce_id,
                    **row,
                }
            )

        for row in qualifier_rows(
            ce,
            "extraordinary_circumstance_rows",
            "circumstance_text",
            "extraordinary_circumstances",
        ):
            exclusion_extraordinary_circumstances.append(
                {
                    "agency_abbreviation": abbrev,
                    "source_exclusion_id": ce_id,
                    **row,
                }
            )

        classification = ce.get("classification")
        if isinstance(classification, dict):
            classifications.append(
                {
                    "agency_abbreviation": abbrev,
                    "source_exclusion_id": ce_id,
                    "category": classification.get("category"),
                    "tags": list(classification.get("tags", [])),
                }
            )

        adoption = ce.get("adoption")
        if isinstance(adoption, dict):
            row: dict[str, Any] = {
                "agency_abbreviation": abbrev,
                "source_exclusion_id": ce_id,
                "adopted_from_agency_abbreviation": adoption.get(
                    "adopted_from_agency_abbreviation"
                ),
                "adopted_from_source_exclusion_id": adoption.get(
                    "adopted_from_source_exclusion_id"
                ),
                "adopted_text": adoption.get("adopted_text"),
            }
            for opt in (
                "adopted_from_citation",
                "adopted_from_agency",
                "adopted_notes",
                "resolved_source_exclusion_id",
            ):
                value = adoption.get(opt)
                if isinstance(value, str) and value:
                    row[opt] = value
            row.update(copy_fields(adoption, ADOPTION_FIELDS))
            adoption_relationships.append(row)

    return {
        "schema_version": schema_version,
        "generated_at": generated_at,
        "sources": sources,
        "categorical_exclusions": {
            "core_exclusions": core_exclusions,
            "exclusion_details": exclusion_details,
            "exclusion_conditions": exclusion_conditions,
            "exclusion_extraordinary_circumstances": exclusion_extraordinary_circumstances,
            "classifications": classifications,
            "adoption_relationships": adoption_relationships,
        },
    }
