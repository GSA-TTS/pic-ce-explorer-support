"""Harvest run orchestrator — the fail-closed control flow.

Ties fetch + snapshot and diff/gate/publish/issue-log into one run:

* **Per-source try/continue** — a source that fails to fetch or snapshot is
  recorded as a tracked issue and the run moves on.
* **Last-good retention** — if *no* source succeeds, the published feed is left
  untouched.
* **Large-delta warning** — a change ratio above the threshold records a tracked
  *warning* but does NOT block: schema-valid data always publishes. Recovery from
  a bad-but-valid publish is human rollback to a retained release.

Each validated source is merged with its PIC overlay and flattened into the
self-contained Aggregate feed (``ce_harvester.aggregate``). A source that fails
Source validation is excluded and reported; overlay reconciliation and
adoption-link gaps are tracked warnings that never block publishing.
"""

import json
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path

from ce_harvester.aggregate import (
    AssembleResult,
    SourceInput,
    SourceProvenance,
    assemble,
    validate_aggregate,
)
from ce_harvester.api import write_static_api
from ce_harvester.cards import dumps_cards
from ce_harvester.diff import (
    AGGREGATE_ID_KEY,
    Diff,
    diff_feeds,
    exceeds_threshold,
    relational_records,
)
from ce_harvester.fetcher import FetchError, FetchResult, fetch_source
from ce_harvester.issues import IssueLog
from ce_harvester.legacy import build_legacy_source, legacy_provenance
from ce_harvester.legacy_seeds import load_seed_inputs
from ce_harvester.overlay import load_overlay
from ce_harvester.published_state import DEFAULT_RETAIN, PublishedState, PublishedStateError
from ce_harvester.registry import AgencySource, enabled_sources, load_registry
from ce_harvester.serialize import dumps
from ce_harvester.snapshot import Snapshot, SnapshotError, write_snapshot

# A fetched source paired with the snapshot it produced (for provenance).
FetchedSource = tuple[AgencySource, FetchResult, Snapshot]

# assemble(fetched_sources, generated_at) -> AssembleResult. Injectable for tests.
Assembler = Callable[[list["FetchedSource"], str], AssembleResult]

DEFAULT_MAX_CHANGE_RATIO = 0.75


def _default_assemble(fetched: list[FetchedSource], generated_at: str) -> AssembleResult:
    """Real assembler: validate → merge overlay → build Aggregate feed."""
    return _assemble_with_legacy(fetched, generated_at, legacy_inputs=[])


# Deterministic stamp for ``generated_at`` and for seeds that are never fetched.
# A fixed epoch keeps the feed byte-stable across runs with identical content.
_STABLE_EPOCH = "1970-01-01T00:00:00+00:00"


def _fetched_to_input(fetched: FetchedSource) -> SourceInput:
    """Turn a (source, result, snapshot) triple into an assembler SourceInput.

    ``fetched_at`` comes from the result, which ``_first_retrieved`` has already
    set to when this content was first retrieved (ADR-0006, amended 2026-11-02).
    """
    source, result, snapshot = fetched
    overlay = load_overlay(source.abbreviation)
    provenance = SourceProvenance(
        abbreviation=source.abbreviation,
        name=source.name,
        source_url=source.source_url,
        fetched_at=result.fetched_at,
        snapshot_sha256=snapshot.sha256,
        schema_version=source.schema_version,
        authoritative=source.authoritative,
        source_type="agency_hosted" if source.authoritative else "legacy_seed",
    )
    return SourceInput(provenance=provenance, body=result.body, overlay=overlay)


