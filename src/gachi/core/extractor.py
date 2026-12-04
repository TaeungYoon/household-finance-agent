"""추출기: 결제 문자·영수증 → ExpenseDraft (요구사항 FR-07~10, NFR-08).

외부에 공개하는 기능은 두 가지입니다.
- extract(text=... 또는 image=...): 새 입력에서 지출 초안을 뽑음
- revise(draft, correction): 사용자의 수정 요청을 초안에 반영 (FR-13)

프롬프트·출력 형식·검증은 여기서만 관리하고, LLM 호출은 LLMClient에 맡깁니다.
모르는 값은 추측하지 않고 null/모름으로 두는 것이 핵심 원칙입니다 (EX-02, EX-03).

수동 확인:  python -m gachi.core.extractor samples/card_mcdonalds.txt --today 2025-11-30
"""

import hashlib
import json
import re
import time
from dataclasses import dataclass
from datetime import date
from typing import Any

from pydantic import ValidationError

from gachi.core.card_parser import ParsedCardMessage, parse_card_message
from gachi.core.categories import UNKNOWN_CATEGORY
from gachi.core.images import prepare_receipt_image
from gachi.core.images import DEFAULT_MAX_SIDE
from gachi.core.llm.base import LLMBadOutput, LLMClient, LLMError, LLMImage, LLMRequest
from gachi.core.models import ExpenseDraft

SYSTEM_PROMPT = """너는 부부 공동 가계부를 돕는 지출 추출기다.
사용자가 보낸 카드 결제 문자, 카톡 결제 알림, 영수증 사진에서 지출 정보를 뽑아 JSON으로만 답한다.

규칙:
1. 확실하지 않은 값은 절대 추측하지 않는다. 모르는 글자 값은 빈 문자열 ""로, 모르는 금액은 0으로,
   분류를 모르면 "모름"으로 둔다.
2. 결제·승인취소·환불과 관계없는 내용이면 is_expense를 false로 한다.
3. amount는 최종 결제 금액(영수증은 합계·총액·결제금액·받을금액)을 원 단위 정수로 쓴다. 쉼표와 '원'은 빼고, 항상 양수로 쓴다.
   '누적' 사용액, 부가세, 공급가액, 할인 전 금액은 amount가 아니다.
4. 승인취소·취소·환불이면 transaction_type을 "cancel"로 한다. 그 밖의 결제는 "approval"이다.
5. date는 YYYY-MM-DD 형식이다. 연도가 없으면 오늘 날짜를 기준으로 오늘이거나 가장 가까운 과거 날짜로 정한다.
   time은 HH:MM 형식이다.
6. payment_method: 카드 결제는 "card", 현금은 "cash"이다. 결제수단이 적혀 있지 않으면 "unknown"이다.
   card_issuer는 카드사 이름(예: 삼성, 현대, 신한)만, card_last4는 카드 끝 숫자 4자리만 쓴다.
   카드번호 뒷자리가 *로 가려져 있으면(예: 37918324******) 끝 4자리를 모르는 것이므로 card_last4는 ""로 둔다.
7. items에는 영수증에 적힌 품목 이름만 쓴다. 결제 문자처럼 품목이 적혀 있지 않으면 빈 목록 []으로 둔다.
8. category는 주어진 분류표 항목 중 하나만 쓴다. 가맹점이나 품목으로 분명히 알 수 있을 때만 고르고,
   애매하면 "모름"으로 둔다. 예: 맥도날드 → 외식, 약국 → 의료, 이름만으로 무엇을 파는지 모르는 가게 → 모름.
9. amount_evidence, date_evidence, merchant_evidence에는 금액·날짜·가맹점을 읽은 원문 구절을 그대로 짧게 쓴다.
   예: amount_evidence "합계 7,800"

예시 입력: "[Web발신] 현대5678 승인취소 홍길동 32,000원 11/30 21:30 쿠팡"
예시 답: {"is_expense": true, "transaction_type": "cancel", "date": "2025-11-30", "time": "21:30", "merchant": "쿠팡",
"items": [], "amount": 32000, "payment_method": "card", "card_issuer": "현대", "card_last4": "5678", "category": "모름",
"amount_evidence": "32,000원", "date_evidence": "11/30 21:30", "merchant_evidence": "쿠팡"}
"""

CATEGORIZE_PROMPT = """너는 부부 공동 가계부의 지출 분류기다. 결제 문자의 가맹점을 보고 분류표 중 하나를 고른다.
가맹점 이름만으로 무엇을 샀는지 분명할 때만 고르고, 여러 종류를 파는 곳(예: 쿠팡, 다이소, 편의점이 아닌 종합몰)이나
처음 보는 이름이면 "모름"으로 답한다. 추측하지 않는다. JSON으로만 답한다."""

