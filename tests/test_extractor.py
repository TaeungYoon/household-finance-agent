import io
import json
from datetime import date

import pytest
from PIL import Image

from gachi.core.categories import DEFAULT_CATEGORIES, UNKNOWN_CATEGORY
from gachi.core.extractor import SYSTEM_PROMPT, Extractor, build_schema, from_llm_output, normalize, to_llm_output
from gachi.core.images import InvalidImage, prepare_receipt_image
from gachi.core.llm.base import LLMBadOutput, LLMClient, LLMRequest, LLMResult, LLMUnavailable
from gachi.core.llm.factory import SAMPLES_DIR
from gachi.core.llm.fake import FakeLLM, load_expectations
from gachi.core.models import ExpenseDraft
from gachi.tools.check_extraction import run

TODAY = date(2025, 11, 30)
CATEGORIES = list(DEFAULT_CATEGORIES)


@pytest.fixture
def fake() -> FakeLLM:
    return FakeLLM(SAMPLES_DIR)


@pytest.fixture
def extractor(fake) -> Extractor:
    return Extractor(fake)


def sample_text(name: str) -> str:
    return (SAMPLES_DIR / name).read_text(encoding="utf-8")


def sample_bytes(name: str) -> bytes:
    return (SAMPLES_DIR / name).read_bytes()


class ScriptedLLM(LLMClient):
    """정해진 답(또는 예외)을 순서대로 돌려주는 테스트용 LLM."""

    name = "scripted"

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = 0

    def generate_structured(self, request: LLMRequest) -> LLMResult:
        self.calls += 1
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return LLMResult(data=answer, model=self.name, elapsed_seconds=0.0)


# ── 샘플 전체: 가짜 LLM으로 정답과 일치 ─────────────────────────
def test_every_sample_matches_expected_with_fake_llm(extractor):
    results = run(extractor, SAMPLES_DIR)
    assert len(results) == len(load_expectations(SAMPLES_DIR)) == 8
    assert all(r.passed for r in results), [(r.name, r.wrong, r.error) for r in results if not r.passed]


# ── 시나리오별 추출 ─────────────────────────────────────────────
def test_card_message(extractor):
    draft = extractor.extract(text=sample_text("card_mcdonalds.txt"), today=TODAY, categories=CATEGORIES).draft
    assert (draft.amount, draft.category, draft.payment_label()) == (10000, "외식", "카드(삼성1234)")
    assert draft.missing_fields == []


def test_cancel_message_is_more_specific_than_approval(extractor):
    draft = extractor.extract(text=sample_text("card_coupang_cancel.txt"), today=TODAY, categories=CATEGORIES).draft
    assert draft.transaction_type == "cancel"
    approval = extractor.extract(text=sample_text("card_coupang.txt"), today=TODAY, categories=CATEGORIES).draft
    assert approval.transaction_type == "approval"


def test_not_expense(extractor):
    draft = extractor.extract(text="오늘 저녁 뭐 먹지?", today=TODAY, categories=CATEGORIES).draft
    assert draft.is_expense is False


def test_receipt_without_items_asks_instead_of_guessing(extractor):
    draft = extractor.extract(image=sample_bytes("receipt_simple_store.png"), today=TODAY, categories=CATEGORIES).draft
    assert draft.category == UNKNOWN_CATEGORY
    assert {"category", "date"} <= set(draft.missing_fields)
    assert draft.amount == 15000


def test_yesterday_receipt_keeps_its_own_date(extractor):
    draft = extractor.extract(image=sample_bytes("receipt_pharmacy_yesterday.png"), today=TODAY, categories=CATEGORIES).draft
    assert draft.date == date(2025, 11, 29)


