"""Language preference normalization and validation for Missing Books.

Preferences are stored as JSON arrays of ISO 639-1 codes. NULL means inherit;
an empty array means no language restriction. Unknown book languages are
never classified as a mismatch by the filtering layer.
"""
from __future__ import annotations

import json
import re

from app.config import LANGUAGE_OPTIONS

_NAME_TO_CODE = {
    "afrikaans": "af", "albanian": "sq", "arabic": "ar", "armenian": "hy",
    "basque": "eu", "bengali": "bn", "bulgarian": "bg", "catalan": "ca",
    "chinese": "zh", "croatian": "hr", "czech": "cs", "danish": "da",
    "dutch": "nl", "nederlands": "nl", "english": "en", "estonian": "et",
    "filipino": "tl", "finnish": "fi", "french": "fr", "galician": "gl",
    "georgian": "ka", "german": "de", "greek": "el", "gujarati": "gu",
    "hebrew": "he", "hindi": "hi", "hungarian": "hu", "icelandic": "is",
    "indonesian": "id", "irish": "ga", "italian": "it", "japanese": "ja",
    "kannada": "kn", "korean": "ko", "latin": "la", "latvian": "lv",
    "lithuanian": "lt", "macedonian": "mk", "malay": "ms",
    "malayalam": "ml", "maltese": "mt", "marathi": "mr", "mongolian": "mn",
    "norwegian": "no", "persian": "fa", "polish": "pl", "portuguese": "pt",
    "punjabi": "pa", "romanian": "ro", "russian": "ru", "serbian": "sr",
    "slovak": "sk", "slovenian": "sl", "spanish": "es", "swahili": "sw",
    "swedish": "sv", "tamil": "ta", "telugu": "te", "thai": "th",
    "turkish": "tr", "ukrainian": "uk", "urdu": "ur", "vietnamese": "vi",
    "welsh": "cy",
}
_ALIASES = {
    "dut": "nl", "nld": "nl", "eng": "en", "fre": "fr", "fra": "fr",
    "ger": "de", "deu": "de", "spa": "es", "ita": "it", "por": "pt",
    "jpn": "ja", "chi": "zh", "zho": "zh", "nob": "no", "nor": "no",
}
_VALID_CODES = set(_NAME_TO_CODE.values()) | set(_ALIASES.values())


def normalize_language(value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    raw = re.sub(r"[^a-z]", "", value.strip().lower())
    return _ALIASES.get(raw, _NAME_TO_CODE.get(raw, raw if raw in _VALID_CODES else None))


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