def _first_retrieved(
    fetched: list[FetchedSource],
    previous: object,
    accepted: dict[tuple[str, str], str] | None = None,
) -> list[FetchedSource]:
    """Keep the real ``fetched_at`` already recorded for content we hold.

    A file with the same agency and digest as the previous feed, or as the last
    accepted source (``accepted``, from ``_accepted_dates``), keeps the date it was
    first retrieved, so an unchanged harvest stays byte-identical and a recovery
    after a rejected fetch keeps the original date; new or changed content keeps
    this run's fetch time. The previous feed wins when both hold a date. The epoch
    is never carried.
    """
    sources = previous.get("sources") if isinstance(previous, dict) else None
    known = dict(accepted or {})
    known |= {
        (s.get("abbreviation"), s.get("snapshot_sha256")): s["fetched_at"]
        for s in sources or []
        if isinstance(s, dict)
        and isinstance(s.get("fetched_at"), str)
        and s["fetched_at"] != _STABLE_EPOCH
    }
    dated = []
    for source, result, snapshot in fetched:
        first = known.get((source.abbreviation, snapshot.sha256), result.fetched_at)
        dated.append((source, replace(result, fetched_at=first), snapshot))
    return dated


_RETRIEVED = "retrieved.json"


def _accepted_dates(root: str | Path | None) -> dict[tuple[str, str], str]:
    """Retrieval dates recorded beside each last accepted source (ADR-0013).

    Read from ``root/<ABBREV>/retrieved.json``. A missing, unreadable or malformed
    record is skipped: the run then falls back to the previous feed or this run's
    fetch time, which only affects the date shown.
    """
    if root is None:
        return {}
    known: dict[tuple[str, str], str] = {}
    try:
        paths = sorted(Path(root).glob(f"*/{_RETRIEVED}"))
    except OSError:
        return {}
    for path in paths:
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(record, dict):
            continue
        digest, fetched_at = record.get("snapshot_sha256"), record.get("fetched_at")
        if isinstance(digest, str) and isinstance(fetched_at, str) and fetched_at != _STABLE_EPOCH:
            known[(path.parent.name, digest)] = fetched_at
    return known


def _read_previous(published: PublishedState, relational: str | Path | None) -> object:
    """The feed this run compares against: the last release, else the committed feed."""
    previous = published.read()
    # dist/ is ephemeral in CI; use the committed feed when no release exists.
    if previous is None and relational is not None and Path(relational).is_file():
        previous = json.loads(Path(relational).read_text(encoding="utf-8"))
    return previous


def _assemble_with_legacy(
    fetched: list[FetchedSource],
    generated_at: str,
    *,
    legacy_inputs: list[SourceInput],
) -> AssembleResult:
    """Assemble the feed from the legacy seed (base layer) + fetched sources.

    The legacy seed, when provided, is the non-authoritative base layer; each
    fetched authoritative source is layered on top and supersedes the matching
    LEGACY unit. Order affects only readability — supersession is computed over
    the whole set.
    """
    inputs = list(legacy_inputs)
    inputs.extend(_fetched_to_input(f) for f in fetched)
    return assemble(inputs, generated_at=generated_at)


def _load_legacy_input(legacy_path: str | Path | None, issue_log: IssueLog) -> SourceInput | None:
    """Build the legacy base-layer :class:`SourceInput`, or None if unavailable.

    A missing/misconfigured legacy file is a tracked warning, not a hard failure:
    the run proceeds with fetched sources only.
    """
    if not legacy_path:
        return None
    path = Path(legacy_path)
    if not path.is_file():
        issue_log.record(
            kind="legacy_seed_missing",
            subject="LEGACY",
            summary=f"legacy base layer not found at {path}; run proceeds without it",
        )
        return None
    try:
        legacy_source = build_legacy_source(path)
    except (OSError, ValueError) as exc:
        issue_log.record(
            kind="legacy_seed_error",
            subject="LEGACY",
            summary=f"legacy base layer at {path} could not be built; run proceeds without it",
            detail=str(exc),
        )
        return None
    provenance = legacy_provenance(fetched_at=_STABLE_EPOCH, snapshot_sha256="0" * 64)
    return SourceInput(
        provenance=provenance,
        body=dumps(legacy_source).encode("utf-8"),
        overlay=load_overlay(provenance.abbreviation),
        is_seed=True,
    )


def load_legacy_inputs(legacy_path: str | Path | None, issue_log: IssueLog) -> list[SourceInput]:
    """Directory inputs are integrity-checked; an explicit old JSON file is compatible."""
    if not legacy_path:
        return []
    path = Path(legacy_path)
    if path.suffix != ".json":
        return load_seed_inputs(path, _STABLE_EPOCH)
    legacy_input = _load_legacy_input(path, issue_log)
    return [legacy_input] if legacy_input else []


