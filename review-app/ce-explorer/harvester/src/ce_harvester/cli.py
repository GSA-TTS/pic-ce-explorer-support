"""Command-line entrypoint for the CE harvester.

Subcommands: ``fetch`` (load registry, fetch, snapshot), ``run`` (the full
fail-closed harvest: validate → merge overlay → assemble → publish, keeping
last-good when no valid source is available), ``rollback`` (list/roll back
retained releases), and ``seed`` (build the feed from the frozen legacy dataset).
"""

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from ce_harvester import __version__
from ce_harvester.aggregate import AggregateError, assemble, validate_aggregate
from ce_harvester.api import write_static_api
from ce_harvester.cards import dumps_cards
from ce_harvester.fetcher import FetchError, fetch_source
from ce_harvester.harvest import (
    DEFAULT_MAX_CHANGE_RATIO,
    HarvestPaths,
    load_legacy_inputs,
    run_harvest,
)
from ce_harvester.issues import IssueLog
from ce_harvester.published_state import (
    DEFAULT_RETAIN,
    PublishedState,
    PublishedStateError,
)
from ce_harvester.registry import RegistryError, enabled_sources, load_registry
from ce_harvester.snapshot import SnapshotError, write_snapshot


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ce-harvester", description="CE metadata harvester")
    parser.add_argument("-V", "--version", action="version", version=f"ce-harvester {__version__}")

    sub = parser.add_subparsers(dest="command")

    fetch = sub.add_parser("fetch", help="Fetch enabled sources and archive snapshots")
    fetch.add_argument("--registry", default="registry/agencies.yml", help="Path to the registry")
    fetch.add_argument("--snapshots", default="snapshots", help="Snapshot output directory")

    run = sub.add_parser("run", help="Full harvest: fetch, diff, gate, publish (fail-closed)")
    run.add_argument("--registry", default="registry/agencies.yml", help="Path to the registry")
    run.add_argument("--snapshots", default="snapshots", help="Snapshot output directory")
    run.add_argument("--published", default="dist", help="Published feed directory")
    run.add_argument("--issues", default="issues", help="Tracked-issue output directory")
    run.add_argument("--changelogs", default="changelogs", help="Changelog output directory")
    run.add_argument(
        "--relational",
        default="../_data/exclusions.json",
        help="Path for the committed, downloadable relational feed the site serves",
    )
    run.add_argument(
        "--no-relational",
        action="store_true",
        help="Skip writing the committed relational feed to _data/",
    )
    run.add_argument(
        "--cards",
        default="../_data/exclusions.flat.json",
        help="Path for the derived (build-time, gitignored) flat card feed the site reads",
    )
    run.add_argument(
        "--harvest-sources",
        default="registry/harvest_sources",
        help="Directory for committed copies of accepted agency sources (ADR-0013)",
    )
    run.add_argument(
        "--no-harvest-sources",
        action="store_true",
        help="Skip writing committed copies of accepted agency sources",
    )
    run.add_argument(
        "--no-cards",
        action="store_true",
        help="Skip deriving the flat card feed (publish only the relational feed + API)",
    )
    run.add_argument(
        "--max-change-ratio",
        type=float,
        default=DEFAULT_MAX_CHANGE_RATIO,
        help="Warn (do not block) if more than this fraction of records change (0-1)",
    )
    run.add_argument(
        "--retain",
        type=int,
        default=DEFAULT_RETAIN,
        help="How many historical releases to retain for rollback",
    )
    run.add_argument(
        "--legacy",
        default="registry/legacy",
        help="Integrity-checked per-agency seed directory (or explicit old frozen JSON file)",
    )
    run.add_argument(
        "--no-legacy",
        action="store_true",
        help="Disable the legacy base layer (publish only fetched sources)",
    )

    rollback = sub.add_parser(
        "rollback",
        help="List retained releases, or roll the live feed back to a prior one",
    )
    rollback.add_argument("--published", default="dist", help="Published feed directory")
    rollback.add_argument("--issues", default="issues", help="Tracked-issue output directory")
    rollback.add_argument(
        "--to",
        metavar="RELEASE_ID",
        help="Re-point the live feed at this retained release id (omit to list releases)",
    )

    seed = sub.add_parser(
        "seed",
        help="Build the Aggregate feed from the frozen legacy dataset (deterministic)",
    )
    seed.add_argument(
        "--legacy",
        default="registry/legacy",
        help="Per-agency seed directory (or explicit old frozen JSON file)",
    )
    seed.add_argument("--published", default="dist", help="Published feed directory")
    seed.add_argument(
        "--generated-at",
        default="1970-01-01T00:00:00+00:00",
        help="Fixed generated_at stamp (kept constant so the seed feed is byte-stable)",
    )

    cards = sub.add_parser(
        "cards",
        help="Derive the flat card feed from an existing committed relational feed (no fetch)",
    )
    cards.add_argument(
        "--relational",
        default="../_data/exclusions.json",
        help="Path to the committed relational feed to derive from",
    )
    cards.add_argument(
        "--cards",
        default="../_data/exclusions.flat.json",
        help="Path for the derived flat card feed",
    )

    return parser


