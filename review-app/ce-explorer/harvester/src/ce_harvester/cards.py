"""Derived flat card feed for the 11ty site.

The published Aggregate feed is **relational** (ADR-0011): CE data is normalized
into tables joined on the composite identity ``(agency_abbreviation,
source_exclusion_id)``. The relational feed is the sole *supported* export.

The 11ty site, however, renders one card per CE and wants a single
self-contained object per CE. Rather than make the site reassemble the join at
build time, the harvester derives an **internal, flat card feed** from the
relational feed — one object per active ``core_exclusions`` row with its detail,
conditions, extraordinary circumstances, classification, and adoption folded in.

This card feed is explicitly NOT a supported contract: it is a build-time
convenience the site consumes (``_data/exclusions.flat.json``, gitignored).
Anything durable or externally consumed uses the committed relational feed
(``_data/exclusions.json``) / static API. Keeping the derivation here (not in
11ty) means one deterministic serializer and one place to change when the
relational shape evolves.
"""

from copy import deepcopy

from ce_harvester.contract import ADOPTION_FIELDS, CORE_FIELDS, DETAIL_FIELDS, copy_fields
from ce_harvester.serialize import dumps
from ce_harvester.text_annotations import record_annotation_errors

_REQUIREMENT_LABELS = {
    "application_condition": "Application conditions",
    "application_procedure": "Application procedures",
    "documentation_requirement": "Documentation requirements",
    "interpretive_guidance": "Interpretive guidance",
    "unspecified": "Conditions (type not supplied)",
}


def _index_by_id(rows: object) -> dict[tuple[str, str], dict]:
    """Index single-row-per-CE tables by composite identity."""
    out: dict[tuple[str, str], dict] = {}
    if not isinstance(rows, list):
        return out
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = (row.get("agency_abbreviation"), row.get("source_exclusion_id"))
        out[key] = row
    return out


def _group_by_id(rows: object, text_field: str) -> dict[tuple[str, str], list[str]]:
    """Group multi-row-per-CE tables into a list of their text values."""
    out: dict[tuple[str, str], list[str]] = {}
    if not isinstance(rows, list):
        return out
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = (row.get("agency_abbreviation"), row.get("source_exclusion_id"))
        value = row.get(text_field)
        if isinstance(value, str):
            out.setdefault(key, []).append(value)
    return out


def _group_rows(rows: object) -> dict[tuple[str, str], list[dict]]:
    """Preserve full qualifier evidence, without repeating the parent key."""
    out: dict[tuple[str, str], list[dict]] = {}
    for row in rows or []:
        key = (row["agency_abbreviation"], row["source_exclusion_id"])
        out.setdefault(key, []).append(
            copy_fields(
                row,
                tuple(k for k in row if k not in ("agency_abbreviation", "source_exclusion_id")),
            )
        )
    return out


