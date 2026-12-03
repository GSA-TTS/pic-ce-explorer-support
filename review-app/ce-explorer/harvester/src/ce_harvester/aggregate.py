"""Aggregate build.

Assembles validated agency Source files (+ PIC classification overlays) into the
single self-contained **Aggregate** feed the static site consumes
(``schema/ce-aggregate.schema.json``).

Per source: **validate** the fetched body against the Source contract → **merge**
the PIC classification overlay by id → **flatten** each nested Source CE into a
self-contained Aggregate CE with a per-agency provenance block.

Fail-closed: a source that fails Source validation is **excluded** and reported —
only sources that passed appear. Overlay reconciliation findings and adoption-link
gaps are warnings that never block publishing.

Removed CEs stop appearing; retained deprecated records carry lifecycle status
for provenance. Consumers must hide deprecated records by default (ADR-0015).
"""

import json
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

from ce_harvester.contract import (
    ADOPTION_FIELDS,
    CORE_FIELDS,
    DETAIL_FIELDS,
    SOURCE_FIELDS,
    TAG_VERSION,
    copy_fields,
    tag_errors,
)
from ce_harvester.correlate import CorrelationReport, correlate_adoptions
from ce_harvester.normalize import normalize_source, to_relational_aggregate
from ce_harvester.overlay import Overlay, ReconciliationReport, merge_overlay
from ce_harvester.text_annotations import ANNOTATION_VERSIONS, record_annotation_errors
from ce_harvester.validator import ValidationResult, parse_source, validate_source

AGGREGATE_SCHEMA_VERSION = "1.1"

# The legacy CEQ-compiled seed uses this owner abbreviation; the assembler treats
# it as the base non-authoritative layer that authoritative sources supersede
# per-real-agency.
LEGACY_ABBREVIATION = "LEGACY"


class SupersessionMode(Enum):
    """How a present authoritative source supersedes non-authoritative CEs.

    ``WHOLE_SOURCE`` (default) — an authoritative source for agency ``X`` clobbers
    **every** non-authoritative CE for ``X`` (keyed on ``agency_abbreviation``).
    Indifferent to CE ids, so it is robust to CEQ's planned reissue of legacy
    ``source_exclusion_id``s.

    ``BY_EXCLUSION_ID`` — clobber only non-authoritative CEs whose composite
    identity ``(agency_abbreviation, source_exclusion_id)`` exactly matches an
    authoritative CE, leaving non-duplicate legacy CEs in place. **Inert until CEQ
    reissues legacy ids into the same space as authoritative ids** (before then the
    id spaces don't overlap, so nothing matches). Kept as a first-class,
    unit-tested path so it can be enabled when that reissue lands.
    """

    WHOLE_SOURCE = "whole_source"
    BY_EXCLUSION_ID = "by_exclusion_id"


# Canonical Aggregate schema lives under ``harvester/schema/`` (see validator.py).
_DEFAULT_AGGREGATE_SCHEMA_PATH = (
    Path(__file__).resolve().parents[2] / "schema" / "ce-aggregate.schema.json"
)


class AggregateError(RuntimeError):
    """Raised when the Aggregate schema itself cannot be loaded or is malformed."""


@dataclass(frozen=True)
class SourceProvenance:
    """Provenance for one ingested source, from the registry + snapshot.

    ``authoritative`` marks whether this source is an agency-hosted/harvested file
    (true) or a CEQ-compiled / legacy seed source (false). It is denormalized onto
    each CE so consumers can filter without joining back to ``sources[]``.
    ``source_type`` carries the same distinction as an enum for typed consumers.
    """

    abbreviation: str
    name: str
    source_url: str
    fetched_at: str
    snapshot_sha256: str
    schema_version: str
    authoritative: bool = False
    source_type: str | None = None
    current_as_of: str | None = None
    legal_reference: dict | None = None


