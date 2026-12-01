"""Offline bootstrap import and integrity-checked per-agency legacy seeds.

The historical single-LEGACY converter remains for explicit old-file callers.
This migration reuses existing IDs; it never generates or citation-matches them.
"""

import argparse
import hashlib
import json
import re
from pathlib import Path

from ce_harvester.aggregate import SourceInput, SourceProvenance
from ce_harvester.legacy import (
    LEGACY_LEGAL_REFERENCE_CITATION,
    LEGACY_LEGAL_REFERENCE_URL,
    LEGACY_SOURCE_URL,
    _convert_legacy_row,
)
from ce_harvester.overlay import Overlay
from ce_harvester.serialize import dumps
from ce_harvester.validator import validate_source

_ALIASES = {"HUD - HUD(RE)": "HUD-HUDRE"}
# Shown on CE pages as the identity issuer. Status stays "bootstrap": the IDs
# come from the 2025 CEQ-compiled baseline, not formal CEQ issuance.
SEED_ISSUER = "CEQ Baseline (2025)"
# The bootstrap identities are committed here; where they were first generated
# is kept as provenance only.
BOOTSTRAP_PATH = "registry/legacy/bootstrap/exclusions.relational.json"
BOOTSTRAP_ORIGIN = {
    "repository": "https://github.com/direwolfvm/ce-explorer-reborn",
    "commit": "6004897af7fcd584a2b799111275c48030544e62",
    "path": "data/relational/exclusions.relational.json",
}


def agency_abbreviation(unit: str) -> str:
    abbreviation = _ALIASES.get(unit, re.sub(r"\s*-\s*", "-", unit.strip()).upper())
    if not re.fullmatch(r"[A-Z][A-Z0-9-]*", abbreviation):
        raise ValueError(f"Unmapped legacy agency unit: {unit!r}")
    return abbreviation


def build_seed_import(
    raw_body: bytes, bootstrap_body: bytes, origin: dict = BOOTSTRAP_ORIGIN
) -> tuple[dict, dict]:
    """Return seeds + manifest after exact, total one-to-one evidence checks."""
    raw = json.loads(raw_body)["exclusions"]
    bootstrap = json.loads(bootstrap_body)["categorical_exclusions"]
    cores = {row["source_exclusion_id"]: row for row in bootstrap["core_exclusions"]}
    details = {row["source_exclusion_id"]: row for row in bootstrap["exclusion_details"]}
    if len(cores) != len(raw) or len(cores) != len(bootstrap["core_exclusions"]):
        raise ValueError("Bootstrap must cover every frozen CE exactly once")
    if len(details) != len(cores) or len(details) != len(bootstrap["exclusion_details"]):
        raise ValueError("Bootstrap details must cover every identity exactly once")
    by_legacy = {}
    for ce_id, detail in details.items():
        match = re.search(r"(?:^|\n)Legacy structured ID: ([^\n]+)", detail.get("intro_text", ""))
        if not match or match[1] in by_legacy:
            raise ValueError("Missing or duplicate bootstrap legacy identity evidence")
        by_legacy[match[1]] = ce_id
    seeds, records, seen, owners = {}, [], set(), {}
    for row in raw:
        legacy_id = row["structuredID"]
        if legacy_id in seen or legacy_id not in by_legacy:
            raise ValueError(f"Missing or duplicate legacy identity: {legacy_id}")
        seen.add(legacy_id)
        ce_id = by_legacy[legacy_id]
        unit, name = row["unit"], row["longUnit"]
        agency_line = f"Agency: {name} ({unit})"
        if agency_line not in details[ce_id]["intro_text"].splitlines():
            raise ValueError(f"Bootstrap agency evidence mismatch: {legacy_id}")
        if cores[ce_id]["ce_core"].strip() != row["exclusion"].strip():
            raise ValueError(f"Bootstrap text mismatch: {legacy_id}")
        abbrev = agency_abbreviation(unit)
        if abbrev in owners and owners[abbrev] != (unit, name):
            raise ValueError(f"Conflicting legacy agency labels: {abbrev}")
        owners[abbrev] = (unit, name)
        if abbrev not in seeds:
            seeds[abbrev] = {
                "schema_version": "1.1",
                "agency": {
                    "abbreviation": abbrev,
                    "name": name,
                    "legal_reference": {
                        "citation": LEGACY_LEGAL_REFERENCE_CITATION,
                        "url": LEGACY_LEGAL_REFERENCE_URL,
                    },
                },
                "catalog": {"scope": "agency", "is_complete_catalog": False},
                "categorical_exclusions": {
                    "core_exclusions": [],
                    "exclusion_details": [],
                    "exclusion_conditions": [],
                    "exclusion_extraordinary_circumstances": [],
                },
            }
        fragment = _convert_legacy_row(row)
        fragment["core"]["source_exclusion_id"] = ce_id
        fragment["core"]["identity"] = {
            "status": "bootstrap",
            "legacy_ids": [legacy_id],
            "issuer": SEED_ISSUER,
        }
        tables = seeds[abbrev]["categorical_exclusions"]
        tables["core_exclusions"].append(fragment["core"])
        if fragment["detail"]:
            tables["exclusion_details"].append({**fragment["detail"], "source_exclusion_id": ce_id})
        tables["exclusion_extraordinary_circumstances"].extend(
            {**ec, "source_exclusion_id": ce_id} for ec in fragment["ec_rows"]
        )
        records.append(
            {
                "legacy_id": legacy_id,
                "agency_abbreviation": abbrev,
                "source_exclusion_id": ce_id,
            }
        )
    if seen != set(by_legacy):
        raise ValueError("Bootstrap contains unmapped records")
    for abbreviation, seed in seeds.items():
        for rows in seed["categorical_exclusions"].values():
            rows.sort(key=lambda row: row["source_exclusion_id"])
        result = validate_source(dumps(seed), expected_abbreviation=abbreviation)
        if not result.ok:
            raise ValueError(f"Invalid generated seed {abbreviation}: {result.errors}")
    manifest = {
        "description": (
            "Exact prototype bootstrap identities; not formal CEQ issuance or agency attestation."
        ),
        "source_repository": "https://github.com/GSA-TTS/pic-ce-explorer",
        "bootstrap_path": f"harvester/{BOOTSTRAP_PATH}",
        "bootstrap_origin": dict(origin),
        "bootstrap_sha256": hashlib.sha256(bootstrap_body).hexdigest(),
        "frozen_sha256": hashlib.sha256(raw_body).hexdigest(),
        "seed_sha256": {
            a: hashlib.sha256(dumps(s).encode()).hexdigest() for a, s in sorted(seeds.items())
        },
        "records": sorted(records, key=lambda row: (row["agency_abbreviation"], row["legacy_id"])),
    }
    return seeds, manifest


