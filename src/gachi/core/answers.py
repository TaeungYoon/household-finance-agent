"""사용자의 짧은 답(금액·날짜)을 코드로 읽습니다 (EX-02). LLM을 부르지 않아 바로 답합니다.

읽을 수 없으면 None을 돌려주고, 그때는 다시 묻습니다. 추측하지 않습니다.
"""

import re
from datetime import date, timedelta

_KOREAN_UNITS = {"만": 10_000, "천": 1_000}


def parse_amount_answer(text: str) -> int | None:
    """'12,000', '12000원', '1만2천원', '₩3,500' → 정수. 0이나 읽을 수 없는 값은 None."""
    cleaned = (text or "").replace(" ", "").replace("₩", "").rstrip("원")
    if re.fullmatch(r"\d{1,3}(,\d{3})+|\d+", cleaned):
        value = int(cleaned.replace(",", ""))
        return value or None
    match = re.fullmatch(r"(?:(\d+)만)?(?:(\d+)천)?(\d+)?", cleaned)
    if match and any(match.groups()):
        man, cheon, rest = (int(g) if g else 0 for g in match.groups())
        value = man * 10_000 + cheon * 1_000 + rest
        return value or None
    return None


def parse_date_answer(text: str, today: date) -> date | None:
    """'오늘', '어제', '그제', '11/29', '11월 29일', '29일', '2025-11-29' → 날짜. 미래 날짜는 None."""
    t = (text or "").strip()
    relative = {"오늘": 0, "어제": 1, "그제": 2, "그저께": 2}
    if t in relative:
        return today - timedelta(days=relative[t])

    candidate: date | None = None
    try:
        if m := re.fullmatch(r"(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?", t):
            candidate = date(int(m[1]), int(m[2]), int(m[3]))
        elif m := re.fullmatch(r"(\d{1,2})\s*(?:/|월)\s*(\d{1,2})\s*일?", t):
            candidate = date(today.year, int(m[1]), int(m[2]))
            if candidate > today:
                candidate = date(today.year - 1, int(m[1]), int(m[2]))
        elif m := re.fullmatch(r"(\d{1,2})\s*일", t):
            candidate = _this_or_last_month(int(m[1]), today)
    except ValueError:
        return None
    if candidate is None or candidate > today:
        return None
    return candidate


def _this_or_last_month(day: int, today: date) -> date | None:
    """'29일'처럼 일만 말하면 이번 달, 이번 달에 없거나 미래면 지난달."""
    try:
        candidate = date(today.year, today.month, day)
        if candidate <= today:
            return candidate
    except ValueError:
        pass
    last = today.replace(day=1) - timedelta(days=1)
    try:
        return date(last.year, last.month, day)
    except ValueError:
        return None


def amount_matches_evidence(amount: int | None, evidence: str | None) -> bool:
    """근거 문구에 금액과 같은 숫자가 있으면 True (EX-11). 근거에 숫자가 없으면 판단하지 않고 True."""
    if amount is None or not evidence:
        return True
    numbers = [int(n.replace(",", "")) for n in re.findall(r"\d{1,3}(?:,\d{3})+|\d+", evidence)]
    numbers = [n for n in numbers if n >= 100]  # '1팩', '11/30' 같은 작은 숫자는 금액 후보에서 뺌
    return not numbers or amount in numbers
