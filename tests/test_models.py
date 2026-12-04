from datetime import date, datetime, time

import pytest
from pydantic import ValidationError

from gachi.core.categories import UNKNOWN_CATEGORY
from gachi.core.models import LEDGER_COLUMNS, DraftNotReady, ExpenseDraft, LedgerRow

ENTERED_AT = datetime(2025, 11, 30, 18, 5)


def card_draft(**overrides) -> ExpenseDraft:
    data = dict(
        is_expense=True,
        date="2025-11-30",
        time="18:00",
        merchant="맥도날드",
        amount=10000,
        payment_method="card",
        card_issuer="삼성",
        card_last4="1234",
        category="외식",
        evidence={"amount": "10,000원 일시불", "merchant": "11/30 18:00 맥도날드"},
    )
    data.update(overrides)
    return ExpenseDraft(**data)


# ── ExpenseDraft: 작은 모델의 출력 차이 정리 ─────────────────────
def test_parses_iso_date_and_time():
    draft = card_draft()
    assert draft.date == date(2025, 11, 30)
    assert draft.time == time(18, 0)


def test_amount_string_with_commas_and_won_is_parsed():
    assert card_draft(amount="10,000원").amount == 10000


@pytest.mark.parametrize("blank", ["", "  ", "null", "None", "모름"])
def test_blank_values_become_none(blank):
    draft = card_draft(date=blank, merchant=blank, amount=blank, card_last4=blank)
    assert draft.date is None
    assert draft.merchant is None
    assert draft.amount is None
    assert draft.card_last4 is None


def test_missing_category_becomes_unknown():
    assert card_draft(category="").category == UNKNOWN_CATEGORY
    assert card_draft(category=None).category_unknown


def test_negative_amount_is_rejected():
    with pytest.raises(ValidationError):
        card_draft(amount=-1000)


def test_card_last4_must_be_four_digits():
    with pytest.raises(ValidationError):
        card_draft(card_last4="12")


def test_unknown_fields_are_rejected():
    with pytest.raises(ValidationError):
        card_draft(surprise="x")


def test_missing_fields_keeps_only_known_names():
    draft = card_draft(missing_fields=["amount", "amount", "weather", "category"])
    assert draft.missing_fields == ["amount", "category"]


def test_items_accepts_single_string_and_drops_blanks():
    assert card_draft(items="딸기").items == ["딸기"]
    assert card_draft(items=["딸기", " ", "우유"]).items == ["딸기", "우유"]


# ── 표시용 문구 ──────────────────────────────────────────────
def test_payment_labels():
    assert card_draft().payment_label() == "카드(삼성1234)"
    assert card_draft(card_issuer=None).payment_label() == "카드(1234)"
    assert card_draft(card_issuer=None, card_last4=None).payment_label() == "카드"
    assert card_draft(payment_method="cash").payment_label() == "현금"
    assert card_draft(payment_method="unknown").payment_label() == "모름"


def test_merchant_items_label():
    assert card_draft(merchant="행복마트", items=["딸기", "우유"]).merchant_items_label() == "행복마트 (딸기, 우유)"
    assert card_draft().merchant_items_label() == "맥도날드"
    assert card_draft(merchant=None, items=["딸기"]).merchant_items_label() == "딸기"


def test_evidence_text_is_phrases_only_without_duplicates():
    draft = card_draft(evidence={"amount": "합계 7,800", "date": "2025-11-30", "x": "합계 7,800"})
    assert draft.evidence_text() == "합계 7,800 / 2025-11-30"


# ── LedgerRow ───────────────────────────────────────────────
def test_ledger_row_from_card_draft_matches_sheet_columns():
    row = LedgerRow.from_draft(card_draft(), payer="웅이", entered_by="웅이", entered_at=ENTERED_AT)
    values = row.to_row()
    assert len(values) == len(LEDGER_COLUMNS)
    assert values == [
        "2025-11-30",
        "웅이",
        "카드(삼성1234)",
        "맥도날드",
        "외식",
        10000,
        "10,000원 일시불 / 11/30 18:00 맥도날드",
        "2025-11-30 18:05",
        "웅이",
    ]


def test_cancel_can_be_recorded_as_negative():
    draft = card_draft(transaction_type="cancel")
    row = LedgerRow.from_draft(draft, payer="웅이", entered_by="별이", entered_at=ENTERED_AT, as_negative=True)
    assert row.amount == -10000
    assert row.entered_by == "별이"


@pytest.mark.parametrize(
    "overrides, problem",
    [
        ({"date": None}, "date"),
        ({"amount": None}, "amount"),
        ({"category": UNKNOWN_CATEGORY}, "category"),
        ({"is_expense": False}, "지출 내역이 아님"),
    ],
)
def test_unconfirmed_values_are_never_recorded(overrides, problem):
    with pytest.raises(DraftNotReady, match=problem):
        LedgerRow.from_draft(card_draft(**overrides), payer="웅이", entered_by="웅이", entered_at=ENTERED_AT)
