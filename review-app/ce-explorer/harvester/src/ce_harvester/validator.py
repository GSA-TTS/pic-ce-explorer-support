"""Source validation.

Validates an agency-hosted CE file against the canonical **Source** contract
(``schema/ce-source.schema.json``, relational shape — ADR-0011) and enforces the
referential rules JSON Schema cannot express:

1. **Structural** — Draft 2020-12 validation of the relational shape.
2. **Unique ids within core_exclusions** — no two core rows share a
   ``source_exclusion_id``.
3. **Child rows reference an existing core id** — every ``source_exclusion_id`` in
   a detail/condition/extraordinary-circumstance/adoption row exists in
   ``core_exclusions``.
4. **Adoption completeness** — a core row with ``adopted: true`` MUST have exactly
   one matching ``adopted_categorical_exclusions`` row (carrying the CEQ-issued
   ``adopted_from_source_exclusion_id`` join key + snapshotted ``adopted_text``);
   conversely an adoption row's core must have ``adopted: true``.
5. **Registry abbreviation match** — ``agency.abbreviation`` matches the registry
   entry the file was fetched under.
6. **Schema version N / N-1** — a file declaring an unsupported ``schema_version``
   is rejected.
7. **id-drift warning** — when a CE's ``source_exclusion_id`` changes between runs
   for the same citation, that is a *warning*, not a hard failure.
8. **PII-shape guard** — unexpected PII-shaped content (SSN, email) is a *warning*.
9. **Agency tags (1.3, ADR-0023)** — ``tag_id`` is unique in the top-level ``tags``
   list, every ``tag_id`` on a CE is defined there, a CE lists each tag once, and
   tags appear only in a file that declares version 1.3.

Fail-closed: structural or referential **errors** mean the file does not validate
and MUST NOT be published; the caller retains last-good and opens a tracked issue.
Warnings never block.
"""

import json
import re
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

from ce_harvester.contract import TAG_VERSION, tag_errors
from ce_harvester.text_annotations import record_annotation_errors

# 1.2 adds deletion annotations and 1.3 agency tags; every earlier version stays
# accepted unchanged, so no publisher has to migrate.
SUPPORTED_SCHEMA_VERSIONS: frozenset[str] = frozenset({"1.0", "1.1", "1.2", "1.3"})

# The canonical Source schema lives under ``harvester/schema/``, resolved relative
# to the harvester root. Callers may override via ``schema_path``.
_DEFAULT_SCHEMA_PATH = Path(__file__).resolve().parents[2] / "schema" / "ce-source.schema.json"

# PII-shape heuristics (guard only — CE text should never contain these).
_SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")


class SchemaLoadError(RuntimeError):
    """Raised when the Source schema itself cannot be loaded or is malformed."""


@dataclass(frozen=True)
class ValidationMessage:
    """One validation finding — an error (blocks) or a warning (tracked)."""

    code: str  # e.g. "schema", "duplicate_id", "abbreviation_mismatch", "id_drift", "pii_shape"
    message: str
    location: str = ""  # JSON path or CE id, when known


@dataclass
class ValidationResult:
    """Outcome of validating one Source file."""

    abbreviation: str | None = None
    errors: list[ValidationMessage] = field(default_factory=list)
    warnings: list[ValidationMessage] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        """True when there are no blocking errors (warnings do not fail a file)."""
        return not self.errors

    def add_error(self, code: str, message: str, location: str = "") -> None:
        self.errors.append(ValidationMessage(code=code, message=message, location=location))

    def add_warning(self, code: str, message: str, location: str = "") -> None:
        self.warnings.append(ValidationMessage(code=code, message=message, location=location))


@cache
def _load_validator(schema_path: str) -> Draft202012Validator:
    path = Path(schema_path)
    try:
        schema = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SchemaLoadError(f"cannot load Source schema at {path}: {exc}") from exc
    try:
        Draft202012Validator.check_schema(schema)
    except Exception as exc:  # jsonschema.exceptions.SchemaError
        raise SchemaLoadError(
            f"Source schema at {path} is not a valid Draft 2020-12 schema: {exc}"
        ) from exc
    return Draft202012Validator(schema, format_checker=FormatChecker())


def parse_source(body: bytes | str) -> dict:
    """Parse a raw Source payload into a mapping.

    Raises :class:`ValueError` on non-JSON or a non-object top level so the caller
    records a structural error rather than crashing (fail-closed).
    """
    text = body.decode("utf-8") if isinstance(body, bytes) else body
    try:
        doc = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"payload is not valid JSON: {exc}") from exc
    if not isinstance(doc, dict):
        raise ValueError(f"Source file top level must be a JSON object, got {type(doc).__name__}")
    return doc


def _scan_pii(ce: dict) -> list[str]:
    """Return a list of PII-shape hits found in a CE's text fields."""
    hits: list[str] = []
    for field_name in ("text", "intro_text", "header"):
        value = ce.get(field_name)
        if not isinstance(value, str):
            continue
        if _SSN_RE.search(value):
            hits.append(f"{field_name}: SSN-shaped value")
        if _EMAIL_RE.search(value):
            hits.append(f"{field_name}: email-shaped value")
    return hits


