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
)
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


def qualifier_rows(ce: dict, table: str, text_key: str, texts: str) -> list[dict]:
    """Use lossless rows when available, otherwise project the legacy text list."""
    if table in ce:
        return deepcopy(ce[table])
    return [{text_key: text} for text in ce.get(texts, []) or []]
