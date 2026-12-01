"""Deterministic JSON serialization for published artifacts.

The harvester version-controls its feed in git, so serialization must be stable:
identical input yields a byte-identical file, and a small content change yields a
small diff. Two invariants deliver that:

* **Canonical ordering** — each relational table under ``categorical_exclusions``
  is sorted by its composite identity ``(agency_abbreviation,
  source_exclusion_id)`` and ``sources`` by ``abbreviation``, so order never
  depends on ingest/dict order.
* **Canonical formatting** — sorted keys, 2-space indent, real UTF-8, single
  trailing newline.

This is the single serializer for every JSON artifact the harvester commits.
"""

import json
from typing import Any

# Sort keys for the relational tables in the Aggregate feed. Missing keys sort as
# empty strings so a malformed record never raises during serialization.
_CE_SORT_KEYS = ("agency_abbreviation", "source_exclusion_id")
_SOURCE_SORT_KEY = "abbreviation"

# The relational CE tables under categorical_exclusions, each a list of rows
# carrying the composite identity.
_CE_TABLES = (
    "core_exclusions",
    "exclusion_details",
    "exclusion_conditions",
    "exclusion_extraordinary_circumstances",
    "classifications",
    "adoption_relationships",
)


def _ce_sort_key(ce: dict) -> tuple[str, str, str]:
    # Include condition/circumstance text as a tie-breaker so multiple child rows
    # for the same CE sort deterministically.
    tie = str(ce.get("condition_text", ce.get("circumstance_text", "")))
    return (str(ce.get("agency_abbreviation", "")), str(ce.get("source_exclusion_id", "")), tie)


def canonical_feed(feed: dict) -> dict:
    """Return a copy of ``feed`` with its arrays in canonical order.

    Sorts every relational CE table by ``(agency_abbreviation,
    source_exclusion_id)`` (plus a text tie-breaker for repeatable child rows) and
    ``sources`` by ``abbreviation``. Object-key order is handled at serialization
    time (``sort_keys=True``). Non-destructive.
    """
    out = dict(feed)
    ces = out.get("categorical_exclusions")
    if isinstance(ces, dict):
        ces_out = dict(ces)
        for table in _CE_TABLES:
            if isinstance(ces_out.get(table), list):
                ces_out[table] = sorted(ces_out[table], key=_ce_sort_key)
        out["categorical_exclusions"] = ces_out
    if isinstance(out.get("sources"), list):
        out["sources"] = sorted(out["sources"], key=lambda s: str(s.get(_SOURCE_SORT_KEY, "")))
    return out


def dumps(data: Any, *, canonicalize_feed: bool = False) -> str:
    """Serialize ``data`` deterministically (sorted keys, 2-space, trailing newline).

    When ``canonicalize_feed`` is true and ``data`` is a mapping, its arrays are
    first put in canonical order via :func:`canonical_feed`.
    """
    if canonicalize_feed and isinstance(data, dict):
        data = canonical_feed(data)
    body = json.dumps(data, indent=2, ensure_ascii=False, sort_keys=True)
    return body + "\n"