def test_revise_changes_only_what_user_said(extractor):
    first = extractor.extract(text=sample_text("card_coupang.txt"), today=TODAY, categories=CATEGORIES).draft
    assert first.category == UNKNOWN_CATEGORY  # 쿠팡은 종합몰 → 추측하지 않음
    revised = extractor.revise(first, "아이 기저귀라서 육아야", today=TODAY, categories=CATEGORIES).draft
    assert revised.category == "육아"
    assert "category" not in revised.missing_fields
    assert revised.model_dump(exclude={"category", "missing_fields"}) == first.model_dump(exclude={"category", "missing_fields"})


def test_revise_fills_unknown_category_and_clears_missing(extractor):
    first = extractor.extract(image=sample_bytes("receipt_simple_store.png"), today=TODAY, categories=CATEGORIES).draft
    revised = extractor.revise(first, "아이 실내화야. 육아", today=TODAY, categories=CATEGORIES).draft
    assert revised.category == "육아"
    assert "category" not in revised.missing_fields


# ── 요청 내용: 프롬프트·스키마 ───────────────────────────────────
def test_request_contains_today_categories_and_schema(fake, extractor):
    extractor.extract(text="어제 맥도날드에서 9,000원 썼어", today=TODAY, categories=["외식", "반려동물"])
    request = fake.requests[-1]
    assert request.system == SYSTEM_PROMPT  # 고정 프롬프트 (캐싱·일관성)
    assert "2025-11-30" in request.user_text
    assert "반려동물" in request.user_text
    assert request.json_schema["properties"]["category"]["enum"] == ["외식", "반려동물", UNKNOWN_CATEGORY]


def test_image_request_sends_prepared_jpeg(fake, extractor):
    extractor.extract(image=sample_bytes("receipt_happy_mart.png"), today=TODAY, categories=CATEGORIES)
    request = fake.requests[-1]
    assert len(request.images) == 1
    assert request.images[0].media_type == "image/jpeg"
    assert request.images[0].data[:2] == b"\xff\xd8"  # JPEG 시작 표시


def test_text_and_image_together_is_an_error(extractor):
    with pytest.raises(ValueError):
        extractor.extract(text="x", image=b"y", today=TODAY, categories=CATEGORIES)


def test_text_only_input_uses_text_llm():
    image_llm, text_llm = ScriptedLLM(), ScriptedLLM({"is_expense": False})
    Extractor(image_llm, text_llm=text_llm).extract(text="안녕 5,000원", today=TODAY, categories=CATEGORIES)
    assert (image_llm.calls, text_llm.calls) == (0, 1)


# ── core 규칙: 추측 금지 ─────────────────────────────────────────
def test_category_outside_the_list_becomes_unknown():
    llm = ScriptedLLM({"is_expense": True, "date": "2025-11-30", "amount": 5000, "category": "간식"})
    draft = Extractor(llm).extract(text="9,000원 썼어", today=TODAY, categories=CATEGORIES).draft
    assert draft.category == UNKNOWN_CATEGORY
    assert "category" in draft.missing_fields


def test_missing_values_are_listed_even_if_model_forgets():
    draft = normalize(ExpenseDraft(is_expense=True, payment_method="card", category="외식"), CATEGORIES)
    assert draft.missing_fields == ["date", "amount"]


def test_nothing_payment_like_is_not_an_expense():
    # 금액·결제수단·품목이 모두 없으면 지출로 보지 않음 (작은 모델이 "오늘 저녁 뭐 먹지?"를 지출로 판단한 사례)
    draft = normalize(ExpenseDraft(is_expense=True, merchant="오늘 저녁 뭐 먹지?", category="외식"), CATEGORIES)
    assert draft.is_expense is False


def test_unreadable_amount_with_items_is_still_an_expense():
    draft = normalize(ExpenseDraft(is_expense=True, items=["딸기"], category="장보기"), CATEGORIES)
    assert draft.is_expense is True
    assert "amount" in draft.missing_fields


def test_filled_values_are_removed_from_missing():
    draft = normalize(
        ExpenseDraft(is_expense=True, date="2025-11-30", amount=1000, category="외식", missing_fields=["amount"]),
        CATEGORIES,
    )
    assert draft.missing_fields == []


