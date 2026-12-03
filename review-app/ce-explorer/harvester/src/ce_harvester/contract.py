"""Optional contract fields carried unchanged across the internal model."""

from copy import deepcopy

CORE_FIELDS = (
    "ce_core_annotations",
    "status",
    "status_note",
    "effective_from",
    "effective_to",
    "identity",
    "review",
    "references",
    "tags",
)
# File-level declarations carried unchanged onto the agency's `sources` entry.
SOURCE_FIELDS = ("published", "catalog", "references", "tags")
# Agency tags (ADR-0023) arrived in 1.3.
TAG_VERSION = "1.3"
DETAIL_FIELDS = (
    "header",
    "intro_text",
    "source_url",
    "display_title",
    "section_header",
    "section_header_id",
)
ADOPTION_FIELDS = (
    "adopted_text_annotations",
    "adoption_scope",
    "adopted_from_locator",
    "adopted_from_version",
    "adoption_date",
    "adoption_notice_date",
    "adoption_notice_url",
    "adoption_authority_citation",
    "effective_from",
    "effective_to",
    "references",
)


def copy_fields(source: dict, fields: tuple[str, ...]) -> dict:
    """Preserve declarations without sharing mutable nested structures."""
    return {key: deepcopy(source[key]) for key in fields if key in source}


def tag_errors(definitions: object, tagged_rows: list[tuple[str, object]]) -> list[tuple[str, str]]:
    """Referential tag rules (ADR-0023) as ``(location, message)`` pairs.

    ``definitions`` is one agency's tag definitions; ``tagged_rows`` pairs a
    location with the ``tags`` list of one of that agency's CEs. A tag_id is
    unique among the definitions, every tag_id on a CE is defined, and a CE
    lists a tag once (the same tag_id, or the same free-text name).
    """
    errors: list[tuple[str, str]] = []
    defined: set[str] = set()
    for idx, definition in enumerate(definitions if isinstance(definitions, list) else []):
        tag_id = definition.get("tag_id") if isinstance(definition, dict) else None
        if tag_id in defined:
            errors.append((f"tags/{idx}", f"duplicate tag_id {tag_id!r} (tag ids must be unique)"))
        defined.add(tag_id)
    for location, tags in tagged_rows:
        seen: set[tuple[str, object]] = set()
        for idx, tag in enumerate(tags if isinstance(tags, list) else []):
            if not isinstance(tag, dict):
                continue
            for kind in ("tag_id", "name"):
                if kind not in tag:
                    continue
                if (kind, tag[kind]) in seen:
                    errors.append((f"{location}/tags/{idx}", f"tag {tag[kind]!r} is listed twice"))
                seen.add((kind, tag[kind]))
            if "tag_id" in tag and tag["tag_id"] not in defined:
                errors.append(
                    (
                        f"{location}/tags/{idx}",
                        f"tag_id {tag['tag_id']!r} is not defined in the file's tags list",
                    )
                )
    return errors


def qualifier_rows(ce: dict, table: str, text_key: str, texts: str) -> list[dict]:
    """Use lossless rows when available, otherwise project the legacy text list."""
    if table in ce:
        return deepcopy(ce[table])
    return [{text_key: text} for text in ce.get(texts, []) or []]
