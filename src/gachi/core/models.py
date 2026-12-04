"""데이터 모델: 추출 결과(ExpenseDraft)와 시트 한 줄(LedgerRow).

요구사항 §5.1(시트 컬럼), §5.3(추출 결과)을 따릅니다.
ExpenseDraft는 LLM이 돌려줄 JSON 형식이기도 해서, 작은 로컬 모델이 흔히 내는
형식 차이(빈 문자열, "10,000원" 같은 금액 문자열)는 여기서 너그럽게 정리합니다.
"""

import re
from datetime import date as Date
from datetime import datetime
from datetime import time as Time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from gachi.core.categories import UNKNOWN_CATEGORY

# 구글 시트 `지출내역` 탭 컬럼 순서 (§5.1)
LEDGER_COLUMNS: tuple[str, ...] = (
    "날짜",
    "결제자",
    "결제수단",
    "가맹점/품목",
    "분류",
    "금액",
    "원문",
    "입력시각",
    "입력자",
)

# 사용자에게 되물을 수 있는 필드 (missing_fields에 들어갈 수 있는 값)
ASKABLE_FIELDS: tuple[str, ...] = (
    "date",
    "time",
    "merchant",
    "items",
    "amount",
    "payment_method",
    "category",
)

TransactionType = Literal["approval", "cancel"]
PaymentMethod = Literal["card", "cash", "unknown"]


def _blank_to_none(value):
    if isinstance(value, str) and value.strip().lower() in {"", "null", "none", "모름", "unknown"}:
        return None
    return value