def test_extra_fields_from_model_are_ignored():
    llm = ScriptedLLM({"is_expense": False, "confidence": 0.3})
    assert Extractor(llm).extract(text="9,000원 썼어", today=TODAY, categories=CATEGORIES).draft.is_expense is False


# ── 오류 처리 (EX-08) ───────────────────────────────────────────
def test_bad_output_is_retried_once():
    llm = ScriptedLLM({"is_expense": "글쎄요"}, {"is_expense": False})
    result = Extractor(llm).extract(text="9,000원 썼어", today=TODAY, categories=CATEGORIES)
    assert result.attempts == 2
    assert llm.calls == 2


def test_bad_output_twice_raises_bad_output():
    llm = ScriptedLLM(["not", "a", "dict"], {"is_expense": "글쎄요"})
    with pytest.raises(LLMBadOutput):
        Extractor(llm).extract(text="9,000원 썼어", today=TODAY, categories=CATEGORIES)


def test_adapter_bad_output_is_retried():
    llm = ScriptedLLM(LLMBadOutput("JSON 아님"), {"is_expense": False})
    assert Extractor(llm).extract(text="9,000원 썼어", today=TODAY, categories=CATEGORIES).attempts == 2


def test_unavailable_is_not_retried_and_passes_through():
    llm = ScriptedLLM(LLMUnavailable("ollama 꺼짐"))
    with pytest.raises(LLMUnavailable):
        Extractor(llm).extract(text="9,000원 썼어", today=TODAY, categories=CATEGORIES)
    assert llm.calls == 1


# ── 이미지 전처리 (FR-08) ───────────────────────────────────────
def make_jpeg(width: int, height: int, orientation: int | None = None) -> bytes:
    image = Image.new("RGB", (width, height), "white")
    out = io.BytesIO()
    if orientation:
        exif = Image.Exif()
        exif[0x0112] = orientation
        image.save(out, format="JPEG", exif=exif)
    else:
        image.save(out, format="JPEG")
    return out.getvalue()


def test_large_image_is_resized():
    prepared = Image.open(io.BytesIO(prepare_receipt_image(make_jpeg(4000, 3000), max_side=1500)))
    assert max(prepared.size) == 1500


def test_exif_rotation_is_applied():
    # orientation 6 = 90도 회전해서 봐야 하는 사진 (가로로 저장된 세로 사진)
    prepared = Image.open(io.BytesIO(prepare_receipt_image(make_jpeg(800, 600, orientation=6))))
    assert prepared.size == (600, 800)


def test_small_image_is_not_enlarged():
    prepared = Image.open(io.BytesIO(prepare_receipt_image(make_jpeg(400, 300))))
    assert prepared.size == (400, 300)


def test_invalid_image_bytes():
    with pytest.raises(InvalidImage):
        prepare_receipt_image(b"this is not an image")


# ── LLM 답 형식 (작은 모델용 단순 형식) ─────────────────────────────
def test_schema_requires_every_field():
    schema = build_schema(CATEGORIES)
    assert set(schema["required"]) == set(schema["properties"])
    assert "anyOf" not in str(schema)  # null 허용 형식은 작은 모델이 칸을 빼먹게 만듦


def test_llm_output_blanks_become_unknown():
    draft = ExpenseDraft.model_validate(from_llm_output({
        "is_expense": True, "date": "", "time": "", "merchant": "", "amount": 0, "card_last4": "",
        "category": "모름", "amount_evidence": "", "merchant_evidence": "",
    }))
    assert (draft.date, draft.time, draft.merchant, draft.amount, draft.card_last4) == (None, None, None, None, None)
    assert draft.evidence == {}


@pytest.mark.parametrize("raw, expected", [("2025-11-30", "2025-11-30"), ("2025-11-30T18:00", "2025-11-30"), ("11/30", None), ("어제", None)])
def test_bad_date_becomes_unknown_instead_of_failing(raw, expected):
    assert from_llm_output({"is_expense": True, "date": raw})["date"] == expected