@dataclass
class AssembleResult:
    """Outcome of assembling one or more sources into the Aggregate feed."""

    feed: dict
    records: list[dict]  # the aggregate CEs, for the diff engine (composite-keyed)
    included: list[str] = field(default_factory=list)  # abbreviations that passed
    excluded: list[str] = field(default_factory=list)  # abbreviations that failed validation
    validation: dict[str, ValidationResult] = field(default_factory=dict)
    reconciliation: dict[str, ReconciliationReport] = field(default_factory=dict)
    correlation: CorrelationReport = field(default_factory=CorrelationReport)
    superseded_legacy_units: list[str] = field(default_factory=list)
    superseded_legacy_count: int = 0


def _flatten_ce(
    agency_abbreviation: str,
    authoritative: bool,
    ce: dict,
    *,
    agency_name: str | None = None,
) -> dict:
    """Turn a normalized + merged internal CE into an Aggregate CE.

    Renames the internal ``id`` to ``source_exclusion_id``, stamps
    ``agency_abbreviation``, denormalizes ``authoritative``, and lifts the
    agency-owned ``adopted_from`` block into the Aggregate ``adoption`` shape
    (keyed on the originating agency's CEQ-issued ``source_exclusion_id`` and
    carrying the snapshotted ``adopted_text``). ``agency_name`` is accepted for
    call-site symmetry; display names come from ``sources[]`` (no per-CE unit).
    """
    out: dict = {
        "source_exclusion_id": ce["id"],
        "agency_abbreviation": agency_abbreviation,
        "citation": ce["citation"],
        "text": ce["text"],
        "authoritative": authoritative,
    }
    out.update(copy_fields(ce, CORE_FIELDS + DETAIL_FIELDS))
    out.update(copy_fields(ce, ("condition_rows", "extraordinary_circumstance_rows")))
    if ce.get("conditions"):
        out["conditions"] = list(ce["conditions"])
    if ce.get("extraordinary_circumstances"):
        out["extraordinary_circumstances"] = list(ce["extraordinary_circumstances"])
    if "classification" in ce:  # attached by the overlay merge
        out["classification"] = ce["classification"]

    if ce.get("adopted"):
        out["adopted"] = True
        lineage = ce.get("adopted_from", {})
        adoption: dict = {
            "adopted_from_agency_abbreviation": lineage.get("agency_abbreviation"),
            "adopted_from_source_exclusion_id": lineage.get("source_exclusion_id"),
            "adopted_text": lineage.get("adopted_text"),
        }
        if "citation" in lineage:
            adoption["adopted_from_citation"] = lineage["citation"]
        if "agency" in lineage:
            adoption["adopted_from_agency"] = lineage["agency"]
        if "notes" in lineage:
            adoption["adopted_notes"] = lineage["notes"]
        adoption.update(copy_fields(lineage, ADOPTION_FIELDS))
        out["adoption"] = adoption

    return out


def _provenance_dict(prov: SourceProvenance) -> dict:
    d: dict = {
        "abbreviation": prov.abbreviation,
        "name": prov.name,
        "source_url": prov.source_url,
        "fetched_at": prov.fetched_at,
        "snapshot_sha256": prov.snapshot_sha256,
        "schema_version": prov.schema_version,
        "authoritative": prov.authoritative,
    }
    if prov.source_type is not None:
        d["source_type"] = prov.source_type
    if prov.current_as_of is not None:
        d["current_as_of"] = prov.current_as_of
    if prov.legal_reference is not None:
        d["legal_reference"] = prov.legal_reference
    return d


@dataclass(frozen=True)
class SourceInput:
    """One fetched source to assemble: its raw body, provenance, and overlay."""

    provenance: SourceProvenance
    body: bytes | str
    overlay: Overlay
    is_seed: bool = False  # local, integrity-checked input; never an authority claim


