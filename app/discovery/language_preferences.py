"""Language preference normalization and validation for Missing Books.

Preferences are stored as JSON arrays of ISO 639-1 codes. NULL means inherit;
an empty array means no language restriction. Unknown book languages are
never classified as a mismatch by the filtering layer.
"""
from __future__ import annotations

import json

from app.discovery.language import normalize_language as _normalize_book_language

def normalize_language(value: object) -> str | None:
    """Use Seshat's canonical source-language normalizer."""
    return _normalize_book_language(value)


def normalize_preferences(value: object) -> list[str] | None:
    """Validate a nullable list. None inherits; [] deliberately means all."""
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError("languages must be a list of language names/codes or null")
    normalized: list[str] = []
    for item in value:
        code = normalize_language(item)
        if code is None:
            raise ValueError(f"unsupported language: {item!r}")
        if code not in normalized:
            normalized.append(code)
    return normalized


def encode_preferences(value: list[str] | None) -> str | None:
    return None if value is None else json.dumps(value, separators=(",", ":"))


def decode_preferences(value: str | None) -> list[str] | None:
    if value is None:
        return None
    try:
        parsed = json.loads(value)
        return normalize_preferences(parsed)
    except (ValueError, TypeError, json.JSONDecodeError):
        return None


def language_is_allowed(
    book_language: object,
    series_preferences: str | None,
    author_preferences: str | None,
    default_preferences: object,
) -> bool:
    """Apply series > author > global precedence; unknown book language stays visible."""
    language = normalize_language(book_language)
    if language is None:
        return True
    raw = series_preferences if series_preferences is not None else author_preferences
    if raw is not None:
        try:
            preferences = normalize_preferences(json.loads(raw))
        except (ValueError, TypeError, json.JSONDecodeError):
            return True
    else:
        try:
            preferences = normalize_preferences(default_preferences)
        except ValueError:
            preferences = []
    return not preferences or language in preferences