def _run_fetch(registry_path: str, snapshots_root: str) -> int:
    """Fetch every enabled source. Fail-closed per source."""
    try:
        sources = load_registry(registry_path)
    except RegistryError as exc:
        print(f"registry error: {exc}", file=sys.stderr)
        return 2

    targets = enabled_sources(sources)
    if not targets:
        print("no enabled sources in the registry; nothing to fetch.")
        return 0

    failures = 0
    for source in targets:
        try:
            result = fetch_source(source)
            snapshot = write_snapshot(result, root=snapshots_root, expected_sha256=source.sha256)
            print(f"{source.abbreviation}: snapshot {snapshot.path} ({snapshot.sha256[:12]}…)")
        except (FetchError, SnapshotError) as exc:
            # Fail-closed per source: log and move on.
            failures += 1
            print(f"{source.abbreviation}: FAILED — {exc}", file=sys.stderr)

    print(f"fetched {len(targets) - failures}/{len(targets)} source(s); {failures} failed.")
    return 1 if failures else 0


# `run` exit codes. The harvest workflow proposes the feed on 0 and 3 only.
#
# 0  Clean run: every enabled source was fetched and nothing went wrong.
# 1  The run failed: the feed or its baseline can't be trusted (for example the
#    legacy seed or the assembled feed failed its checks). Don't propose it.
# 2  The run never started, so nothing was fetched or written. Either the
#    registry (registry/agencies.yml) is missing or invalid, such as a required
#    field left out or a non-https:// source_url, or the command-line arguments
#    were wrong (argparse also exits 2). The error is printed to stderr.
# 3  One or more sources couldn't be fetched (for example HTTP 403 or 404).
#    They were skipped and keep their last-good data; everything else published
#    normally. Propose the feed, but alert (ADR-0006).
EXIT_OK = 0
EXIT_FAILED = 1
EXIT_CONFIG_ERROR = 2
EXIT_SOURCES_UNAVAILABLE = 3


def _run_harvest(args: argparse.Namespace) -> int:
    """Run the full fail-closed harvest. See the EXIT_* codes above."""
    paths = HarvestPaths(
        registry=args.registry,
        snapshots=args.snapshots,
        published=args.published,
        issues=args.issues,
        changelogs=args.changelogs,
        relational=None if args.no_relational else args.relational,
        cards=None if args.no_cards else args.cards,
        legacy=None if args.no_legacy else args.legacy,
        harvest_sources=None if args.no_harvest_sources else args.harvest_sources,
    )
    try:
        report = run_harvest(paths, max_change_ratio=args.max_change_ratio, retain=args.retain)
    except RegistryError as exc:
        print(f"registry error: {exc}", file=sys.stderr)
        return EXIT_CONFIG_ERROR

    print(
        f"attempted {report.attempted}; "
        f"succeeded {len(report.succeeded)}; failed {len(report.failed)}; "
        f"excluded {len(report.excluded)}; included {len(report.included)}."
    )
    if report.excluded:
        print(
            f"excluded (failed validation): {', '.join(report.excluded)}",
            file=sys.stderr,
        )
    if report.diff is not None:
        s = report.diff.to_dict()["summary"]
        print(f"diff: +{s['added']} -{s['removed']} ~{s['changed']} ({s['unchanged']} unchanged)")
    if report.published:
        print("published new feed.")
        if report.large_delta:
            print(
                "WARNING — change ratio exceeded threshold; published anyway. "
                "Review, and roll back to a prior release if needed.",
                file=sys.stderr,
            )
    else:
        print("nothing published; kept last-good.")

    # Surface tracked issues in the run log so a scheduled/CI run is monitorable
    # without opening the JSON file. Grouped by kind, newest run first.
    if report.issue_counts:
        total = sum(report.issue_counts.values())
        breakdown = ", ".join(
            f"{kind}={count}" for kind, count in sorted(report.issue_counts.items())
        )
        # Distinguish problems that warrant attention from benign/expected notices.
        attention = {
            "fetch_failure",
            "validation_failure",
            "aggregate_schema_error",
            "no_successful_sources",
            "large_delta",
            "id_drift",
            "pii_shape",
            "adoption_near_miss",
            "legacy_seed_error",
            "comparison_baseline_error",
            "adoption_origin_unavailable",
            "source_retention_error",
        }
        flagged = [k for k in report.issue_counts if k in attention]
        stream = sys.stderr if flagged else sys.stdout
        print(f"issues: {total} tracked ({breakdown})", file=stream)
        if flagged:
            print(
                f"  ^ needs attention: {', '.join(sorted(flagged))}",
                file=sys.stderr,
            )
    if report.issues_path is not None:
        print(f"tracked issues written to {report.issues_path}", file=sys.stderr)

    if report.ok:
        return EXIT_OK
    if report.sources_unavailable:
        print(
            f"SOURCES UNAVAILABLE: {', '.join(report.unavailable)} could not be fetched; "
            "kept last-good data for them and published the rest.",
            file=sys.stderr,
        )
        return EXIT_SOURCES_UNAVAILABLE
    return EXIT_FAILED


