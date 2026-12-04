from datetime import date, time

import pytest

from gachi.core.card_parser import parse_card_message

TODAY = date(2025, 11, 30)


def parse(text, today=TODAY):
    return parse_card_message(text, today)


def test_samsung_web_message():
    p = parse("[Web발신]\n삼성1234승인 홍길동\n10,000원 일시불\n11/30 18:00 맥도날드\n누적523,000원\n")
    assert (p.transaction_type, p.amount, p.date, p.time) == ("approval", 10000, TODAY, time(18, 0))
    assert (p.merchant, p.card_issuer, p.card_last4) == ("맥도날드", "삼성", "1234")


def test_accumulated_amount_is_not_the_payment():
    p = parse("[Web발신]\n삼성1234승인 홍길동\n누적523,000원\n10,000원 일시불\n11/30 18:00 맥도날드")
    assert p.amount == 10000


def test_cancel_message():
    p = parse("[Web발신]\n현대5678 승인취소 홍길동\n32,000원\n11/30 21:30 쿠팡\n")
    assert (p.transaction_type, p.amount, p.merchant, p.card_last4) == ("cancel", 32000, "쿠팡", "5678")


def test_kakao_style_merchant_on_next_line_and_card_in_parentheses():
    p = parse("[신한카드] 승인\n홍*동님 신한(9012)\n35,000원 일시불\n11/30 12:15\n아이옷몰\n")
    assert (p.merchant, p.card_issuer, p.card_last4, p.time) == ("아이옷몰", "신한", "9012", time(12, 15))


def test_masked_card_number_leaves_last4_blank():
    p = parse("KB국민카드1*2*승인\n홍*동님\n12,500원 일시불\n11/30 13:20 스타벅스\n누적1,234,000원")
    assert (p.card_issuer, p.card_last4, p.amount, p.merchant) == ("국민", None, 12500, "스타벅스")


def test_merchant_name_containing_issuer_is_not_the_issuer():
    p = parse("현대5678승인 홍길동\n45,000원 일시불\n11/30 10:00 하나로마트")
    assert (p.card_issuer, p.merchant) == ("현대", "하나로마트")


def test_date_without_year_is_today_or_past():
    p = parse("삼성1234승인\n5,000원\n12/31 09:00 카페", today=date(2026, 1, 2))
    assert p.date == date(2025, 12, 31)


@pytest.mark.parametrize(
    "text",
    [
        "오늘 저녁 뭐 먹지?",
        "삼성1234승인 홍길동 11/30 18:00 맥도날드",  # 금액 없음
        "삼성1234승인 홍길동\n10,000원 일시불",  # 날짜·시각 없음
        "삼성1234승인\n10,000원\n11/30 18:00\n누적20,000원",  # 가맹점 없음
        "결제 금액 10,000원 11/30 18:00 맥도날드",  # 승인/취소 표시 없음
        "삼성1234승인\n10,000원\n13/45 18:00 맥도날드",  # 없는 날짜
    ],
)
def test_unrecognized_messages_return_none(text):
    assert parse(text) is None