# Issues that make a run unusable: the feed or its baseline could not be trusted.
FATAL_ISSUES = frozenset(
    {
        "legacy_seed_error",
        "comparison_baseline_error",
        "aggregate_schema_error",
        "source_retention_error",
    }
)


@dataclass
class RunReport:
    """Outcome of a harvest run."""

    attempted: int = 0
    succeeded: list[str] = field(default_factory=list)  # fetched + snapshotted
    failed: list[str] = field(default_factory=list)  # fetch/snapshot failures
    unavailable: list[str] = field(default_factory=list)  # subset of failed: fetch failed
    excluded: list[str] = field(default_factory=list)  # fetched but failed Source validation
    included: list[str] = field(default_factory=list)  # in the published Aggregate feed
    snapshots: list[Snapshot] = field(default_factory=list)
    diff: Diff | None = None
    published: bool = False
    large_delta: bool = False
    issues_path: Path | None = None
    issue_counts: dict[str, int] = field(default_factory=dict)  # {kind: count} for run logs
    changelog_path: Path | None = None
    api_paths: list[Path] = field(default_factory=list)
    source_paths: list[Path] = field(default_factory=list)  # committed harvested sources
    relational_path: Path | None = None  # committed, downloadable relational feed
    cards_path: Path | None = None  # derived flat card feed the 11ty site reads

    @property
    def ok(self) -> bool:
        """A run is OK if nothing failed (a large-delta warning does not fail a run).

        Note: a source *excluded* for failing validation is not a run failure — the
        run still publishes the valid sources (fail-closed per source), and the
        exclusion is a tracked issue.
        """
        return not self.failed and not FATAL_ISSUES.intersection(self.issue_counts)

    @property
    def sources_unavailable(self) -> bool:
        """True when every failure is a source that could not be fetched.

        ADR-0006: an unavailable source is skipped for the run and its last-good
        data stands, so the rest of the feed still publishes. The run is not OK
        (it needs a loud alert), but it is safe to propose the feed it wrote.
        """
        return (
            bool(self.unavailable)
            and set(self.failed) == set(self.unavailable)
            and not FATAL_ISSUES.intersection(self.issue_counts)
        )


@dataclass
class HarvestPaths:
    """Filesystem layout for a run.

    Default ``published`` is ``dist`` — the version-controlled feed path. Tests
    override this to a tmp_path.
    """

    registry: str | Path = "registry/agencies.yml"
    snapshots: str | Path = "snapshots"
    published: str | Path = "dist"
    issues: str | Path = "issues"
    changelogs: str | Path = "changelogs"
    # The committed, downloadable RELATIONAL feed the site serves at
    # /data/exclusions.json (ADR-0011 — the sole supported schema). Git is the
    # version store (ADR-0006/0013); this file is tracked.
    relational: str | Path | None = "../_data/exclusions.json"
    # The derived FLAT card feed the 11ty site renders from. Build-time only:
    # gitignored, never exposed as a public URL. Regenerated from `relational`
    # before each site build. None skips the derivation (e.g. tests that only
    # assert the relational feed).
    cards: str | Path | None = "../_data/exclusions.flat.json"
    # Frozen legacy CEQ-compiled dataset injected as the non-authoritative base
    # layer. When present, authoritative fetched sources supersede the matching
    # LEGACY unit. None disables the base layer.
    legacy: str | Path | None = "registry/legacy"
    # Committed copies of accepted agency sources, one ``<ABBREV>/source.json``
    # each (ADR-0013). None (the default, so tests never touch the registry)
    # skips retention; the CLI passes ``registry/harvest_sources``.
    harvest_sources: str | Path | None = None


