"""PIC enrichment overlay & merge.

The agency-hosted Source file carries only the agency-owned layer (metadata, CE
text, conditions, extraordinary circumstances, and adoption lineage). The
PIC-curated enrichment layer lives under ``overlay/<ABBREV>.json`` and is joined
onto the validated agency data by ``source_exclusion_id``.

The overlay carries ``classifications`` — a ``category`` plus free-form ``tags``
per CE. The adoption *link* is not an overlay concern (lineage is agency-owned;
correlation is a separate stage).

Merge posture:

* **Non-destructive** — merge attaches a ``classification`` block to each matching
  CE; it never rewrites agency-owned text.
* **Reconciliation, not silent drops** — every mismatch is reported:
    - an overlay row whose id has no upstream CE → *orphan overlay*;
    - a CE with no overlay row → *missing enrichment*.
  Both surface as tracked issues; neither blocks publishing.
"""

import json
from dataclasses import dataclass, field
from pathlib import Path

# Overlay files live at the repo root under overlay/, one per agency abbreviation.
DEFAULT_OVERLAY_DIR = Path("overlay")

# The CE identity key, shared with the diff engine.
ID_KEY = "source_exclusion_id"


class OverlayError(ValueError):
    """Raised when an overlay file is missing, malformed, or internally inconsistent."""


@dataclass(frozen=True)
class Classification:
    """One PIC-curated classification for a CE, keyed by ``source_exclusion_id``."""

    source_exclusion_id: str
    category: str
    tags: tuple[str, ...] = ()

    def to_dict(self) -> dict:
        """The block attached to a merged CE (id omitted — it is the join key)."""
        return {"category": self.category, "tags": list(self.tags)}


@dataclass(frozen=True)
class Overlay:
    """The PIC enrichment overlay for one agency."""

    abbreviation: str
    classifications: dict[str, Classification]  # keyed by source_exclusion_id


@dataclass
class ReconciliationReport:
    """What the merge could and could not reconcile."""

    abbreviation: str
    matched_ids: list[str] = field(default_factory=list)
    orphan_overlay_ids: list[str] = field(default_factory=list)  # overlay id, no upstream CE
    missing_enrichment_ids: list[str] = field(default_factory=list)  # CE id, no overlay

    @property
    def clean(self) -> bool:
        """True when every overlay row matched and every CE was enriched."""
        return not self.orphan_overlay_ids and not self.missing_enrichment_ids

    def to_dict(self) -> dict:
        return {
            "abbreviation": self.abbreviation,
            "matched": len(self.matched_ids),
            "orphan_overlay_ids": sorted(self.orphan_overlay_ids),
            "missing_enrichment_ids": sorted(self.missing_enrichment_ids),
        }


def _parse_classification(abbrev: str, index: int, raw: object) -> Classification:
    if not isinstance(raw, dict):
        raise OverlayError(
            f"overlay[{abbrev}].classifications[{index}] must be a mapping, "
            f"got {type(raw).__name__}"
        )

    ce_id = raw.get(ID_KEY)
    if not isinstance(ce_id, str) or not ce_id.strip():
        raise OverlayError(
            f"overlay[{abbrev}].classifications[{index}] missing non-empty {ID_KEY!r}"
        )

    category = raw.get("category")
    if not isinstance(category, str) or not category.strip():
        raise OverlayError(
            f"overlay[{abbrev}].classifications[{index}] ({ce_id}) missing non-empty 'category'"
        )

    tags_raw = raw.get("tags", [])
    if not isinstance(tags_raw, list) or not all(isinstance(t, str) for t in tags_raw):
        raise OverlayError(
            f"overlay[{abbrev}].classifications[{index}] ({ce_id}) 'tags' must be a list of strings"
        )

    return Classification(source_exclusion_id=ce_id, category=category, tags=tuple(tags_raw))


def parse_overlay(abbreviation: str, body: bytes | str) -> Overlay:
    """Parse a raw overlay payload for one agency.

    Fail-closed: malformed JSON, a bad shape, or a duplicate id within the overlay
    raises :class:`OverlayError` rather than silently dropping rows.
    """
    text = body.decode("utf-8") if isinstance(body, bytes) else body
    try:
        doc = json.loads(text)
    except json.JSONDecodeError as exc:
        raise OverlayError(f"overlay[{abbreviation}] is not valid JSON: {exc}") from exc

    if not isinstance(doc, dict):
        raise OverlayError(f"overlay[{abbreviation}] top level must be a JSON object")

    rows = doc.get("classifications", [])
    if not isinstance(rows, list):
        raise OverlayError(f"overlay[{abbreviation}].classifications must be a list")

    classifications: dict[str, Classification] = {}
    for idx, raw in enumerate(rows):
        c = _parse_classification(abbreviation, idx, raw)
        if c.source_exclusion_id in classifications:
            raise OverlayError(
                f"overlay[{abbreviation}] duplicate classification id {c.source_exclusion_id!r}"
            )
        classifications[c.source_exclusion_id] = c

    return Overlay(abbreviation=abbreviation, classifications=classifications)


def load_overlay(abbreviation: str, *, overlay_dir: str | Path = DEFAULT_OVERLAY_DIR) -> Overlay:
    """Load ``overlay/<ABBREV>.json``.

    A missing file is **not** an error — an agency may have no PIC enrichment yet;
    an empty overlay is returned so the merge still runs (every CE then reports as
    missing-enrichment). A present-but-malformed file fails closed.
    """
    path = Path(overlay_dir) / f"{abbreviation}.json"
    if not path.is_file():
        return Overlay(abbreviation=abbreviation, classifications={})
    return parse_overlay(abbreviation, path.read_text(encoding="utf-8"))


def merge_overlay(
    abbreviation: str,
    ces: list[dict],
    overlay: Overlay,
) -> tuple[list[dict], ReconciliationReport]:
    """Attach overlay classifications onto validated agency CEs by id.

    Returns the enriched CE list (new dicts; inputs are not mutated) and a
    :class:`ReconciliationReport`. Every CE is preserved whether or not it has an
    overlay row; every unmatched overlay row is reported, never silently dropped.
    """
    report = ReconciliationReport(abbreviation=abbreviation)
    remaining = dict(overlay.classifications)  # copy so we can track what matched

    enriched: list[dict] = []
    for ce in ces:
        merged = dict(ce)
        # Join on the stable identity (source_exclusion_id). The internal CE model
        # carries it as ``id``; overlay classifications key on ``source_exclusion_id``.
        ce_id = ce.get(ID_KEY, ce.get("id"))
        classification = remaining.pop(ce_id, None) if isinstance(ce_id, str) else None
        if classification is not None:
            merged["classification"] = classification.to_dict()
            report.matched_ids.append(ce_id)
        elif isinstance(ce_id, str):
            report.missing_enrichment_ids.append(ce_id)
        enriched.append(merged)

    # Whatever is left in `remaining` matched no upstream CE — stale enrichment.
    report.orphan_overlay_ids.extend(remaining.keys())
    return enriched, report
