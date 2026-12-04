from gachi.core.categories import DEFAULT_CATEGORIES, UNKNOWN_CATEGORY, resolve_categories


def test_empty_sheet_uses_default_categories():
    assert resolve_categories([]) == list(DEFAULT_CATEGORIES)
    assert resolve_categories(None) == list(DEFAULT_CATEGORIES)
    assert resolve_categories(["", "  ", None]) == list(DEFAULT_CATEGORIES)


def test_sheet_values_are_trimmed_and_deduplicated_in_order():
    assert resolve_categories([" 외식 ", "장보기", "외식", "반려동물"]) == ["외식", "장보기", "반려동물"]


def test_unknown_is_never_a_category():
    assert UNKNOWN_CATEGORY not in resolve_categories([UNKNOWN_CATEGORY, "외식"])
    assert resolve_categories([UNKNOWN_CATEGORY]) == list(DEFAULT_CATEGORIES)