class ExpenseDraft(BaseModel):
    """결제 문자나 영수증에서 추출한, 아직 확인받지 않은 지출 초안."""

    model_config = ConfigDict(extra="forbid")

    is_expense: bool = Field(description="지출(결제·취소) 관련 내용이면 true")
    transaction_type: TransactionType = Field(
        default="approval", description="approval=승인, cancel=승인취소·환불"
    )
    date: Date | None = Field(default=None, description="지출 날짜 YYYY-MM-DD. 모르면 null")
    time: Time | None = Field(default=None, description="결제 시각 HH:MM. 모르면 null")
    merchant: str | None = Field(default=None, description="가맹점·가게 이름. 모르면 null")
    items: list[str] = Field(default_factory=list, description="품목. 없으면 빈 목록")
    amount: int | None = Field(default=None, ge=0, description="결제 금액(원, 양수). 모르면 null")
    payment_method: PaymentMethod = Field(default="unknown", description="card/cash/unknown")
    card_issuer: str | None = Field(default=None, description="카드사 이름(예: 삼성). 모르면 null")
    card_last4: str | None = Field(default=None, description="카드 끝 4자리. 모르면 null")
    category: str = Field(default=UNKNOWN_CATEGORY, description="분류표 항목 하나. 모르면 '모름'")
    evidence: dict[str, str] = Field(
        default_factory=dict, description="필드 이름 → 그 값을 뽑아낸 원문 구절"
    )
    missing_fields: list[str] = Field(default_factory=list, description="읽지 못한 필드 이름")

    # ── 작은 모델의 출력 차이를 정리하는 검증기 ──────────────────────
    @field_validator("date", "time", "merchant", "card_issuer", "card_last4", mode="before")
    @classmethod
    def _optional_blank(cls, value):
        return _blank_to_none(value)

    @field_validator("merchant", "card_issuer")
    @classmethod
    def _strip_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

    @field_validator("amount", mode="before")
    @classmethod
    def _parse_amount(cls, value):
        value = _blank_to_none(value)
        if isinstance(value, str):
            digits = re.sub(r"[^\d]", "", value)
            if not digits:
                return None
            return int(digits)
        return value

    @field_validator("card_last4")
    @classmethod
    def _check_last4(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not re.fullmatch(r"\d{4}", value):
            raise ValueError("card_last4는 숫자 4자리여야 합니다")
        return value

    @field_validator("items", mode="before")
    @classmethod
    def _clean_items(cls, value):
        if value is None:
            return []
        if isinstance(value, str):
            value = [value]
        return [str(v).strip() for v in value if str(v).strip()]

    @field_validator("category", mode="before")
    @classmethod
    def _category_default(cls, value):
        value = _blank_to_none(value)
        return UNKNOWN_CATEGORY if value is None else str(value).strip()

    @field_validator("evidence", mode="before")
    @classmethod
    def _clean_evidence(cls, value):
        if not value:
            return {}
        return {str(k): str(v).strip() for k, v in dict(value).items() if v and str(v).strip()}

    @field_validator("missing_fields", mode="before")
    @classmethod
    def _known_missing_fields(cls, value):
        if not value:
            return []
        seen: list[str] = []
        for name in value:
            name = str(name).strip()
            if name in ASKABLE_FIELDS and name not in seen:
                seen.append(name)
        return seen

    # ── 화면 표시용 도우미 ──────────────────────────────────────
    @property
    def category_unknown(self) -> bool:
        return self.category == UNKNOWN_CATEGORY

    def payment_label(self) -> str:
        """시트 `결제수단` 컬럼 값. 예: 카드(삼성1234), 카드, 현금, 모름"""
        if self.payment_method == "cash":
            return "현금"
        if self.payment_method == "card":
            detail = f"{self.card_issuer or ''}{self.card_last4 or ''}"
            return f"카드({detail})" if detail else "카드"
        return "모름"

    def merchant_items_label(self) -> str:
        """시트 `가맹점/품목` 컬럼 값. 예: 행복마트 (딸기, 우유)"""
        items = ", ".join(self.items)
        if self.merchant and items:
            return f"{self.merchant} ({items})"
        return self.merchant or items

    def evidence_text(self) -> str:
        """시트 `원문` 컬럼 값: 근거 문구만, 중복 없이 이어 붙임 (§5.5 선택지 B)."""
        phrases: list[str] = []
        for phrase in self.evidence.values():
            if phrase not in phrases:
                phrases.append(phrase)
        return " / ".join(phrases)


class DraftNotReady(ValueError):
    """확인받지 않은 값이 남아 있어 시트에 기록할 수 없음."""


class LedgerRow(BaseModel):
    """구글 시트 `지출내역` 탭의 한 줄 (§5.1)."""

    model_config = ConfigDict(extra="forbid")

    date: Date
    payer: str
    payment_method: str
    merchant_items: str
    category: str
    amount: int  # 원 단위. 취소·환불은 음수
    evidence: str
    entered_at: datetime
    entered_by: str

    @classmethod
    def from_draft(
        cls,
        draft: ExpenseDraft,
        *,
        payer: str,
        entered_by: str,
        entered_at: datetime,
        as_negative: bool = False,
    ) -> "LedgerRow":
        """확인이 끝난 초안을 시트 한 줄로 바꿉니다.

        날짜·금액·분류가 정해지지 않았으면 DraftNotReady를 냅니다.
        (모르는 값을 추측해서 기록하지 않는다는 원칙, EX-02·EX-03)
        """
        problems: list[str] = []
        if not draft.is_expense:
            problems.append("지출 내역이 아님")
        if draft.date is None:
            problems.append("date")
        if draft.amount is None:
            problems.append("amount")
        if draft.category_unknown:
            problems.append("category")
        if problems:
            raise DraftNotReady(", ".join(problems))

        amount = -draft.amount if as_negative else draft.amount
        return cls(
            date=draft.date,
            payer=payer,
            payment_method=draft.payment_label(),
            merchant_items=draft.merchant_items_label(),
            category=draft.category,
            amount=amount,
            evidence=draft.evidence_text(),
            entered_at=entered_at,
            entered_by=entered_by,
        )

    def to_row(self) -> list[str | int]:
        """LEDGER_COLUMNS 순서의 값 목록."""
        return [
            self.date.isoformat(),
            self.payer,
            self.payment_method,
            self.merchant_items,
            self.category,
            self.amount,
            self.evidence,
            self.entered_at.strftime("%Y-%m-%d %H:%M"),
            self.entered_by,
        ]
