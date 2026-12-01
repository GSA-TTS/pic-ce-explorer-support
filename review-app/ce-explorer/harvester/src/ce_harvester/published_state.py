"""Published-state store — the last-good feed + retained release history.

Holds the artifact the static site consumes, with two invariants:

* **Last-good retention** — when no source succeeds, the run never overwrites the
  published state; the previous artifact stays in place.
* **Atomic writes** — a new feed is written to a temp file and renamed into place,
  so a crash mid-write cannot leave a corrupt published artifact.

Every successful publish also archives the feed to ``releases/<timestamp>/feed.json``
(pruned to the most recent ``DEFAULT_RETAIN``), and :meth:`PublishedState.rollback`
re-points the live ``feed.json`` at a chosen prior release. Rollback is
**human-initiated only**.
"""

import json
import os
import shutil
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from ce_harvester.serialize import dumps

# How many historical releases to retain by default (tunable per write / CLI).
DEFAULT_RETAIN = 20

# Subdirectory under the published root that holds archived releases.
RELEASES_DIRNAME = "releases"


class PublishedStateError(RuntimeError):
    """Raised when the published state cannot be read or written."""


@dataclass(frozen=True)
class Release:
    """One archived release: its id (timestamp slug), path, and feed file."""

    release_id: str
    path: Path

    @property
    def feed_path(self) -> Path:
        return self.path / PublishedState.FEED_NAME


class PublishedState:
    """Read/write the last-good published feed at ``root/feed.json``.

    Successful writes also archive a copy under ``root/releases/<id>/feed.json``
    so a human can roll the live feed back to a prior release.
    """

    FEED_NAME = "feed.json"

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)

    @property
    def feed_path(self) -> Path:
        return self.root / self.FEED_NAME

    @property
    def releases_dir(self) -> Path:
        return self.root / RELEASES_DIRNAME

    def exists(self) -> bool:
        return self.feed_path.is_file()

    def read(self) -> dict | None:
        """Return the current published feed, or ``None`` if none exists yet."""
        if not self.exists():
            return None
        try:
            return json.loads(self.feed_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise PublishedStateError(f"cannot read published feed: {exc}") from exc

    def _atomic_write(self, target: Path, feed: dict) -> None:
        """Serialize ``feed`` deterministically and atomically move it into ``target``.

        Uses the canonical serializer (sorted keys, stable array order, 2-space
        indent, trailing newline) so committing the feed to git produces minimal
        diffs.
        """
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            fd, tmp_name = tempfile.mkstemp(dir=target.parent, suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(dumps(feed, canonicalize_feed=True))
            os.replace(tmp_name, target)
        except OSError as exc:
            raise PublishedStateError(f"cannot write {target}: {exc}") from exc

    def write(self, feed: dict, *, retain: int = DEFAULT_RETAIN) -> Path:
        """Atomically publish ``feed`` and archive it as a retained release.

        The live ``feed.json`` is replaced atomically; a copy is archived under
        ``releases/<timestamp>/feed.json`` and the release history is pruned to the
        most recent ``retain`` entries. Returns the live feed path.
        """
        self.root.mkdir(parents=True, exist_ok=True)
        self._atomic_write(self.feed_path, feed)
        self._archive_release(feed)
        self._prune_releases(retain)
        return self.feed_path

    def _new_release_id(self) -> str:
        """A filesystem-safe, sortable UTC timestamp slug (matches changelog style)."""
        base = datetime.now(UTC).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
        # Guard against collisions within the same microsecond window.
        candidate = base
        suffix = 1
        while (self.releases_dir / candidate).exists():
            candidate = f"{base}-{suffix}"
            suffix += 1
        return candidate

    def _archive_release(self, feed: dict) -> Release:
        release_id = self._new_release_id()
        release_path = self.releases_dir / release_id
        self._atomic_write(release_path / self.FEED_NAME, feed)
        return Release(release_id=release_id, path=release_path)

    def list_releases(self) -> list[Release]:
        """Return retained releases, newest first (by sortable timestamp id)."""
        if not self.releases_dir.is_dir():
            return []
        releases = [
            Release(release_id=child.name, path=child)
            for child in self.releases_dir.iterdir()
            if child.is_dir() and (child / self.FEED_NAME).is_file()
        ]
        releases.sort(key=lambda r: r.release_id, reverse=True)
        return releases

    def _prune_releases(self, retain: int) -> None:
        """Delete the oldest releases beyond the ``retain`` most recent."""
        if retain <= 0:
            return
        for stale in self.list_releases()[retain:]:
            shutil.rmtree(stale.path, ignore_errors=True)

    def current_release_id(self) -> str | None:
        """The release id whose feed matches the live ``feed.json``, if any.

        Compared by content so it survives byte-identical re-publishes; returns the
        newest matching release id, or ``None`` when the live feed matches no
        retained release (e.g. history was pruned past it).
        """
        live = self.read()
        if live is None:
            return None
        for release in self.list_releases():
            try:
                archived = json.loads(release.feed_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if archived == live:
                return release.release_id
        return None

    def rollback(self, release_id: str) -> Path:
        """Re-point the live ``feed.json`` at a retained release (human-initiated).

        Fails closed on an unknown or unreadable release id — the live feed is left
        untouched rather than replaced with nothing. Returns the live feed path.
        """
        release_path = self.releases_dir / release_id
        feed_file = release_path / self.FEED_NAME
        if not feed_file.is_file():
            raise PublishedStateError(f"unknown release {release_id!r}: {feed_file} not found")
        try:
            feed = json.loads(feed_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise PublishedStateError(f"cannot read release {release_id!r}: {exc}") from exc
        self._atomic_write(self.feed_path, feed)
        return self.feed_path
