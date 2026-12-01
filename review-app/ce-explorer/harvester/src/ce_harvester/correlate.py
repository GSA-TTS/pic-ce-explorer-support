"""Adoption correlation stage.

After the Aggregate CE set is assembled, this stage links each adopted CE back to
the *original* CE it was adopted from — for enrichment only. The adopting agency
supplies the lineage in Source (``adopted_from_agency_abbreviation`` +
``adopted_from_source_exclusion_id`` + a snapshotted ``adopted_text``, carried into
the Aggregate ``adoption`` block); this stage resolves that lineage to a concrete
``resolved_source_exclusion_id`` when the original CE is present in the same
assembled set.

Match model (ADR-0005, revised — CEQ issues/guides all ``source_exclusion_id``s,
ADR-0003):

* **Match key** = the originating agency's stable id:
  ``(adopted_from_agency_abbreviation, adopted_from_source_exclusion_id)``
  against every CE's ``(agency_abbreviation, source_exclusion_id)``.
* **Match** → set ``adoption.resolved_source_exclusion_id`` to the original CE's id.
* **No match** → the CE still publishes, unlinked (expected — the originating agency
  may not be harvested yet, or the legacy id has not yet been reissued by CEQ).
* **Originating agency present but its id absent** → a tracked warning for review.

This is a direct **id lookup** — no citation canonicalization, no fuzzy matching,
no ambiguity heuristics. Because CEQ governs the id space, the join key is stable
and unique; there is no citation-drift failure mode.

Best-effort, order-independent, never blocks publishing, and never mutates
agency-owned text — it only adds the ``resolved_source_exclusion_id`` link.
"""

from dataclasses import dataclass, field

# Fields on a flattened Aggregate CE (see aggregate._flatten_ce).
_ID = "source_exclusion_id"
_AGENCY = "agency_abbreviation"


@dataclass
class CorrelationReport:
    """What the correlation stage could and could not link."""

    linked: list[tuple[str, str]] = field(default_factory=list)  # (adopted id, resolved id)
    unlinked_ids: list[str] = field(default_factory=list)  # adopted CE, originating agency absent
    near_miss_ids: list[str] = field(default_factory=list)  # agency present, origin id not found

    @property
    def clean(self) -> bool:
        """True when every adopted CE resolved (no near-misses, none unlinked)."""
        return not self.unlinked_ids and not self.near_miss_ids

    def to_dict(self) -> dict:
        return {
            "linked": len(self.linked),
            "unlinked_ids": sorted(self.unlinked_ids),
            "near_miss_ids": sorted(self.near_miss_ids),
        }


def correlate_adoptions(aggregate_ces: list[dict]) -> CorrelationReport:
    """Resolve adoption lineage to concrete ids across the assembled CE set.

    Mutates the adopted CEs' ``adoption`` block in place, setting
    ``resolved_source_exclusion_id`` when the originating CE (identified by the
    agency-supplied ``adopted_from_source_exclusion_id``) is present. Returns a
    :class:`CorrelationReport`.

    Order-independent: the full set is indexed by composite identity first, so a
    CE adopted from an agency that appears *later* in the list still resolves.
    """
    report = CorrelationReport()

    # Index every CE by its composite identity (agency, source_exclusion_id).
    # CEQ-governed ids are unique per agency, so there is no collision to guard.
    by_key: dict[tuple[str, str], str] = {}
    agencies_present: set[str] = set()
    for ce in aggregate_ces:
        agency = ce.get(_AGENCY)
        ce_id = ce.get(_ID)
        if not (isinstance(agency, str) and isinstance(ce_id, str)):
            continue
        agencies_present.add(agency)
        by_key[(agency, ce_id)] = ce_id

    for ce in aggregate_ces:
        if not ce.get("adopted"):
            continue
        adoption = ce.get("adoption")
        if not isinstance(adoption, dict):
            continue  # schema guarantees this exists for adopted CEs; be defensive.

        from_agency = adoption.get("adopted_from_agency_abbreviation")
        from_id = adoption.get("adopted_from_source_exclusion_id")
        adopted_id = ce.get(_ID)
        if not isinstance(from_agency, str) or not isinstance(from_id, str):
            continue

        # A CE cannot be adopted from itself.
        resolved = by_key.get((from_agency, from_id))
        if resolved is not None and (from_agency, from_id) != (ce.get(_AGENCY), adopted_id):
            adoption["resolved_source_exclusion_id"] = resolved
            if isinstance(adopted_id, str):
                report.linked.append((adopted_id, resolved))
        elif from_agency in agencies_present:
            # Originating agency IS in the set but that id is not present — a
            # near-miss worth a human's eyes (id drift, or a not-yet-reissued
            # legacy id the agency pointed at).
            if isinstance(adopted_id, str):
                report.near_miss_ids.append(adopted_id)
        else:
            # Originating agency not harvested (yet) — expected, not an anomaly.
            if isinstance(adopted_id, str):
                report.unlinked_ids.append(adopted_id)

    return report
