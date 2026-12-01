"""Diff engine — compare two feeds keyed by a stable id.

Produces a machine-readable changelog (added / removed / changed records) between
the previous published feed and a freshly built one, making CE removal an explicit
recorded event rather than a silent drop.

Schema-agnostic: a "feed" is a list of record mappings, each carrying an identity
under a configurable ``id_key`` — a single field name or a sequence of field names
for a **composite** key (e.g. the Aggregate identity
``("agency_abbreviation", "source_exclusion_id")``, which prevents ids from
colliding across agencies). Records are compared by deep value equality.
"""

import json
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass, field

DEFAULT_ID_KEY = "source_exclusion_id"

# The Aggregate feed's composite identity.
AGGREGATE_ID_KEY: tuple[str, ...] = ("agency_abbreviation", "source_exclusion_id")

# A key spec is either one field name or a sequence of field names (composite).
IdKey = str | Sequence[str]


def relational_records(feed: dict | None) -> list[dict]:
    """Comparable CE content, including all children and lifecycle states.

    Source-level fetch metadata is intentionally not CE content. Child-row order
    is not meaningful; sorting full JSON also preserves duplicate multiplicity.
    Both sides must use this projection, never the internal flat model/cards.
    """
    if feed is not None and not isinstance(feed, dict):
        raise ValueError("Comparison baseline must be an Aggregate object")
    tables = (feed or {}).get("categorical_exclusions", {})
    if not isinstance(tables, dict):
        raise ValueError("Comparison baseline must use relational tables")
    children = {}
    for table, rows in tables.items():
        if table == "core_exclusions":
            continue
        grouped = {}
        for row in rows:
            key = tuple(row[field] for field in AGGREGATE_ID_KEY)
            grouped.setdefault(key, []).append(deepcopy(row))
        children[table] = grouped
    records = []
    for row in tables.get("core_exclusions", []):
        key = tuple(row[field] for field in AGGREGATE_ID_KEY)
        related = {
            table: sorted(grouped[key], key=lambda r: json.dumps(r, sort_keys=True))
            for table, grouped in children.items()
            if key in grouped
        }
        records.append({**deepcopy(row), "related": related})
    return records


@dataclass(frozen=True)
class ChangedRecord:
    """A record present in both feeds whose value differs.

    ``id`` is the record's identity as a string; for a composite key it is the
    field values joined with ``|`` (e.g. ``"DOE|abc-123"``).
    """

    id: str
    before: dict
    after: dict


@dataclass(frozen=True)
class Diff:
    """The changelog between two feeds."""

    added: list[dict] = field(default_factory=list)
    removed: list[dict] = field(default_factory=list)
    changed: list[ChangedRecord] = field(default_factory=list)
    unchanged_count: int = 0

    @property
    def total_before(self) -> int:
        return self.unchanged_count + len(self.removed) + len(self.changed)

    @property
    def total_after(self) -> int:
        return self.unchanged_count + len(self.added) + len(self.changed)

    @property
    def change_count(self) -> int:
        """Number of records added, removed, or changed."""
        return len(self.added) + len(self.removed) + len(self.changed)

    @property
    def is_empty(self) -> bool:
        return self.change_count == 0

    def to_dict(self) -> dict:
        """Machine-readable changelog."""
        return {
            "added": self.added,
            "removed": self.removed,
            "changed": [{"id": c.id, "before": c.before, "after": c.after} for c in self.changed],
            "summary": {
                "added": len(self.added),
                "removed": len(self.removed),
                "changed": len(self.changed),
                "unchanged": self.unchanged_count,
                "total_before": self.total_before,
                "total_after": self.total_after,
            },
        }


def _key_fields(id_key: IdKey) -> tuple[str, ...]:
    """Normalize a key spec to a tuple of field names."""
    return (id_key,) if isinstance(id_key, str) else tuple(id_key)


def _record_id(record: dict, fields: tuple[str, ...]) -> str:
    """Build a record's string identity from one or more fields.

    A composite id joins the field values with ``|``. Raises :class:`KeyError`
    if any key field is absent (fail-closed — no silent None keys).
    """
    parts: list[str] = []
    for f in fields:
        if f not in record:
            raise KeyError(f"record missing id key {f!r}: {record!r}")
        parts.append(str(record[f]))
    return "|".join(parts)


def _index(records: list[dict], fields: tuple[str, ...]) -> dict[str, dict]:
    index: dict[str, dict] = {}
    for record in records:
        rid = _record_id(record, fields)
        if rid in index:
            raise ValueError(f"duplicate id {rid!r} in feed")
        index[rid] = record
    return index


def diff_feeds(
    before: list[dict] | None,
    after: list[dict],
    *,
    id_key: IdKey = DEFAULT_ID_KEY,
) -> Diff:
    """Compare two record lists keyed by ``id_key``.

    ``id_key`` is a single field name or a sequence of field names (composite key,
    e.g. the Aggregate identity ``("agency_abbreviation", "source_exclusion_id")``).
    ``before`` may be ``None`` (first run) — then every record is "added".
    """
    fields = _key_fields(id_key)
    before = before or []
    before_idx = _index(before, fields)
    after_idx = _index(after, fields)

    before_ids = set(before_idx)
    after_ids = set(after_idx)

    added = [after_idx[i] for i in after_ids - before_ids]
    removed = [before_idx[i] for i in before_ids - after_ids]

    changed: list[ChangedRecord] = []
    unchanged = 0
    for rid in before_ids & after_ids:
        b, a = before_idx[rid], after_idx[rid]
        if b == a:
            unchanged += 1
        else:
            changed.append(ChangedRecord(id=rid, before=b, after=a))

    # Stable ordering for reproducible changelogs (by the string identity).
    added.sort(key=lambda r: _record_id(r, fields))
    removed.sort(key=lambda r: _record_id(r, fields))
    changed.sort(key=lambda c: c.id)

    return Diff(added=added, removed=removed, changed=changed, unchanged_count=unchanged)


def exceeds_threshold(diff: Diff, *, max_change_ratio: float) -> bool:
    """True if the diff changes more than ``max_change_ratio`` of the prior feed.

    With no prior records (first run), the gate never trips.
    """
    if diff.total_before == 0:
        return False
    return (diff.change_count / diff.total_before) > max_change_ratio
