"""추출기: 결제 문자·영수증 → ExpenseDraft (요구사항 FR-07~10, NFR-08).

외부에 공개하는 기능은 두 가지입니다.
- extract(text=... 또는 image=...): 새 입력에서 지출 초안을 뽑음
- revise(draft, correction): 사용자의 수정 요청을 초안에 반영 (FR-13)

프롬프트·출력 형식·검증은 여기서만 관리하고, LLM 호출은 LLMClient에 맡깁니다.
모르는 값은 추측하지 않고 null/모름으로 두는 것이 핵심 원칙입니다 (EX-02, EX-03).

수동 확인:  python -m gachi.core.extractor samples/card_mcdonalds.txt --today 2025-11-30
"""

import copy
import hashlib
import json
import time
from dataclasses import dataclass
from datetime import date
from typing import Any

from pydantic import ValidationError

from gachi.core.categories import UNKNOWN_CATEGORY
from gachi.core.images import prepare_receipt_image
from gachi.core.llm.base import LLMBadOutput, LLMClient, LLMImage, LLMRequest
from gachi.core.models import ExpenseDraft

SYSTEM_PROMPT = """너는 부부 공동 가계부를 돕는 지출 추출기다.
사용자가 보낸 카드 결제 문자, 카톡 결제 알림, 영수증 사진에서 지출 정보를 뽑아 JSON으로만 답한다.

규칙:
1. 확실하지 않은 값은 절대 추측하지 않는다. 모르면 null로 두고, 분류를 모르면 "모름"으로 둔다.
   읽지 못한 값의 필드 이름은 missing_fields에 넣는다.
2. 결제·승인취소·환불과 관계없는 내용이면 is_expense를 false로 한다.
3. amount는 최종 결제 금액(영수증은 합계·총액·받을금액)을 원 단위 정수로 쓴다. 쉼표와 '원'은 빼고, 항상 양수로 쓴다.
   '누적' 사용액이나 할인 전 금액은 amount가 아니다.
4. 승인취소·취소·환불이면 transaction_type을 "cancel"로 한다. 그 밖의 결제는 "approval"이다.
5. date는 YYYY-MM-DD 형식이다. 연도가 없으면 오늘 날짜를 기준으로 오늘이거나 가장 가까운 과거 날짜로 정한다.
   time은 HH:MM 형식이다.
6. payment_method: 카드 결제는 "card", 현금은 "cash", 알 수 없으면 "unknown"이다.
   card_issuer는 카드사 이름(예: 삼성, 현대, 신한)만, card_last4는 카드 끝 숫자 4자리만 쓴다.
7. items에는 영수증에 적힌 품목 이름만 쓴다. 품목이 적혀 있지 않으면 빈 목록으로 둔다.
8. category는 주어진 분류표 항목 중 하나만 쓴다. 가맹점이나 품목으로 분명히 알 수 있을 때만 고르고,
   애매하면 "모름"으로 둔다. 예: 맥도날드 → 외식, 약국 → 의료, 이름만으로 무엇을 파는지 모르는 가게 → 모름.
9. evidence에는 각 값을 읽은 원문 구절을 그대로 짧게 쓴다. 키는 필드 이름이다. 예: {"amount": "합계 7,800"}
"""

REVISE_INSTRUCTION = """아래는 이미 뽑아 둔 지출 초안과 사용자의 수정 요청이다.
수정 요청에서 말한 값만 바꾸고 나머지는 그대로 둔 전체 JSON을 답한다.
수정 요청으로 값이 정해진 필드는 missing_fields에서 뺀다. 규칙 1(추측 금지)은 그대로 지킨다."""


@dataclass(frozen=True)
class Extraction:
    draft: ExpenseDraft
    model: str
    elapsed_seconds: float
    attempts: int


def build_schema(categories: list[str]) -> dict[str, Any]:
    """ExpenseDraft의 JSON 스키마에 이번 분류표를 선택지(enum)로 넣습니다."""
    schema = copy.deepcopy(ExpenseDraft.model_json_schema())
    schema["properties"]["category"]["enum"] = [*categories, UNKNOWN_CATEGORY]
    return schema


def _context_lines(today: date, categories: list[str]) -> str:
    return f"오늘 날짜: {today.isoformat()}\n분류표: {', '.join(categories)} (모르면 {UNKNOWN_CATEGORY})"