def validate_source(
    body: bytes | str,
    *,
    expected_abbreviation: str | None = None,
    previous_ids_by_citation: dict[str, str] | None = None,
    schema_path: str | Path = _DEFAULT_SCHEMA_PATH,
) -> ValidationResult:
    """Validate one Source file. See module docstring for the rule set.

    ``expected_abbreviation`` is the registry abbreviation the file was fetched
    under; a mismatch is an error. ``previous_ids_by_citation`` maps
    ``citation -> id`` from the last accepted run; a changed id for a known
    citation raises an id-drift *warning*.
    """
    result = ValidationResult()

    # Parse (structural, fail-closed).
    try:
        doc = parse_source(body)
    except ValueError as exc:
        result.add_error("parse", str(exc))
        return result

    # Schema version gate — check before structural validation so an unsupported
    # version is reported clearly rather than as a `const` mismatch.
    declared_version = doc.get("schema_version")
    if isinstance(declared_version, str) and declared_version not in SUPPORTED_SCHEMA_VERSIONS:
        result.add_error(
            "schema_version",
            f"unsupported schema_version {declared_version!r}; "
            f"supported: {sorted(SUPPORTED_SCHEMA_VERSIONS)}",
            location="schema_version",
        )
        return result

    # Say plainly that tags need 1.3; the schema reports it only as a false schema.
    if declared_version != TAG_VERSION and _has_tags(doc):
        result.add_error(
            "tag_version",
            f"tags require schema_version {TAG_VERSION}; this file declares {declared_version!r}",
            location="schema_version",
        )

    # Structural validation (Draft 2020-12, incl. adopted -> adopted_from if/then).
    validator = _load_validator(str(schema_path))
    schema_errors = sorted(validator.iter_errors(doc), key=lambda e: list(e.absolute_path))
    for err in schema_errors:
        loc = "/".join(str(p) for p in err.absolute_path) or "(root)"
        result.add_error("schema", err.message, location=loc)

    # Record the file's declared abbreviation for the caller's transcript.
    agency = doc.get("agency")
    if isinstance(agency, dict) and isinstance(agency.get("abbreviation"), str):
        result.abbreviation = agency["abbreviation"]

    # Referential rule: agency.abbreviation matches the registry entry.
    if expected_abbreviation is not None and result.abbreviation is not None:
        if result.abbreviation != expected_abbreviation:
            result.add_error(
                "abbreviation_mismatch",
                f"agency.abbreviation {result.abbreviation!r} does not match the registry "
                f"entry {expected_abbreviation!r} this file was fetched under",
                location="agency/abbreviation",
            )

    # Referential rules over the relational tables.
    if result.errors:
        return result

    ces = doc.get("categorical_exclusions")
    if isinstance(ces, dict):
        core_rows = ces.get("core_exclusions")
        core_ids: set[str] = set()
        adopted_ids: set[str] = set()
        if isinstance(core_rows, list):
            for idx, core in enumerate(core_rows):
                if not isinstance(core, dict):
                    continue
                ce_id = core.get("source_exclusion_id")
                if isinstance(ce_id, str):
                    if ce_id in core_ids:
                        result.add_error(
                            "duplicate_id",
                            f"duplicate source_exclusion_id {ce_id!r} in core_exclusions "
                            f"(ids must be unique)",
                            location=f"categorical_exclusions/core_exclusions/{idx}/source_exclusion_id",
                        )
                    core_ids.add(ce_id)
                    if core.get("adopted"):
                        adopted_ids.add(ce_id)

                # id-drift warning: same citation, different id vs. last run.
                citation = core.get("citation")
                if (
                    previous_ids_by_citation is not None
                    and isinstance(citation, str)
                    and isinstance(ce_id, str)
                    and citation in previous_ids_by_citation
                    and previous_ids_by_citation[citation] != ce_id
                ):
                    result.add_warning(
                        "id_drift",
                        f"id for citation {citation!r} changed from "
                        f"{previous_ids_by_citation[citation]!r} to {ce_id!r} "
                        f"(same real-world CE should keep a stable id)",
                        location=f"categorical_exclusions/core_exclusions/{idx}/source_exclusion_id",
                    )

                # PII-shape guard on the core text: warn, do not block.
                for hit in _scan_pii({"text": core.get("ce_core")}):
                    result.add_warning(
                        "pii_shape",
                        f"unexpected PII-shaped content in CE {ce_id!r}: {hit}",
                        location=f"categorical_exclusions/core_exclusions/{idx}",
                    )
                _validate_effective_dates(
                    core, result, f"categorical_exclusions/core_exclusions/{idx}"
                )

        # Child rows must reference an existing core id.
        child_tables = (
            ("exclusion_details", ces.get("exclusion_details")),
            ("exclusion_conditions", ces.get("exclusion_conditions")),
            (
                "exclusion_extraordinary_circumstances",
                ces.get("exclusion_extraordinary_circumstances"),
            ),
        )
        for table_name, rows in child_tables:
            if not isinstance(rows, list):
                continue
            detail_ids: set[str] = set()
            for idx, row in enumerate(rows):
                if not isinstance(row, dict):
                    continue
                ref = row.get("source_exclusion_id")
                if table_name == "exclusion_details" and ref in detail_ids:
                    result.add_error(
                        "duplicate_detail",
                        f"more than one detail row for {ref!r}",
                        location=f"categorical_exclusions/{table_name}/{idx}",
                    )
                detail_ids.add(ref)
                if isinstance(ref, str) and ref not in core_ids:
                    result.add_error(
                        "dangling_reference",
                        f"{table_name}[{idx}] references source_exclusion_id {ref!r} "
                        f"with no matching core_exclusions row",
                        location=f"categorical_exclusions/{table_name}/{idx}/source_exclusion_id",
                    )

        for table_name, id_key in (
            ("exclusion_conditions", "condition_id"),
            ("exclusion_extraordinary_circumstances", "extraordinary_circumstance_id"),
        ):
            _validate_qualifier_definitions(ces.get(table_name, []), id_key, table_name, result)

        # Adoption completeness: adopted core <-> adoption row, both directions.
        adoption_rows = doc.get("adopted_categorical_exclusions")
        adoption_ids: set[str] = set()
        if isinstance(adoption_rows, list):
            for idx, row in enumerate(adoption_rows):
                if not isinstance(row, dict):
                    continue
                ref = row.get("source_exclusion_id")
                if isinstance(ref, str):
                    if ref in adoption_ids:
                        result.add_error(
                            "duplicate_adoption",
                            f"more than one adoption lineage row for {ref!r}",
                            location=f"adopted_categorical_exclusions/{idx}",
                        )
                    adoption_ids.add(ref)
                    if ref not in core_ids:
                        result.add_error(
                            "dangling_reference",
                            f"adopted_categorical_exclusions[{idx}] references "
                            f"source_exclusion_id {ref!r} with no matching core_exclusions row",
                            location=f"adopted_categorical_exclusions/{idx}/source_exclusion_id",
                        )
                    elif ref not in adopted_ids:
                        result.add_error(
                            "adoption_mismatch",
                            f"adopted_categorical_exclusions[{idx}] for {ref!r} but its "
                            f"core_exclusions row is not marked adopted=true",
                            location=f"adopted_categorical_exclusions/{idx}",
                        )
                _validate_effective_dates(row, result, f"adopted_categorical_exclusions/{idx}")
        # Every adopted core must have a lineage row.
        for missing in sorted(adopted_ids - adoption_ids):
            result.add_error(
                "adoption_mismatch",
                f"core CE {missing!r} has adopted=true but no adopted_categorical_exclusions row",
                location="adopted_categorical_exclusions",
            )

    core_rows = ces.get("core_exclusions", [])
    tagged = [
        (f"categorical_exclusions/core_exclusions/{idx}", row.get("tags"))
        for idx, row in enumerate(core_rows)
    ]
    for location, message in tag_errors(doc.get("tags"), tagged):
        result.add_error("tag", message, location=location)

    for table, rows in (
        ("categorical_exclusions/core_exclusions", core_rows),
        ("adopted_categorical_exclusions", doc.get("adopted_categorical_exclusions", [])),
    ):
        for idx, row in enumerate(rows):
            for error in record_annotation_errors(row, declared_version):
                result.add_error("text_annotation", error, location=f"{table}/{idx}")
    return result