def _apply_legacy_supersession(
    aggregate_ces: list[dict],
    *,
    mode: SupersessionMode = SupersessionMode.WHOLE_SOURCE,
) -> tuple[list[dict], list[str], int]:
    """Drop non-authoritative CEs superseded by a present authoritative source.

    ``WHOLE_SOURCE`` (default): when an authoritative source for agency ``X`` is
    present in the run, **every** non-authoritative CE for ``X`` is dropped — the
    authoritative file is the complete truth for ``X`` (ADR-0012). Keyed on
    ``agency_abbreviation``, so it is unaffected by CEQ's planned legacy-id reissue.

    ``BY_EXCLUSION_ID``: drop only non-authoritative CEs whose composite identity
    ``(agency_abbreviation, source_exclusion_id)`` matches an authoritative CE.
    Inert until legacy ids share the authoritative id space (see
    :class:`SupersessionMode`).

    Returns ``(remaining, superseded_abbreviations, superseded_count)`` with
    ``superseded_abbreviations`` sorted for deterministic reporting.
    """
    authoritative_abbrevs = {
        ce["agency_abbreviation"]
        for ce in aggregate_ces
        if ce.get("authoritative") and ce.get("agency_abbreviation")
    }
    if not authoritative_abbrevs:
        return aggregate_ces, [], 0

    authoritative_keys = {
        (ce.get("agency_abbreviation"), ce.get("source_exclusion_id"))
        for ce in aggregate_ces
        if ce.get("authoritative")
    }

    superseded: set[str] = set()
    remaining: list[dict] = []
    dropped = 0
    for ce in aggregate_ces:
        if ce.get("authoritative"):
            remaining.append(ce)
            continue
        abbrev = ce.get("agency_abbreviation")
        if mode is SupersessionMode.WHOLE_SOURCE:
            drop = abbrev in authoritative_abbrevs
        else:  # BY_EXCLUSION_ID
            drop = (abbrev, ce.get("source_exclusion_id")) in authoritative_keys
        if drop:
            superseded.add(abbrev)
            dropped += 1
            continue
        remaining.append(ce)

    return remaining, sorted(superseded), dropped