def run_harvest(
    paths: HarvestPaths | None = None,
    *,
    sources: Sequence[AgencySource] | None = None,
    assemble: Assembler | None = None,
    fetch: Callable[[AgencySource], FetchResult] = fetch_source,
    id_key: str | Sequence[str] = AGGREGATE_ID_KEY,
    max_change_ratio: float = DEFAULT_MAX_CHANGE_RATIO,
    retain: int = DEFAULT_RETAIN,
) -> RunReport:
    """Execute one fail-closed harvest run.

    ``sources`` overrides the registry (useful for tests). ``fetch`` is injectable
    so tests avoid real network. When ``paths.legacy`` points at the frozen legacy
    dataset, it is assembled as the non-authoritative base layer so authoritative
    fetched sources supersede the matching LEGACY unit. A tracked-issue file is
    written whenever anything failed, a source was excluded, or a large-delta
    warning fired.
    """
    paths = paths or HarvestPaths()
    issue_log = IssueLog(paths.issues)
    report = RunReport()

    # Build the legacy base-layer input once (if configured + present). Injected
    # into the assembler alongside the fetched sources so supersession fires.
    try:
        legacy_inputs = load_legacy_inputs(paths.legacy, issue_log)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        issue_log.record(
            kind="legacy_seed_error",
            subject="run",
            summary="legacy seed set failed integrity checks; kept last-good feed",
            detail=str(exc),
        )
        report.issue_counts = issue_log.counts_by_kind()
        report.issues_path = issue_log.flush()
        return report

    if assemble is None:

        def assemble(fetched: list[FetchedSource], generated_at: str) -> AssembleResult:
            return _assemble_with_legacy(fetched, generated_at, legacy_inputs=legacy_inputs)

    targets = (
        list(sources) if sources is not None else enabled_sources(load_registry(paths.registry))
    )
    report.attempted = len(targets)

    fetched: list[FetchedSource] = []
    for source in targets:
        try:
            result = fetch(source)
            snapshot = write_snapshot(result, root=paths.snapshots, expected_sha256=source.sha256)
            fetched.append((source, result, snapshot))
            report.snapshots.append(snapshot)
            report.succeeded.append(source.abbreviation)
        except (FetchError, SnapshotError) as exc:
            report.failed.append(source.abbreviation)
            if isinstance(exc, FetchError):
                report.unavailable.append(source.abbreviation)
            issue_log.record(
                kind="fetch_failure",
                subject=source.abbreviation,
                summary=f"failed to ingest {source.abbreviation}",
                detail=str(exc),
            )

    published = PublishedState(paths.published)

    # Last-good retention: with no successful fetch AND no legacy base layer there
    # is nothing new to publish — keep the previous feed. With a legacy base layer,
    # a zero-fetch run still publishes the legacy-only feed (equivalent to `seed`).
    if not fetched and not legacy_inputs:
        issue_log.record(
            kind="no_successful_sources",
            subject="run",
            summary="no source ingested successfully; kept last-good feed",
        )
        report.issue_counts = issue_log.counts_by_kind()
        report.issues_path = issue_log.flush()
        return report

    # Read the comparison baseline once, including its retrieval dates. A failure
    # (unreadable, or parseable but malformed) is reported and the last-good feed
    # kept at the comparison below; until then, dates fall back to this run's
    # fetch times.
    previous: object = None
    previous_error: Exception | None = None
    accepted = _accepted_dates(paths.harvest_sources)
    try:
        previous = _read_previous(published, paths.relational)
        fetched = _first_retrieved(fetched, previous, accepted)
    except (OSError, ValueError, KeyError, TypeError, PublishedStateError) as exc:
        previous_error = exc

    # Validate → merge overlay → assemble the Aggregate feed. Sources failing
    # Source validation are excluded and reported (fail-closed).
    #
    # ``generated_at`` is deterministic: a stable epoch keeps a no-content-change
    # run at a zero diff. Per-source ``fetched_at`` is set by ``_first_retrieved``.
    generated_at = _STABLE_EPOCH
    assembled = assemble(fetched, generated_at)
    report.included = list(assembled.included)
    report.excluded = list(assembled.excluded)

    for abbrev in assembled.excluded:
        vres = assembled.validation.get(abbrev)
        errors = "; ".join(f"{e.location}: {e.message}" for e in vres.errors) if vres else ""
        issue_log.record(
            kind="validation_failure",
            subject=abbrev,
            summary=f"{abbrev} failed Source validation; excluded from the feed",
            detail=errors,
        )

    # Reconciliation + PII/id-drift warnings — tracked, never blocking.
    _record_enrichment_issues(issue_log, assembled)

    # If every fetched source failed validation, there is nothing valid to
    # publish — keep last-good (fail-closed).
    if not assembled.included:
        report.issue_counts = issue_log.counts_by_kind()
        report.issues_path = issue_log.flush()
        return report

    # Validate before comparison: malformed assembly must not bypass last-good
    # retention by crashing the projection/diff code.
    schema_errors = validate_aggregate(assembled.feed)
    if schema_errors:
        issue_log.record(
            kind="aggregate_schema_error",
            subject="run",
            summary="assembled Aggregate feed failed its own schema; kept last-good",
            detail="; ".join(schema_errors),
        )
        report.issue_counts = issue_log.counts_by_kind()
        report.issues_path = issue_log.flush()
        return report
    try:
        if previous_error is not None:
            raise previous_error
        report.diff = diff_feeds(
            relational_records(previous), relational_records(assembled.feed), id_key=id_key
        )
    except (OSError, ValueError, KeyError, TypeError, PublishedStateError) as exc:
        issue_log.record(
            kind="comparison_baseline_error",
            subject="run",
            summary="could not compare the prior feed; kept last-good",
            detail=str(exc),
        )
        report.issue_counts = issue_log.counts_by_kind()
        report.issues_path = issue_log.flush()
        return report

    # Large-delta WARNING: a suspicious delta records a tracked issue but does NOT
    # block. Schema-valid data always publishes; recovery is human rollback.
    if exceeds_threshold(report.diff, max_change_ratio=max_change_ratio):
        report.large_delta = True
        issue_log.record(
            kind="large_delta",
            subject="run",
            summary=(
                f"change ratio exceeds {max_change_ratio:.0%}; published anyway — review "
                f"({report.diff.change_count} of {report.diff.total_before} records changed)"
            ),
            detail=json.dumps(report.diff.to_dict()["summary"]),
        )

    published.write(assembled.feed, retain=retain)
    report.published = True

    # Emit the versioned static API files alongside the feed, under the same root
    # the site reads from.
    report.api_paths = write_static_api(assembled.feed, Path(paths.published))

    # Publish the committed, downloadable RELATIONAL feed the site serves at
    # /data/exclusions.json (ADR-0011 — the sole supported schema; git is the
    # version store). Skipped when paths.relational is None.
    if paths.relational is not None:
        relational_path = Path(paths.relational)
        relational_path.parent.mkdir(parents=True, exist_ok=True)
        relational_path.write_text(dumps(assembled.feed, canonicalize_feed=True), encoding="utf-8")
        report.relational_path = relational_path

    # Derive the FLAT card feed the 11ty site renders from (build-time only;
    # gitignored, never exposed as a public URL). Skipped when paths.cards is None.
    if paths.cards is not None:
        cards_path = Path(paths.cards)
        cards_path.parent.mkdir(parents=True, exist_ok=True)
        cards_path.write_text(dumps_cards(assembled.feed), encoding="utf-8")
        report.cards_path = cards_path

    # Retain each accepted source byte-for-byte so git holds the agency's
    # harvest history (ADR-0013). A fetched file counts as accepted when it was
    # not rejected this run and the published feed records its digest for that
    # agency. Inclusion alone is not enough (an agency's legacy seed can be
    # included while its fetched file was rejected), and source_type is not used
    # (non-authoritative fetches are labelled legacy_seed too). A rejected or
    # failed fetch keeps the last accepted file.
    if paths.harvest_sources is not None:
        rejected = set(assembled.excluded)
        recorded = {
            (s["abbreviation"], s.get("snapshot_sha256")) for s in assembled.feed.get("sources", [])
        }
        try:
            for source, result, snapshot in fetched:
                abbrev = source.abbreviation
                if abbrev not in rejected and (abbrev, snapshot.sha256) in recorded:
                    report.source_paths.append(
                        _write_source(paths.harvest_sources, abbrev, result.body)
                    )
                    _write_retrieved(
                        paths.harvest_sources, abbrev, snapshot.sha256, result.fetched_at
                    )
        except (OSError, ValueError) as exc:
            issue_log.record(
                kind="source_retention_error",
                subject="run",
                summary="could not write a harvested source; committed sources may not match feed",
                detail=str(exc),
            )

    report.changelog_path = _write_changelog(paths.changelogs, report.diff)
    report.issue_counts = issue_log.counts_by_kind()
    report.issues_path = issue_log.flush()
    return report