class Extractor:
    def __init__(self, llm: LLMClient, *, text_llm: LLMClient | None = None, max_image_side: int = 1500, retries: int = 1):
        self.llm = llm
        self.text_llm = text_llm or llm
        self.max_image_side = max_image_side
        self.retries = retries

    # ── 공개 기능 ───────────────────────────────────────────────
    def extract(
        self, *, today: date, categories: list[str], text: str | None = None, image: bytes | None = None
    ) -> Extraction:
        if (text is None) == (image is None):
            raise ValueError("text와 image 중 하나만 주세요")

        if image is not None:
            prepared = prepare_receipt_image(image, max_side=self.max_image_side)
            request = LLMRequest(
                system=SYSTEM_PROMPT,
                user_text=f"{_context_lines(today, categories)}\n\n첨부한 영수증 사진에서 지출 정보를 뽑아 줘.",
                json_schema=build_schema(categories),
                images=(LLMImage(prepared, "image/jpeg"),),
                context={"image_sha256": hashlib.sha256(image).hexdigest(), "today": today},
            )
            return self._run(self.llm, request, categories)

        request = LLMRequest(
            system=SYSTEM_PROMPT,
            user_text=f"{_context_lines(today, categories)}\n\n다음 메시지에서 지출 정보를 뽑아 줘.\n---\n{text}\n---",
            json_schema=build_schema(categories),
            context={"source_text": text, "today": today},
        )
        return self._run(self.text_llm, request, categories)

    def revise(self, draft: ExpenseDraft, correction: str, *, today: date, categories: list[str]) -> Extraction:
        current = draft.model_dump(mode="json")
        request = LLMRequest(
            system=SYSTEM_PROMPT,
            user_text=(
                f"{_context_lines(today, categories)}\n\n{REVISE_INSTRUCTION}\n\n"
                f"현재 초안:\n{json.dumps(current, ensure_ascii=False)}\n\n수정 요청: {correction}"
            ),
            json_schema=build_schema(categories),
            purpose="revise",
            context={"draft": current, "correction": correction, "categories": categories, "today": today},
        )
        return self._run(self.text_llm, request, categories)

    # ── 내부 ───────────────────────────────────────────────────
    def _run(self, llm: LLMClient, request: LLMRequest, categories: list[str]) -> Extraction:
        started = time.perf_counter()
        last_error: Exception | None = None
        for attempt in range(1, self.retries + 2):
            result = llm.generate_structured(request)  # LLMUnavailable / LLMRefused는 그대로 올려 보냄
            try:
                draft = self._to_draft(result.data, categories)
            except (ValidationError, TypeError, ValueError) as error:
                last_error = error
                continue
            return Extraction(draft, result.model, time.perf_counter() - started, attempt)
        raise LLMBadOutput(f"형식이 맞지 않는 답이 {self.retries + 1}번 왔어요") from last_error

    @staticmethod
    def _to_draft(data: dict[str, Any], categories: list[str]) -> ExpenseDraft:
        if not isinstance(data, dict):
            raise TypeError("JSON 객체가 아님")
        known = {k: v for k, v in data.items() if k in ExpenseDraft.model_fields}  # 모델이 덧붙인 필드는 버림
        draft = ExpenseDraft.model_validate(known)
        return normalize(draft, categories)


def normalize(draft: ExpenseDraft, categories: list[str]) -> ExpenseDraft:
    """모델 답을 core 규칙에 맞게 정리합니다.

    - 분류표에 없는 분류는 '모름'으로 바꿉니다 (추측 금지, 시트와 일치).
    - 지출인데 날짜·금액·분류가 비어 있으면 missing_fields에 넣어 되묻게 합니다.
    """
    updates: dict[str, Any] = {}
    missing = list(draft.missing_fields)

    if draft.category != UNKNOWN_CATEGORY and draft.category not in categories:
        updates["category"] = UNKNOWN_CATEGORY

    if draft.is_expense:
        category = updates.get("category", draft.category)
        for name, empty in (("date", draft.date is None), ("amount", draft.amount is None), ("category", category == UNKNOWN_CATEGORY)):
            if empty and name not in missing:
                missing.append(name)
        for name, filled in (("date", draft.date is not None), ("amount", draft.amount is not None)):
            if filled and name in missing:
                missing.remove(name)

    if missing != draft.missing_fields:
        updates["missing_fields"] = missing
    return draft.model_copy(update=updates) if updates else draft


def _main() -> None:
    import argparse
    import sys
    from pathlib import Path

    from gachi.config import load_settings
    from gachi.core.categories import DEFAULT_CATEGORIES
    from gachi.core.llm.factory import create_llms

    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="결제 문자(.txt)나 영수증 사진에서 지출 정보를 뽑아 봅니다.")
    parser.add_argument("file", type=Path)
    parser.add_argument("--today", type=date.fromisoformat, default=date.today())
    args = parser.parse_args()

    settings = load_settings()
    llm, text_llm = create_llms(settings)
    extractor = Extractor(llm, text_llm=text_llm)
    categories = list(DEFAULT_CATEGORIES)
    if args.file.suffix.lower() == ".txt":
        result = extractor.extract(text=args.file.read_text(encoding="utf-8"), today=args.today, categories=categories)
    else:
        result = extractor.extract(image=args.file.read_bytes(), today=args.today, categories=categories)
    print(json.dumps(result.draft.model_dump(mode="json"), ensure_ascii=False, indent=2))
    print(f"\n모델: {result.model} / {result.elapsed_seconds:.1f}초 / 시도 {result.attempts}번")


if __name__ == "__main__":
    _main()