def assemble(
    inputs: list[SourceInput],
    *,
    generated_at: str,
) -> AssembleResult:
    """Validate → normalize → merge → flatten each source into the Aggregate feed.

    Sources failing Source validation are excluded and recorded in
    ``result.validation`` (fail-closed). Only passing sources contribute CEs and a
    ``sources[]`` entry.

    Legacy supersession (ADR-0012): when an authoritative source for agency ``X``
    is present, every non-authoritative CE for ``X`` is dropped (whole-source, keyed
    on abbreviation). The output is the relational Aggregate feed.
    """
    sources_block: list[dict] = []
    aggregate_ces: list[dict] = []
    result = AssembleResult(feed={}, records=[])
    seed_abbreviations = {item.provenance.abbreviation for item in inputs if item.is_seed}

    for item in inputs:
        abbrev = item.provenance.abbreviation

        vres = validate_source(item.body, expected_abbreviation=abbrev)
        result.validation[abbrev] = vres
        if not vres.ok:
            result.excluded.append(abbrev)
            continue

        if not item.is_seed and not item.provenance.authoritative and abbrev in seed_abbreviations:
            vres.add_error(
                "seed_namespace_collision",
                "non-authoritative fetched source cannot replace or combine with an agency seed; "
                "kept the seed, review source authorization before enabling replacement",
                location="agency/abbreviation",
            )
            result.excluded.append(abbrev)
            continue

        doc = parse_source(item.body)
        catalog = doc.get("catalog")
        if item.provenance.authoritative:
            if not doc["categorical_exclusions"]["core_exclusions"]:
                vres.add_error(
                    "empty_catalog",
                    "empty authoritative catalogs need explicit offboarding support; "
                    "they cannot replace legacy data in this implementation",
                    location="categorical_exclusions/core_exclusions",
                )
                result.excluded.append(abbrev)
                continue
            if catalog and (catalog["scope"] != "agency" or not catalog["is_complete_catalog"]):
                vres.add_error(
                    "incomplete_catalog",
                    "whole-agency supersession requires a complete agency catalog",
                    location="catalog",
                )
                result.excluded.append(abbrev)
                continue
            if not catalog:
                vres.add_warning(
                    "implicit_catalog_scope",
                    "version 1.0 source implicitly replaces the entire agency catalog; "
                    "declare scope/completeness in version 1.1",
                    location="catalog",
                )
        merged, recon = merge_overlay(abbrev, normalize_source(doc), item.overlay)
        result.reconciliation[abbrev] = recon

        for ce in merged:
            aggregate_ces.append(
                _flatten_ce(
                    abbrev,
                    item.provenance.authoritative,
                    ce,
                    agency_name=item.provenance.name,
                )
            )

        provenance = _provenance_dict(item.provenance)
        provenance["schema_version"] = doc["schema_version"]
        provenance["legal_reference"] = copy_fields(doc["agency"], ("legal_reference",))[
            "legal_reference"
        ]
        provenance.update(copy_fields(doc, SOURCE_FIELDS))
        if "current_as_of" in doc.get("published", {}):
            provenance["current_as_of"] = doc["published"]["current_as_of"]
        sources_block.append(provenance)
        result.included.append(abbrev)

    # Legacy supersession — must run BEFORE correlation so correlation only sees
    # the CEs that will actually be published.
    aggregate_ces, superseded_units, superseded_count = _apply_legacy_supersession(aggregate_ces)
    result.superseded_legacy_units = superseded_units
    result.superseded_legacy_count = superseded_count
    sources_block = [
        source
        for source in sources_block
        if source["authoritative"] or source["abbreviation"] not in superseded_units
    ]

    # Adoption correlation: resolve each adopted CE's lineage to a concrete id
    # when the original is present. Order-independent, best-effort, never blocks;
    # mutates only the PIC-derived resolved link on adopted CEs.
    result.correlation = correlate_adoptions(aggregate_ces)

    feed = to_relational_aggregate(
        aggregate_ces,
        schema_version=_feed_version(aggregate_ces, sources_block),
        generated_at=generated_at,
        sources=sources_block,
    )
    result.feed = feed
    result.records = aggregate_ces
    return result


def _feed_version(aggregate_ces: list[dict], sources: list[dict]) -> str:
    """The lowest feed version that can express what the feed contains."""
    if any("tags" in row for row in aggregate_ces + sources):
        return TAG_VERSION
    if any(
        "ce_core_annotations" in ce or "adopted_text_annotations" in ce.get("adoption", {})
        for ce in aggregate_ces
    ):
        return "1.2"
    return AGGREGATE_SCHEMA_VERSION


_aggregate_validator: Draft202012Validator | None = None


def _load_aggregate_validator(schema_path: str | Path) -> Draft202012Validator:
    global _aggregate_validator
    if _aggregate_validator is not None:
        return _aggregate_validator
    path = Path(schema_path)
    try:
        schema = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AggregateError(f"cannot load Aggregate schema at {path}: {exc}") from exc
    try:
        Draft202012Validator.check_schema(schema)
    except Exception as exc:  # jsonschema.exceptions.SchemaError
        raise AggregateError(
            f"Aggregate schema at {path} is not a valid Draft 2020-12 schema: {exc}"
        ) from exc
    _aggregate_validator = Draft202012Validator(schema, format_checker=FormatChecker())
    return _aggregate_validator


