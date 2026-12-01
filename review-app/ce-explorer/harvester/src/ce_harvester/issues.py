"""Tracked-issue log — durable records of failures and warnings.

Every condition that must become a tracked item is written as a JSON record under
``issues/`` so it is durable and auditable rather than lost to a log line. A later
phase can replay these into real GitHub issues. A failure is never swallowed — it
produces an issue record and is surfaced to the caller.
"""

import json
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path


@dataclass(frozen=True)
class Issue:
    """One tracked issue awaiting human attention."""

    kind: str  # e.g. "fetch_failure", "large_delta"
    subject: str  # e.g. the agency abbreviation
    summary: str
    detail: str = ""
    created_at: str = field(default_factory=lambda: datetime.now(UTC).isoformat())


class IssueLog:
    """Collects issues for a run and persists them under ``root``."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self._issues: list[Issue] = []

    def record(self, kind: str, subject: str, summary: str, detail: str = "") -> Issue:
        """Add an issue to the run and return it."""
        issue = Issue(kind=kind, subject=subject, summary=summary, detail=detail)
        self._issues.append(issue)
        return issue

    def record_and_flush(
        self, kind: str, subject: str, summary: str, detail: str = ""
    ) -> Path | None:
        """Record a single issue and immediately flush it. Returns the file path.

        Convenience for one-off audit records (e.g. a manual rollback) that are not
        part of a larger run's issue batch.
        """
        self.record(kind=kind, subject=subject, summary=summary, detail=detail)
        return self.flush()

    @property
    def issues(self) -> list[Issue]:
        return list(self._issues)

    def __len__(self) -> int:
        return len(self._issues)

    def counts_by_kind(self) -> dict[str, int]:
        """Return a {kind: count} tally of recorded issues (for run-log summaries)."""
        tally: dict[str, int] = {}
        for issue in self._issues:
            tally[issue.kind] = tally.get(issue.kind, 0) + 1
        return tally

    def flush(self) -> Path | None:
        """Write all collected issues to a timestamped file. Returns its path.

        Returns ``None`` if there were no issues (nothing to write).
        """
        if not self._issues:
            return None
        self.root.mkdir(parents=True, exist_ok=True)
        slug = datetime.now(UTC).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
        path = self.root / f"{slug}.json"
        payload = {
            "generated_at": datetime.now(UTC).isoformat(),
            "count": len(self._issues),
            "issues": [asdict(i) for i in self._issues],
        }
        path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        return path
