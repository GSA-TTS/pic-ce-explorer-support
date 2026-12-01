"""Agency source registry — the fetch allowlist.

Loads and validates ``registry/agencies.yml``: the set of agency-hosted CE files
the harvester is permitted to fetch. Nothing outside this list is contacted.
Validation fails closed — a malformed registry raises rather than silently
skipping entries.
"""

import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

import yaml

_ABBREV_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]*$")
_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_REQUIRED_FIELDS = ("abbreviation", "name", "source_url", "schema_version", "contact", "enabled")


class RegistryError(ValueError):
    """Raised when the registry file is missing, malformed, or inconsistent."""


@dataclass(frozen=True)
class AgencySource:
    """One agency's hosted-file entry in the registry.

    ``authoritative`` marks whether the harvested file is treated as the agency's
    authoritative source. Registry entries default to ``True``; non-authoritative
    sources (e.g. the legacy CEQ-compiled seed) live outside this fetch registry
    and are wired directly.
    """

    abbreviation: str
    name: str
    source_url: str
    schema_version: str
    contact: str
    enabled: bool
    sha256: str | None = None
    authoritative: bool = True

    @property
    def host(self) -> str:
        """The lowercase host of ``source_url`` — the allowlist key for redirects."""
        return urlsplit(self.source_url).hostname or ""


def _validate_entry(index: int, raw: object) -> AgencySource:
    if not isinstance(raw, dict):
        raise RegistryError(f"agencies[{index}] must be a mapping, got {type(raw).__name__}")

    missing = [f for f in _REQUIRED_FIELDS if f not in raw]
    if missing:
        raise RegistryError(f"agencies[{index}] missing required field(s): {', '.join(missing)}")

    abbreviation = raw["abbreviation"]
    if not isinstance(abbreviation, str) or not _ABBREV_RE.match(abbreviation):
        raise RegistryError(
            f"agencies[{index}].abbreviation {abbreviation!r} must match {_ABBREV_RE.pattern}"
        )

    source_url = raw["source_url"]
    if not isinstance(source_url, str) or urlsplit(source_url).scheme != "https":
        raise RegistryError(f"agencies[{index}].source_url {source_url!r} must be an https:// URL")

    enabled = raw["enabled"]
    if not isinstance(enabled, bool):
        raise RegistryError(f"agencies[{index}].enabled must be a boolean, got {enabled!r}")

    sha256 = raw.get("sha256")
    if sha256 is not None and (not isinstance(sha256, str) or not _SHA256_RE.match(sha256)):
        raise RegistryError(f"agencies[{index}].sha256 {sha256!r} must be a 64-char hex digest")

    authoritative = raw.get("authoritative", True)
    if not isinstance(authoritative, bool):
        raise RegistryError(
            f"agencies[{index}].authoritative must be a boolean, got {authoritative!r}"
        )

    for field in ("name", "schema_version", "contact"):
        if not isinstance(raw[field], str) or not raw[field].strip():
            raise RegistryError(f"agencies[{index}].{field} must be a non-empty string")

    return AgencySource(
        abbreviation=abbreviation,
        name=raw["name"],
        source_url=source_url,
        schema_version=str(raw["schema_version"]),
        contact=raw["contact"],
        enabled=enabled,
        sha256=sha256,
        authoritative=authoritative,
    )


def load_registry(path: str | Path) -> list[AgencySource]:
    """Load and validate the registry.

    Returns every entry (enabled and disabled). Callers filter with
    :func:`enabled_sources` when they only want what to fetch this run.

    Raises :class:`RegistryError` on a missing file, malformed YAML, a bad entry,
    or a duplicate abbreviation.
    """
    path = Path(path)
    if not path.is_file():
        raise RegistryError(f"registry file not found: {path}")

    try:
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:  # pragma: no cover - passthrough of parser detail
        raise RegistryError(f"registry is not valid YAML: {exc}") from exc

    if not isinstance(doc, dict):
        raise RegistryError("registry root must be a mapping with 'version' and 'agencies'")

    agencies = doc.get("agencies")
    if not isinstance(agencies, list):
        raise RegistryError("registry 'agencies' must be a non-empty list")

    sources = [_validate_entry(i, entry) for i, entry in enumerate(agencies)]

    seen: set[str] = set()
    for src in sources:
        if src.abbreviation in seen:
            raise RegistryError(f"duplicate abbreviation in registry: {src.abbreviation}")
        seen.add(src.abbreviation)

    return sources


def enabled_sources(sources: list[AgencySource]) -> list[AgencySource]:
    """Return only the sources the harvester should fetch this run."""
    return [s for s in sources if s.enabled]
