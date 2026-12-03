"""Validate source-owned deletion marks against unchanged Unicode text."""

ANNOTATED_FIELDS = ("ce_core", "adopted_text")
# Deletion annotations arrived in 1.2 and stay valid in every later version.
ANNOTATION_VERSIONS = frozenset({"1.2", "1.3"})


def annotation_errors(text: object, spans: object) -> list[str]:
    """Return errors, using Unicode code points and exclusive end offsets."""
    if not isinstance(text, str) or not isinstance(spans, list) or not 1 <= len(spans) <= 64:
        return ["deletion annotations require text and an array of 1 to 64 spans"]
    previous_end = 0
    for span in spans:
        if not isinstance(span, dict) or set(span) != {"type", "start", "end", "text"}:
            return ["deletion spans must contain only type, start, end and text"]
        start, end = span["start"], span["end"]
        if (
            span["type"] != "deletion"
            or type(start) is not int
            or type(end) is not int
            or not previous_end <= start < end <= len(text)
            or not isinstance(span["text"], str)
            or text[start:end] != span["text"]
        ):
            return [
                "deletion spans must be ordered, nonoverlapping, in bounds and match exact text"
            ]
        previous_end = end
    return []


def record_annotation_errors(row: dict, version: str) -> list[str]:
    errors = []
    for field in ANNOTATED_FIELDS:
        key = field + "_annotations"
        if key not in row:
            continue
        if version not in ANNOTATION_VERSIONS:
            errors.append(f"{key} requires schema_version 1.2 or later")
        errors.extend(
            f"{key}: {message}" for message in annotation_errors(row.get(field), row[key])
        )
    return errors