def load_seed_inputs(directory: Path, generated_at: str) -> list[SourceInput]:
    """Reject a missing, corrupt or incomplete seed set before any publishing."""
    manifest = json.loads((directory / "identity-crosswalk.json").read_bytes())
    raw = (directory / "exclusions.legacy.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != manifest["frozen_sha256"]:
        raise ValueError("Frozen compendium hash does not match the seed manifest")
    raw_rows = json.loads(raw)["exclusions"]
    raw_by_id = {row["structuredID"]: row for row in raw_rows}
    expected, found, legacy_ids, inputs = set(), set(), set(), []
    for row in manifest["records"]:
        key = (row["agency_abbreviation"], row["source_exclusion_id"])
        old = row["legacy_id"]
        if key in expected or old in legacy_ids:
            raise ValueError("Duplicate identity in seed manifest")
        if old not in raw_by_id or key[0] != agency_abbreviation(raw_by_id[old]["unit"]):
            raise ValueError("Seed manifest has an unknown or incorrect agency mapping")
        legacy_ids.add(old)
        expected.add(key)
    if len(raw_by_id) != len(raw_rows) or legacy_ids != set(raw_by_id):
        raise ValueError("Seed manifest does not cover the frozen compendium")
    for abbreviation, digest in sorted(manifest["seed_sha256"].items()):
        if not re.fullmatch(r"[A-Z][A-Z0-9-]*", abbreviation):
            raise ValueError("Invalid seed filename in manifest")
        body = (directory / f"{abbreviation}.json").read_bytes()
        if hashlib.sha256(body).hexdigest() != digest:
            raise ValueError(f"Seed hash mismatch: {abbreviation}")
        doc = json.loads(body)
        validation = validate_source(body, expected_abbreviation=abbreviation)
        if not validation.ok or not doc["agency"].get("name"):
            raise ValueError(f"Invalid legacy seed: {abbreviation}")
        found.update(
            (abbreviation, row["source_exclusion_id"])
            for row in doc["categorical_exclusions"]["core_exclusions"]
        )
        provenance = SourceProvenance(
            abbreviation,
            doc["agency"]["name"],
            LEGACY_SOURCE_URL,
            generated_at,
            digest,
            doc["schema_version"],
            authoritative=False,
            source_type="legacy_seed",
        )
        inputs.append(SourceInput(provenance, body, Overlay(abbreviation, {}), is_seed=True))
    if found != expected:
        raise ValueError("Seed identities do not match the complete manifest")
    return inputs


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--legacy", type=Path, default=Path("registry/legacy/exclusions.legacy.json")
    )
    parser.add_argument("--bootstrap", type=Path, default=Path(BOOTSTRAP_PATH))
    parser.add_argument("--output", type=Path, default=Path("registry/legacy"))
    args = parser.parse_args(argv)
    seeds, manifest = build_seed_import(args.legacy.read_bytes(), args.bootstrap.read_bytes())
    args.output.mkdir(parents=True, exist_ok=True)
    for abbreviation, seed in sorted(seeds.items()):
        (args.output / f"{abbreviation}.json").write_text(dumps(seed), encoding="utf-8")
    (args.output / "identity-crosswalk.json").write_text(dumps(manifest), encoding="utf-8")
    print(f"Imported {len(manifest['records'])} existing identities into {len(seeds)} seeds")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
