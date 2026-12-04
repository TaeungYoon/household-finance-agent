"""카드 결제 문자를 정해진 규칙으로 먼저 읽습니다 (2-1단계 결정 ①).

카드사 승인 문자는 형식이 거의 정해져 있어서, 금액·날짜·시각·카드·승인/취소·가맹점은
규칙(정규식)으로 빠르고 정확하게 읽을 수 있습니다. LLM에는 분류만 맡깁니다.

규칙에 맞지 않으면(처음 보는 형식, 가맹점을 찾지 못함 등) None을 돌려주고,
그때는 지금처럼 LLM이 전체를 추출합니다. 추측해서 채우지 않습니다.
"""

import re
from dataclasses import dataclass, field
from datetime import date, time

# 문자에 나오는 카드사 표기 → 시트에 쓸 이름
ISSUERS: tuple[tuple[str, str], ...] = (
    ("KB국민", "국민"), ("국민", "국민"), ("NH농협", "농협"), ("농협", "농협"), ("삼성", "삼성"),
    ("현대", "현대"), ("신한", "신한"), ("롯데", "롯데"), ("하나", "하나"), ("우리", "우리"),
    ("BC", "BC"), ("비씨", "BC"), ("씨티", "씨티"), ("카카오뱅크", "카카오뱅크"), ("토스", "토스"),
)

_CANCEL = re.compile(r"승인\s*취소|취소|환불")
_APPROVAL = re.compile(r"승인")
_AMOUNT = re.compile(r"(?<![\d,])(\d{1,3}(?:,\d{3})+|\d+)\s*원")
_NOT_PAYMENT_AMOUNT = re.compile(r"(누적|잔액|한도|포인트|적립)\s*:?\s*$")
_DATETIME = re.compile(r"(?<!\d)(\d{1,2})/(\d{1,2})\s+(\d{1,2}):(\d{2})")
_SKIP_LINE = re.compile(r"web발신|누적|잔액|한도|님|승인|취소|일시불|할부|^\[.*\]$", re.IGNORECASE)


@dataclass(frozen=True)
class ParsedCardMessage:
    transaction_type: str  # "approval" 또는 "cancel"
    amount: int
    date: date
    time: time
    merchant: str
    card_issuer: str | None
    card_last4: str | None
    evidence: dict[str, str] = field(default_factory=dict)


def _infer_year(month: int, day: int, today: date) -> date | None:
    """연도가 없는 날짜: 오늘이거나 가장 가까운 과거 날짜로 봅니다."""
    try:
        candidate = date(today.year, month, day)
    except ValueError:
        return None
    if candidate > today:
        try:
            candidate = date(today.year - 1, month, day)
        except ValueError:
            return None
    return candidate


def _find_amount(text: str) -> tuple[int, str] | None:
    for match in _AMOUNT.finditer(text):
        before = text[max(0, match.start() - 6) : match.start()]
        if _NOT_PAYMENT_AMOUNT.search(before):
            continue
        return int(match.group(1).replace(",", "")), match.group(0)
    return None


def _find_card(text: str) -> tuple[str | None, str | None]:
    """카드사와 끝 4자리. 같은 카드사가 여러 번 나오면 숫자가 붙은 쪽을 씁니다.

    끝 4자리는 '삼성1234', '신한(9012)' 형식만 인정합니다. '1*2*'처럼 가려져 있으면 비워 둡니다.
    """
    for label, name in ISSUERS:
        found = False
        for match in re.finditer(re.escape(label), text):
            found = True
            digits = re.match(r"(?:카드)?\s*\(?(\d{4})(?![\d*])", text[match.end() : match.end() + 10])
            if digits:
                return name, digits.group(1)
        if found:
            return name, None
    return None, None


def _find_merchant(lines: list[str], datetime_line: int, datetime_end: int) -> str | None:
    # 1) '11/30 18:00 맥도날드'처럼 시각 뒤에 붙어 있는 경우
    rest = lines[datetime_line][datetime_end:].strip()
    if rest and not _SKIP_LINE.search(rest) and not _AMOUNT.search(rest):
        return rest
    # 2) 시각 다음 줄에 따로 있는 경우
    for line in lines[datetime_line + 1 :]:
        line = line.strip()
        if line and not _SKIP_LINE.search(line) and not _AMOUNT.search(line):
            return line
    return None


def parse_card_message(text: str, today: date) -> ParsedCardMessage | None:
    """카드 승인·취소 문자면 읽은 값을, 아니면 None을 돌려줍니다."""
    if not text or not _APPROVAL.search(text) and not _CANCEL.search(text):
        return None
    transaction_type = "cancel" if _CANCEL.search(text) else "approval"

    amount = _find_amount(text)
    if amount is None:
        return None

    lines = text.splitlines()
    for index, line in enumerate(lines):
        dt = _DATETIME.search(line)
        if dt:
            break
    else:
        return None
    month, day, hour, minute = (int(g) for g in dt.groups())
    when = _infer_year(month, day, today)
    if when is None or hour > 23:
        return None

    merchant = _find_merchant(lines, index, dt.end())
    if not merchant:
        return None

    issuer, last4 = _find_card(text.replace(merchant, " "))  # '하나로마트' 같은 가맹점 이름은 카드사로 보지 않음
    return ParsedCardMessage(
        transaction_type=transaction_type,
        amount=amount[0],
        date=when,
        time=time(hour, minute),
        merchant=merchant,
        card_issuer=issuer,
        card_last4=last4,
        evidence={"amount": amount[1], "date": dt.group(0), "merchant": merchant},
    )
