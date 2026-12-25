"""Tests for Missing Books language preference inheritance and normalization."""
import json

import pytest

from app.discovery.language_preferences import (
    decode_preferences,
    encode_preferences,
    language_is_allowed,
    normalize_language,
    normalize_preferences,
)


@pytest.mark.parametrize(("raw", "expected"), [
    ("Dutch", "nl"), ("Nederlands", "nl"), ("dut", "nl"), ("nld", "nl"),
    ("English", "en"), ("eng", "en"), ("en", "en"),
    ("German", "de"), ("ger", "de"), ("deu", "de"),
])
def test_language_aliases_normalize(raw, expected):
    assert normalize_language(raw) == expected


def test_preferences_deduplicate_and_round_trip():
    prefs = normalize_preferences(["Dutch", "nld", "English"])
    assert prefs == ["nl", "en"]
    assert decode_preferences(encode_preferences(prefs)) == prefs


def test_none_inherits_but_empty_list_means_all():
    assert normalize_preferences(None) is None
    assert normalize_preferences([]) == []


def test_rejects_unknown_preference_language():
    with pytest.raises(ValueError, match="unsupported language"):
        normalize_preferences(["Klingon"])


def test_series_preference_overrides_author_and_global():
    author = json.dumps(["en"])
    series = json.dumps(["nl"])
    assert language_is_allowed("Dutch", series, author, ["de"])
    assert not language_is_allowed("English", series, author, ["de"])


def test_author_preference_overrides_global_when_series_inherits():
    author = json.dumps(["nl"])
    assert language_is_allowed("Nederlands", None, author, ["en"])
    assert not language_is_allowed("English", None, author, ["en"])


def test_global_default_applies_when_author_and_series_inherit():
    assert language_is_allowed("eng", None, None, ["English"])
    assert not language_is_allowed("Dutch", None, None, ["English"])


@pytest.mark.parametrize("unknown", [None, "", "Klingon", "xx", "und"])
def test_unknown_book_language_always_remains_visible(unknown):
    assert language_is_allowed(unknown, json.dumps(["nl"]), json.dumps(["nl"]), ["nl"])