def _write_source(
    root: str | Path, abbreviation: str, body: bytes, name: str = "source.json"
) -> Path:
    """Atomically write ``body`` to ``root/<abbreviation>/<name>``."""
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9-]*", abbreviation):
        raise ValueError(f"unsafe agency abbreviation for a source path: {abbreviation!r}")
    path = Path(root) / abbreviation / name
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(f"{name}.partial")
    partial.write_bytes(body)
    partial.replace(path)
    return path


def _write_retrieved(root: str | Path, abbreviation: str, digest: str, fetched_at: str) -> Path:
    """Record when the retained source was first retrieved, beside it.

    Deterministic, so an unchanged harvest leaves it byte-identical. A later
    rejected or failed fetch leaves it, with ``source.json``, untouched.
    """
    record = {"fetched_at": fetched_at, "snapshot_sha256": digest}
    body = (json.dumps(record, indent=2, sort_keys=True) + "\n").encode("utf-8")
    return _write_source(root, abbreviation, body, name=_RETRIEVED)


def _record_enrichment_issues(issue_log: IssueLog, assembled: AssembleResult) -> None:
    """Turn reconciliation + validation warnings into tracked issues."""
    for abbrev, recon in assembled.reconciliation.items():
        if recon.orphan_overlay_ids:
            issue_log.record(
                kind="orphan_overlay",
                subject=abbrev,
                summary=f"{abbrev}: {len(recon.orphan_overlay_ids)} overlay row(s) have no "
                f"upstream CE (stale enrichment)",
                detail=", ".join(sorted(recon.orphan_overlay_ids)),
            )
        if recon.missing_enrichment_ids:
            issue_log.record(
                kind="missing_enrichment",
                subject=abbrev,
                summary=f"{abbrev}: {len(recon.missing_enrichment_ids)} CE(s) have no PIC "
                f"classification yet",
                detail=", ".join(sorted(recon.missing_enrichment_ids)),
            )
    for abbrev, vres in assembled.validation.items():
        for warning in vres.warnings:
            issue_log.record(
                kind=warning.code,
                subject=abbrev,
                summary=f"{abbrev}: {warning.message}",
                detail=warning.location,
            )

    # Legacy supersession log: record which agencies' non-authoritative CEs were
    # dropped because an authoritative source replaced them. Tracked issue, not an
    # error.
    if assembled.superseded_legacy_count:
        issue_log.record(
            kind="legacy_superseded",
            subject="LEGACY",
            summary=(
                f"{assembled.superseded_legacy_count} non-authoritative CE(s) suppressed from"
                f" the feed because an authoritative source now covers agency(ies):"
                f" {', '.join(assembled.superseded_legacy_units)}"
            ),
            detail=", ".join(assembled.superseded_legacy_units),
        )

    # Correlation is an exact agency/ID lookup, never citation matching.
    corr = assembled.correlation
    if corr.near_miss_ids:
        issue_log.record(
            kind="adoption_near_miss",
            subject="run",
            summary=(
                f"{len(corr.near_miss_ids)} adopted CE(s) name an originating agency that is in "
                f"the feed, but its asserted originating CE ID did not match"
            ),
            detail=", ".join(sorted(corr.near_miss_ids)),
        )
    if corr.unlinked_ids:
        issue_log.record(
            kind="adoption_origin_unavailable",
            subject="run",
            summary=f"{len(corr.unlinked_ids)} adoption origin(s) not in the published corpus; "
            "adopted snapshots retained, no resolved link inferred",
            detail=", ".join(sorted(corr.unlinked_ids)),
        )


def _write_changelog(root: str | Path, diff: Diff) -> Path:
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    slug = datetime.now(UTC).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
    path = root / f"{slug}.json"
    path.write_text(dumps(diff.to_dict()), encoding="utf-8")
    return path
