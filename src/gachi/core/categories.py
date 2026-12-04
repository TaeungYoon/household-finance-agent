"""지출 분류표.

구글 시트의 `분류표` 탭이 기준이며, 탭이 비어 있을 때만 기본 분류표를 씁니다 (요구사항 FR-09, §5.2).
"""

from collections.abc import Iterable

DEFAULT_CATEGORIES: tuple[str, ...] = (
    "장보기",
    "외식",
    "육아",
    "생활용품",
    "교통",
    "의료",
    "경조사",
    "기타",
)

# 분류를 정할 수 없을 때 쓰는 값. 이 값이면 기록하지 않고 사용자에게 묻습니다 (EX-03).
UNKNOWN_CATEGORY = "모름"


def resolve_categories(sheet_values: Iterable[str | None] | None) -> list[str]:
    """시트 `분류표` 탭에서 읽은 값을 정리해 분류 목록을 돌려줍니다.

    - 앞뒤 공백을 지우고, 빈 칸과 중복은 뺍니다(처음 나온 순서 유지).
    - `모름`은 분류 항목이 아니므로 뺍니다.
    - 남는 항목이 없으면 기본 분류표를 씁니다.
    """
    result: list[str] = []
    for value in sheet_values or ():
        if value is None:
            continue
        name = str(value).strip()
        if not name or name == UNKNOWN_CATEGORY or name in result:
            continue
        result.append(name)
    return result or list(DEFAULT_CATEGORIES)