def _run_rollback(args: argparse.Namespace) -> int:
    """List retained releases, or roll the live feed back to a chosen release.

    Rollback is human-initiated and audited: a successful rollback records a
    tracked issue with from/to release ids.
    """
    state = PublishedState(args.published)
    releases = state.list_releases()

    if not args.to:
        if not releases:
            print("no retained releases yet.")
            return 0
        current = state.current_release_id()
        print(f"{len(releases)} retained release(s), newest first:")
        for release in releases:
            marker = "  * " if release.release_id == current else "    "
            print(f"{marker}{release.release_id}")
        if current is None:
            print("(live feed matches no retained release)", file=sys.stderr)
        return 0

    from_id = state.current_release_id()
    try:
        feed_path = state.rollback(args.to)
    except PublishedStateError as exc:
        print(f"rollback failed: {exc}", file=sys.stderr)
        return 2

    IssueLog(args.issues).record_and_flush(
        kind="manual_rollback",
        subject="run",
        summary=f"live feed rolled back to release {args.to}",
        detail=f"from={from_id or '(unknown)'} to={args.to}",
    )
    print(f"rolled back live feed to release {args.to} ({feed_path}).")
    return 0


def _run_seed(args: argparse.Namespace) -> int:
    """Build the Aggregate feed from the frozen legacy dataset.

    Deterministic: loads the verified per-agency seed directory (or explicitly
    requested old single-source JSON), assembles + self-checks, then publishes
    the feed + static API. A fixed stamp keeps re-runs byte-identical.
    """
    try:
        if not Path(args.legacy).exists():
            raise ValueError(f"legacy input does not exist: {args.legacy}")
        inputs = load_legacy_inputs(args.legacy, IssueLog(Path(args.published) / "issues"))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"seed error: {exc}", file=sys.stderr)
        return 2

    assembled = assemble(inputs, generated_at=args.generated_at)
    if not assembled.included:
        print("seed produced no valid source; nothing published.", file=sys.stderr)
        return 2

    schema_errors = validate_aggregate(assembled.feed)
    if schema_errors:
        print(f"seed feed failed its own schema: {'; '.join(schema_errors)}", file=sys.stderr)
        return 2

    state = PublishedState(args.published)
    feed_path = state.write(assembled.feed, retain=DEFAULT_RETAIN)
    api_paths = write_static_api(assembled.feed, Path(args.published))

    print(
        f"seeded {len(assembled.records)} CE(s) from {args.legacy} → {feed_path} "
        f"(+{len(api_paths)} API file(s))."
    )
    return 0


def _run_cards(args: argparse.Namespace) -> int:
    """Derive the flat card feed from an existing committed relational feed."""
    relational_path = Path(args.relational)
    try:
        feed = json.loads(relational_path.read_text(encoding="utf-8"))
    except OSError as exc:
        print(f"cannot read relational feed {relational_path}: {exc}", file=sys.stderr)
        return 2
    except json.JSONDecodeError as exc:
        print(f"relational feed is not valid JSON: {exc}", file=sys.stderr)
        return 2

    # Prebuild reads a committed file independently of harvest. Validate the
    # contract and composite relationships before touching the last-good cards.
    if not isinstance(feed, dict):
        print("invalid relational feed: expected an Aggregate object", file=sys.stderr)
        return 2
    try:
        errors = validate_aggregate(feed)
    except AggregateError as exc:
        print(f"aggregate validation unavailable: {exc}", file=sys.stderr)
        return 2
    if errors:
        print(f"invalid relational feed: {'; '.join(errors)}", file=sys.stderr)
        return 2

    cards_path = Path(args.cards)
    cards_path.parent.mkdir(parents=True, exist_ok=True)
    cards_path.write_text(dumps_cards(feed), encoding="utf-8")
    print(f"derived flat card feed → {cards_path}")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    """Run the CLI. Returns a process exit code."""
    parser = _build_parser()
    args = parser.parse_args(list(sys.argv[1:] if argv is None else argv))

    if args.command == "fetch":
        return _run_fetch(args.registry, args.snapshots)
    if args.command == "run":
        return _run_harvest(args)
    if args.command == "rollback":
        return _run_rollback(args)
    if args.command == "seed":
        return _run_seed(args)
    if args.command == "cards":
        return _run_cards(args)

    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