def validate_aggregate(
    feed: dict,
    *,
    schema_path: str | Path = _DEFAULT_AGGREGATE_SCHEMA_PATH,
) -> list[str]:
    """Structurally validate a built Aggregate feed. Returns a list of error strings.

    An empty list means the feed conforms. This is a self-check on our own output.
    """
    validator = _load_aggregate_validator(schema_path)
    errors = sorted(validator.iter_errors(feed), key=lambda e: list(e.absolute_path))
    messages = [
        f"{'/'.join(str(p) for p in e.absolute_path) or '(root)'}: {e.message}" for e in errors
    ]
    if messages:
        return messages
    sources = {row["abbreviation"]: row for row in feed["sources"]}
    if len(sources) != len(feed["sources"]):
        messages.append("sources: duplicate agency abbreviation")
    ces = feed["categorical_exclusions"]
    core = {(r["agency_abbreviation"], r["source_exclusion_id"]): r for r in ces["core_exclusions"]}
    if len(core) != len(ces["core_exclusions"]):
        messages.append("core_exclusions: duplicate composite identity")
    for key, row in core.items():
        source = sources.get(key[0])
        if source is None:
            messages.append(f"core_exclusions: unknown agency {key[0]!r}")
        elif source["authoritative"] != row["authoritative"]:
            messages.append(f"core_exclusions: inconsistent authority for {key!r}")
    adopted_keys = {key for key, row in core.items() if row.get("adopted")}
    for row in list(core.values()) + ces["adoption_relationships"]:
        for error in record_annotation_errors(row, feed["schema_version"]):
            messages.append(f"{row['source_exclusion_id']}: {error}")
        if "ce_core_annotations" in row or "adopted_text_annotations" in row:
            declared = sources.get(row["agency_abbreviation"], {}).get("schema_version")
            if declared not in ANNOTATION_VERSIONS:
                messages.append(
                    "annotated rows require source provenance schema_version 1.2 or later"
                )
        start, end = row.get("effective_from"), row.get("effective_to")
        if start and end and start > end:
            messages.append("effective_from must not follow effective_to")
    # Agency tags (ADR-0023): only from a 1.3 source, and resolved within the agency.
    for abbrev, source in sources.items():
        rows = [row for key, row in core.items() if key[0] == abbrev]
        if "tags" not in source and not any("tags" in row for row in rows):
            continue
        if source.get("schema_version") != TAG_VERSION:
            messages.append(f"{abbrev}: tags require source provenance schema_version 1.3")
        tagged = [(row["source_exclusion_id"], row.get("tags")) for row in rows]
        for location, message in tag_errors(source.get("tags"), tagged):
            messages.append(f"{abbrev} {location}: {message}")
    adoption_keys: set[tuple[str, str]] = set()
    for table in ces:
        if table == "core_exclusions":
            continue
        seen: set[tuple[str, str]] = set()
        for row in ces[table]:
            key = (row["agency_abbreviation"], row["source_exclusion_id"])
            if key not in core:
                messages.append(f"{table}: dangling composite reference {key!r}")
            if table in ("exclusion_details", "adoption_relationships", "classifications"):
                if key in seen:
                    messages.append(f"{table}: duplicate row for {key!r}")
                seen.add(key)
            if table == "adoption_relationships":
                adoption_keys.add(key)
        if table in ("exclusion_conditions", "exclusion_extraordinary_circumstances"):
            id_field = (
                "condition_id"
                if table == "exclusion_conditions"
                else "extraordinary_circumstance_id"
            )
            definitions: dict[tuple[str, str], dict] = {}
            relationships: set[tuple[str, str, str]] = set()
            for row in ces[table]:
                qualifier_id = row.get(id_field)
                if qualifier_id is None:
                    continue
                definition_key = (row["agency_abbreviation"], qualifier_id)
                definition = {
                    k: v
                    for k, v in row.items()
                    if k not in ("agency_abbreviation", "source_exclusion_id")
                }
                if definition_key in definitions and definitions[definition_key] != definition:
                    messages.append(f"{table}: inconsistent shared definition {definition_key!r}")
                definitions[definition_key] = definition
                relationship = (
                    row["agency_abbreviation"],
                    row["source_exclusion_id"],
                    qualifier_id,
                )
                if relationship in relationships:
                    messages.append(f"{table}: duplicate qualifier relationship {relationship!r}")
                relationships.add(relationship)
    if adoption_keys != adopted_keys:
        messages.append(
            "adoption_relationships: adoption rows must correspond exactly to adopted CEs"
        )
    return messages