def _has_tags(doc: dict) -> bool:
    """True when the file defines tags or any core row carries them."""
    ces = doc.get("categorical_exclusions")
    rows = ces.get("core_exclusions") if isinstance(ces, dict) else None
    return "tags" in doc or any(
        isinstance(row, dict) and "tags" in row for row in (rows if isinstance(rows, list) else [])
    )


def _validate_effective_dates(row: dict, result: ValidationResult, location: str) -> None:
    """Dates have passed format validation; ISO dates compare chronologically."""
    start, end = row.get("effective_from"), row.get("effective_to")
    if start and end and start > end:
        result.add_error(
            "effective_dates", "effective_from must not follow effective_to", location=location
        )


def _validate_qualifier_definitions(
    rows: list[dict], id_key: str, table: str, result: ValidationResult
) -> None:
    definitions: dict[str, dict] = {}
    relationships: set[tuple[str, str]] = set()
    for idx, row in enumerate(rows):
        qualifier_id = row.get(id_key)
        if qualifier_id is None:
            continue
        definition = {k: v for k, v in row.items() if k != "source_exclusion_id"}
        if qualifier_id in definitions and definitions[qualifier_id] != definition:
            result.add_error(
                "qualifier_definition",
                f"inconsistent shared definition for {qualifier_id!r}",
                location=f"categorical_exclusions/{table}/{idx}",
            )
        definitions[qualifier_id] = definition
        key = (row["source_exclusion_id"], qualifier_id)
        if key in relationships:
            result.add_error(
                "duplicate_relationship",
                f"duplicate qualifier relationship {key!r}",
                location=f"categorical_exclusions/{table}/{idx}",
            )
        relationships.add(key)
