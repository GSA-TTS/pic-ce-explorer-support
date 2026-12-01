"""Check every agency file in ce-data and review-app/agencies.

Each file must pass the CE catalog schema and CE Explorer's source rules, and
every adopted CE must point at a CE that exists in the named agency's file.
"""
import json
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent
REPO = APP.parent
sys.path.insert(0, str(APP / "ce-explorer/harvester/src"))
from ce_harvester.validator import validate_source  # noqa: E402
from jsonschema import Draft202012Validator  # noqa: E402

schema = Draft202012Validator(json.loads((REPO / "ce-data/standard/categorical-exclusions.schema.json").read_text()))
published = sorted((REPO / "ce-data/agencies").glob("*/source.json"))
ids = {p.parent.name: {r["source_exclusion_id"] for r in json.loads(p.read_text())["categorical_exclusions"]["core_exclusions"]} for p in published}
failures = 0
for path in published + sorted((APP / "agencies").glob("*/source.json")):
    body = path.read_bytes()
    doc = json.loads(body)
    problems = [f"schema: {e.message[:140]}" for e in list(schema.iter_errors(doc))[:5]]
    problems += [f"{e.code}: {e.message[:140]}" for e in validate_source(body, expected_abbreviation=path.parent.name).errors[:5]]
    for row in doc.get("adopted_categorical_exclusions", []):
        origin = row["adopted_from_agency_abbreviation"]
        if row["adopted_from_source_exclusion_id"] not in ids.get(origin, ()):
            problems.append(f"adoption {row['source_exclusion_id']} points at a CE that is not in {origin}'s file")
    if problems:
        failures += 1
        print(f"FAIL {path.relative_to(REPO)}")
        for p in problems[:8]:
            print("    ", p)
print(f"{len(published)} agency files and {len(list((APP / 'agencies').glob('*/source.json')))} department review files checked; {failures} failed")
sys.exit(1 if failures else 0)