@pytest.mark.parametrize("raw, expected", [("18:00", "18:00"), ("8:05", "08:05"), ("18:00:00+00:00", "18:00"), ("저녁", None)])
def test_bad_time_becomes_unknown_instead_of_failing(raw, expected):
    assert from_llm_output({"is_expense": True, "time": raw})["time"] == expected


@pytest.mark.parametrize("raw, expected", [("1234", "1234"), ("삼성1234", "1234"), ("37918324", None), ("12", None)])
def test_card_last4_only_when_exactly_four_digits(raw, expected):
    assert from_llm_output({"is_expense": True, "card_last4": raw})["card_last4"] == expected


def test_round_trip_keeps_values():
    first = ExpenseDraft.model_validate(json.loads((SAMPLES_DIR / "expected" / "card_mcdonalds.json").read_text(encoding="utf-8"))["draft"])
    again = ExpenseDraft.model_validate(from_llm_output(to_llm_output(first)))
    for name in ("date", "time", "merchant", "amount", "payment_method", "card_issuer", "card_last4", "category"):
        assert getattr(again, name) == getattr(first, name)


# ── 카드 문자: 규칙으로 먼저 읽고 LLM에는 분류만 (2-1단계 결정 ①) ──────────
def test_card_message_uses_rules_and_asks_llm_only_for_category(fake, extractor):
    result = extractor.extract(text=sample_text("card_mcdonalds.txt"), today=TODAY, categories=CATEGORIES)
    assert result.model == "규칙+fake"
    assert [r.purpose for r in fake.requests] == ["categorize"]
    assert fake.requests[0].json_schema["required"] == ["category"]
    assert result.draft.evidence["amount"] == "10,000원"


def test_card_message_still_works_when_llm_is_down():
    llm = ScriptedLLM(LLMUnavailable("ollama 꺼짐"))
    result = Extractor(llm).extract(text=sample_text("card_mcdonalds.txt"), today=TODAY, categories=CATEGORIES)
    assert result.model == "규칙"
    assert (result.draft.amount, result.draft.category) == (10000, UNKNOWN_CATEGORY)
    assert "category" in result.draft.missing_fields


def test_category_answer_outside_list_becomes_unknown_for_card_message():
    llm = ScriptedLLM({"category": "간식"})
    draft = Extractor(llm).extract(text=sample_text("card_mcdonalds.txt"), today=TODAY, categories=CATEGORIES).draft
    assert draft.category == UNKNOWN_CATEGORY


def test_text_without_any_amount_is_not_expense_without_calling_llm(fake, extractor):
    result = extractor.extract(text="오늘 저녁 뭐 먹지?", today=TODAY, categories=CATEGORIES)
    assert result.draft.is_expense is False
    assert result.model == "규칙"
    assert fake.requests == []


def test_unrecognized_message_with_amount_falls_back_to_full_llm_extraction(fake, extractor):
    extractor.extract(text="어제 엄마 생일 선물 50,000원 현금으로 샀어", today=TODAY, categories=CATEGORIES)
    assert fake.requests[-1].purpose == "extract"


def test_image_request_does_not_include_today(fake, extractor):
    extractor.extract(image=sample_bytes("receipt_happy_mart.png"), today=TODAY, categories=CATEGORIES)
    assert "2025-11-30" not in fake.requests[-1].user_text


def test_default_image_side_is_1000(fake, extractor):
    big = make_jpeg(3000, 4000)
    extractor.extract(image=big, today=TODAY, categories=CATEGORIES)
    sent = Image.open(io.BytesIO(fake.requests[-1].images[0].data))
    assert max(sent.size) == 1000


def test_prompt_tells_model_to_leave_masked_card_numbers_blank():
    assert "*로 가려져" in SYSTEM_PROMPT