REVISE_INSTRUCTION = """아래는 이미 뽑아 둔 지출 초안과 사용자의 수정 요청이다.
수정 요청에서 말한 값만 바꾸고 나머지는 그대로 둔 전체 JSON을 답한다. 규칙 1(추측 금지)은 그대로 지킨다."""


@dataclass(frozen=True)
class Extraction:
    draft: ExpenseDraft
    model: str
    elapsed_seconds: float
    attempts: int


# ── LLM 답 형식 ──────────────────────────────────────────────────
# 작은 로컬 모델은 "선택 사항" 칸을 통째로 빼먹고, null 허용(anyOf)·자유 형식 객체에 약합니다.
# 그래서 LLM에게는 모든 칸이 필수이고 단순한 형식을 주고, 코드에서 ExpenseDraft로 바꿉니다.
#   모르는 글자 값 → ""  /  모르는 금액 → 0  /  모르는 분류 → "모름"
EVIDENCE_FIELDS = {"amount_evidence": "amount", "date_evidence": "date", "merchant_evidence": "merchant"}


def build_schema(categories: list[str]) -> dict[str, Any]:
    """LLM에게 줄 JSON 스키마. 모든 칸이 필수이고, 분류는 이번 분류표 중에서만 고르게 합니다."""
    text = {"type": "string"}
    properties: dict[str, Any] = {
        "is_expense": {"type": "boolean"},
        "transaction_type": {"type": "string", "enum": ["approval", "cancel"]},
        "date": text,
        "time": text,
        "merchant": text,
        "items": {"type": "array", "items": text},
        "amount": {"type": "integer"},
        "payment_method": {"type": "string", "enum": ["card", "cash", "unknown"]},
        "card_issuer": text,
        "card_last4": text,
        "category": {"type": "string", "enum": [*categories, UNKNOWN_CATEGORY]},
        **{name: text for name in EVIDENCE_FIELDS},
    }
    return {"type": "object", "properties": properties, "required": list(properties)}


def from_llm_output(data: dict[str, Any]) -> dict[str, Any]:
    """LLM 답(단순 형식) → ExpenseDraft 입력값. 모르는 칸은 비워 둡니다."""
    result = {k: v for k, v in data.items() if k in ExpenseDraft.model_fields and k not in ("evidence", "missing_fields")}
    if result.get("amount") in (0, "0"):
        result["amount"] = None
    # 형식이 어긋난 값 하나 때문에 전체를 버리지 않고, 그 칸만 '모름'으로 둡니다 (추측 금지)
    result["date"] = _clean_date(result.get("date"))
    result["time"] = _clean_time(result.get("time"))
    result["card_last4"] = _clean_last4(result.get("card_last4"))
    result["evidence"] = {
        field: str(data[key]).strip()
        for key, field in EVIDENCE_FIELDS.items()
        if isinstance(data.get(key), str) and data[key].strip()
    }
    return result


def _clean_date(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value.strip()[:10]).isoformat()
    except ValueError:
        return None


def _clean_time(value: Any) -> str | None:
    match = re.match(r"\s*([01]?\d|2[0-3]):([0-5]\d)", value) if isinstance(value, str) else None
    return f"{int(match.group(1)):02d}:{match.group(2)}" if match else None


def _clean_last4(value: Any) -> str | None:
    digits = re.findall(r"\d{4}", value) if isinstance(value, str) else []
    return digits[0] if len(digits) == 1 else None


def to_llm_output(draft: ExpenseDraft | dict[str, Any]) -> dict[str, Any]:
    """ExpenseDraft → LLM 답 형식. 수정 요청 프롬프트와 가짜 LLM에서 씁니다."""
    d = draft.model_dump(mode="json") if isinstance(draft, ExpenseDraft) else dict(draft)
    evidence = d.get("evidence") or {}
    blank = lambda v: "" if v is None else v  # noqa: E731
    return {
        "is_expense": bool(d.get("is_expense")),
        "transaction_type": d.get("transaction_type") or "approval",
        "date": blank(d.get("date")),
        "time": blank(d.get("time"))[:5],
        "merchant": blank(d.get("merchant")),
        "items": list(d.get("items") or []),
        "amount": d.get("amount") or 0,
        "payment_method": d.get("payment_method") or "unknown",
        "card_issuer": blank(d.get("card_issuer")),
        "card_last4": blank(d.get("card_last4")),
        "category": d.get("category") or UNKNOWN_CATEGORY,
        **{key: evidence.get(field, "") for key, field in EVIDENCE_FIELDS.items()},
    }


_HAS_AMOUNT = re.compile(r"\d[\d,]*\s*원|\d{1,3}(?:,\d{3})+|₩\s*\d")


def _context_lines(today: date, categories: list[str]) -> str:
    return f"오늘 날짜: {today.isoformat()}\n분류표: {', '.join(categories)} (모르면 {UNKNOWN_CATEGORY})"