def derive_cards(feed: dict) -> list[dict]:
    """Derive the flat per-CE card list from a relational Aggregate feed.

    One card per active ``core_exclusions`` row. Missing 1.0 status means active.
    Deprecated records remain in the relational feed, not this site-only view.
    ``ce_core`` is surfaced as ``text``
    (the site's field name); the single-row detail fields (header, intro_text,
    source_url) are folded in; conditions and extraordinary circumstances become
    string arrays; classification and adoption fold into nested objects when
    present. The full agency display name is resolved from ``sources[]`` and
    surfaced as ``unit_label`` for the site's provenance line.

    Pure function: no I/O, inputs not mutated. Output order follows
    ``core_exclusions`` (the caller serializes deterministically).
    """
    ces = feed.get("categorical_exclusions")
    if not isinstance(ces, dict):
        return []

    core = ces.get("core_exclusions")
    if not isinstance(core, list):
        return []

    for row in core + ces.get("adoption_relationships", []):
        errors = record_annotation_errors(row, feed.get("schema_version"))
        if errors:
            raise ValueError("Invalid source deletion annotations: " + "; ".join(errors))

    details = _index_by_id(ces.get("exclusion_details"))
    classifications = _index_by_id(ces.get("classifications"))
    adoptions = _index_by_id(ces.get("adoption_relationships"))
    active_keys = {
        (row["agency_abbreviation"], row["source_exclusion_id"])
        for row in core
        if row.get("status", "active") == "active"
    }
    conditions = _group_by_id(ces.get("exclusion_conditions"), "condition_text")
    condition_rows = _group_rows(ces.get("exclusion_conditions"))
    circumstance_rows = _group_rows(ces.get("exclusion_extraordinary_circumstances"))
    circumstances = _group_by_id(
        ces.get("exclusion_extraordinary_circumstances"), "circumstance_text"
    )

    # Registry-resolved full agency name, keyed by abbreviation (ADR-0011 — the
    # name lives in sources[], not per CE).
    sources = {s.get("abbreviation"): s for s in feed.get("sources", []) if isinstance(s, dict)}

    cards: list[dict] = []
    for row in core:
        if not isinstance(row, dict):
            continue
        if row.get("status", "active") != "active":
            continue
        abbrev = row.get("agency_abbreviation")
        ce_id = row.get("source_exclusion_id")
        key = (abbrev, ce_id)

        card: dict = {
            "source_exclusion_id": ce_id,
            "agency_abbreviation": abbrev,
            "citation": row.get("citation"),
            "text": row.get("ce_core"),
            "authoritative": row.get("authoritative", False),
            "status": row.get("status", "active"),
        }
        card.update(copy_fields(row, CORE_FIELDS))
        source = sources.get(abbrev)
        if source:
            card["source"] = deepcopy(source)
        if source and source.get("name"):
            card["unit"] = abbrev
            card["unit_label"] = source["name"]

        detail = details.get(key)
        if detail:
            for field in DETAIL_FIELDS:
                if detail.get(field) is not None:
                    card[field] = deepcopy(detail[field])

        if key in conditions:
            card["conditions"] = conditions[key]
            card["condition_rows"] = condition_rows[key]
            groups = {}
            for condition in condition_rows[key]:
                kind = condition.get("requirement_type", "unspecified")
                groups.setdefault(kind, []).append(deepcopy(condition))
            card["requirement_groups"] = [
                {"type": kind, "label": label, "rows": groups[kind]}
                for kind, label in _REQUIREMENT_LABELS.items()
                if kind in groups
            ]
        if key in circumstances:
            card["extraordinary_circumstances"] = circumstances[key]
            card["extraordinary_circumstance_rows"] = circumstance_rows[key]

        classification = classifications.get(key)
        if classification:
            card["classification"] = {
                "category": classification.get("category"),
                "tags": classification.get("tags", []),
            }

        if row.get("adopted"):
            card["adopted"] = True
            adoption = adoptions.get(key)
            if adoption:
                card["adoption"] = copy_fields(
                    adoption,
                    (
                        "adopted_from_agency_abbreviation",
                        "adopted_from_source_exclusion_id",
                        "adopted_from_agency",
                        "adopted_from_citation",
                        "adopted_text",
                        "adopted_notes",
                        "resolved_source_exclusion_id",
                    )
                    + ADOPTION_FIELDS,
                )
                card["adoption"]["resolved_origin_active"] = (
                    adoption.get("adopted_from_agency_abbreviation"),
                    adoption.get("resolved_source_exclusion_id"),
                ) in active_keys

        cards.append(card)

    return cards


def dumps_cards(feed: dict) -> str:
    """Serialize the derived card feed deterministically (sorted keys, 2-space).

    The site reads ``_data/exclusions.flat.json`` as an object with a single
    ``categorical_exclusions`` array of flat cards (the shape 11ty's
    ``cards.js``/``dropdowns.js``, ``exclusion.html``, search index, and sitemap
    consume). The cards are sorted by composite identity so the derived file is
    byte-stable across runs with identical content.
    """
    cards = derive_cards(feed)
    cards.sort(
        key=lambda c: (
            str(c.get("agency_abbreviation", "")),
            str(c.get("source_exclusion_id", "")),
        )
    )
    return dumps({"categorical_exclusions": cards})