class Extractor:
    def __init__(self, llm: LLMClient, *, text_llm: LLMClient | None = None, max_image_side: int = DEFAULT_MAX_SIDE, retries: int = 1):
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
                # 영수증에는 연도까지 적혀 있으므로 오늘 날짜를 주지 않습니다.
                # (작은 모델이 영수증 날짜 대신 오늘 날짜를 베껴 쓰는 문제가 있었음, 2-1단계)
                user_text=f"분류표: {', '.join(categories)} (모르면 {UNKNOWN_CATEGORY})\n\n"
                '첨부한 영수증 사진에서 지출 정보를 뽑아 줘. 영수증에 날짜가 없으면 date는 ""로 둬.',
                json_schema=build_schema(categories),
                images=(LLMImage(prepared, "image/jpeg"),),
                context={"image_sha256": hashlib.sha256(image).hexdigest(), "today": today},
            )
            return self._run(self.llm, request, categories)

        parsed = parse_card_message(text, today)
        if parsed is not None:
            return self._from_card_message(parsed, text, categories)
        if not _HAS_AMOUNT.search(text):
            # 금액이 하나도 없는 글은 지출 내역이 아님 (LLM을 부르지 않음, EX-01)
            return Extraction(ExpenseDraft(is_expense=False), "규칙", 0.0, 1)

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
                f"현재 초안:\n{json.dumps(to_llm_output(draft), ensure_ascii=False)}\n\n수정 요청: {correction}"
            ),
            json_schema=build_schema(categories),
            purpose="revise",
            context={"draft": current, "correction": correction, "categories": categories, "today": today},
        )
        return self._run(self.text_llm, request, categories)

    # ── 내부 ───────────────────────────────────────────────────
    def _from_card_message(self, parsed: ParsedCardMessage, text: str, categories: list[str]) -> Extraction:
        """규칙으로 읽은 카드 문자: 값은 규칙 결과를 쓰고, LLM에는 분류만 묻습니다.

        분류 LLM이 실패해도(꺼짐·시간 초과) 기록을 막지 않고 분류를 '모름'으로 두어 사용자에게 묻습니다.
        """
        started = time.perf_counter()
        category, model = UNKNOWN_CATEGORY, "규칙"
        request = LLMRequest(
            system=CATEGORIZE_PROMPT,
            user_text=f"분류표: {', '.join(categories)} (모르면 {UNKNOWN_CATEGORY})\n가맹점: {parsed.merchant}\n결제 문자:\n---\n{text}\n---",
            json_schema={
                "type": "object",
                "properties": {"category": {"type": "string", "enum": [*categories, UNKNOWN_CATEGORY]}},
                "required": ["category"],
            },
            purpose="categorize",
            context={"source_text": text},
        )
        try:
            result = self.text_llm.generate_structured(request)
            answer = result.data.get("category") if isinstance(result.data, dict) else None
            if answer in categories:
                category = answer
            model = f"규칙+{result.model}"
        except LLMError:
            pass

        draft = ExpenseDraft(
            is_expense=True,
            transaction_type=parsed.transaction_type,
            date=parsed.date,
            time=parsed.time,
            merchant=parsed.merchant,
            amount=parsed.amount,
            payment_method="card",
            card_issuer=parsed.card_issuer,
            card_last4=parsed.card_last4,
            category=category,
            evidence=parsed.evidence,
        )
        return Extraction(normalize(draft, categories), model, time.perf_counter() - started, 1)

    def _run(self, llm: LLMClient, request: LLMRequest, categories: list[str]) -> Extraction:
        started = time.perf_counter()
        last_error: Exception | None = None
        for attempt in range(1, self.retries + 2):
            try:
                # LLMUnavailable / LLMRefused는 재시도하지 않고 그대로 올려 보냄
                result = llm.generate_structured(request)
                draft = self._to_draft(result.data, categories)
            except (LLMBadOutput, ValidationError, TypeError, ValueError) as error:
                last_error = error
                continue
            return Extraction(draft, result.model, time.perf_counter() - started, attempt)
        raise LLMBadOutput(f"형식이 맞지 않는 답이 {self.retries + 1}번 왔어요") from last_error

    @staticmethod
    def _to_draft(data: dict[str, Any], categories: list[str]) -> ExpenseDraft:
        if not isinstance(data, dict):
            raise TypeError("JSON 객체가 아님")
        draft = ExpenseDraft.model_validate(from_llm_output(data))  # 모델이 덧붙인 필드는 버림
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

    # 금액·결제수단·품목이 하나도 없으면 지출 내역으로 보지 않습니다 (예: "오늘 저녁 뭐 먹지?")
    if draft.is_expense and draft.amount is None and draft.payment_method == "unknown" and not draft.items:
        return draft.model_copy(update={"is_expense": False, "category": UNKNOWN_CATEGORY, "missing_fields": []})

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
