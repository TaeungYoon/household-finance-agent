"""5단계 예외 처리 테스트 (EX-02~06, EX-11, FR-21)."""

import threading
import time
from datetime import date

import pytest
from test_agent import BYEOL, CHAT, NOW, WOONG, Harness, sample

from gachi.core.answers import amount_matches_evidence, parse_amount_answer, parse_date_answer
from gachi.core.llm.base import LLMClient, LLMRequest, LLMResult
from gachi.core.llm.factory import SAMPLES_DIR
from gachi.core.llm.fake import FakeLLM
from gachi.core.types import IncomingMessage

TODAY = NOW.date()


@pytest.fixture
def linked(tmp_path) -> Harness:
    h = Harness(tmp_path)
    h.link()
    return h


def photo(name: str) -> bytes:
    return (SAMPLES_DIR / name).read_bytes()


# ── 답 읽기 (EX-02) ─────────────────────────────────────────────
@pytest.mark.parametrize(
    "text, expected",
    [("12,000", 12000), ("12000원", 12000), (" 3,500 원", 3500), ("₩8,000", 8000), ("1만2천원", 12000),
     ("5천원", 5000), ("만원", None), ("0", None), ("모르겠어", None), ("", None)],
)
def test_parse_amount_answer(text, expected):
    assert parse_amount_answer(text) == expected


@pytest.mark.parametrize(
    "text, expected",
    [("오늘", date(2025, 11, 30)), ("어제", date(2025, 11, 29)), ("그저께", date(2025, 11, 28)),
     ("11/29", date(2025, 11, 29)), ("11월 29일", date(2025, 11, 29)), ("29일", date(2025, 11, 29)),
     ("2025-11-01", date(2025, 11, 1)), ("12/25", date(2024, 12, 25)),  # 올해 12/25는 미래 → 작년
     ("2025-12-25", None), ("31일", date(2025, 10, 31)), ("모레", None), ("13/40", None)],
)
def test_parse_date_answer(text, expected):
    assert parse_date_answer(text, TODAY) == expected


def test_amount_matches_evidence():
    assert amount_matches_evidence(7800, "합계 7,800")
    assert not amount_matches_evidence(6000, "합계 8,500")
    assert amount_matches_evidence(5000, "딸기 1팩")  # 금액 숫자가 없으면 판단하지 않음
    assert amount_matches_evidence(None, "합계 8,500")


# ── 빠진 값만 하나씩 묻기 (EX-02) ─────────────────────────────────
class ScriptedDraftLLM(LLMClient):
    """영수증 추출 결과를 정해 주는 LLM (빠진 값 시나리오용)."""

    name = "scripted"

    def __init__(self, data: dict):
        self.data = data

    def generate_structured(self, request: LLMRequest) -> LLMResult:
        if request.purpose == "revise":  # 분류 직접 입력: "구매한 것: 아이 실내화" → 육아
            return LLMResult({**self.data, "category": "육아" if "실내화" in request.user_text else "모름"}, self.name, 0)
        return LLMResult(self.data, self.name, 0)


BLURRY = {"is_expense": True, "merchant": "동네빵집", "items": ["식빵"], "amount": 0, "date": "",
          "payment_method": "cash", "category": "모름", "amount_evidence": "", "merchant_evidence": "동네빵집"}


def test_missing_amount_then_date_then_category_are_asked_one_by_one(tmp_path):
    h = Harness(tmp_path, llm=ScriptedDraftLLM(BLURRY))
    h.link()
    ask = h.say(image=photo("receipt_happy_mart.png"))
    assert "금액을 못 읽었어요" in ask.text
    assert "금액을 알아듣지 못했어요" in h.say("몰라").text  # 다시 물음
    ask = h.say("4,500원")
    assert "날짜를 못 읽었어요" in ask.text
    ask = h.say("어제")
    assert "품목(분류)을 잘 모르겠어요" in ask.text
    confirm = h.say("아이 실내화")  # 직접 입력 → LLM이 분류
    assert "🏷 육아" in confirm.text and "4,500원" in confirm.text
    assert "📌 오늘이 아닌 11/29 지출이에요" in confirm.text
    assert confirm.choices[0].label == "✅ 11/29로 기록"
    done = h.press(confirm, "✅")
    assert "11/29 지출로 기록" in done.text
    row = h.ledger_rows()[0]
    assert (row[0], row[4], row[5], row[6]) == ("2025-11-29", "육아", "4,500", "동네빵집 / 직접 입력: 4,500원")


def test_category_free_text_that_still_cannot_be_classified_asks_again(tmp_path):
    h = Harness(tmp_path, llm=ScriptedDraftLLM({**BLURRY, "amount": 4500, "date": "2025-11-30"}))
    h.link()
    h.say(image=photo("receipt_happy_mart.png"))
    again = h.say("그냥 이것저것")
    assert "어떤 분류인지 모르겠어요" in again.text
    assert any(c.label == "장보기" for c in again.choices)


def test_category_name_typed_exactly_is_used_without_llm(linked):
    linked.say(sample("card_coupang.txt"))
    confirm = linked.say("생활용품")
    assert "🏷 생활용품" in confirm.text


def test_cancel_while_asking_records_nothing(linked):
    ask = linked.say(sample("card_coupang.txt"))
    assert linked.press(ask, "❌").text == "기록하지 않았어요."
    assert "지출 내역이 아닌" in linked.say("생활용품").text  # 더 이상 답을 기다리지 않음


# ── 날짜가 오늘이 아님 (EX-04) ───────────────────────────────────
def test_yesterday_receipt_asks_to_confirm_date(linked):
    confirm = linked.say(image=photo("receipt_pharmacy_yesterday.png"))
    assert "📌 오늘이 아닌 11/29 지출이에요" in confirm.text
    assert confirm.choices[0].label == "✅ 11/29로 기록"


def test_today_expense_has_plain_record_button(linked):
    confirm = linked.say(sample("card_mcdonalds.txt"))
    assert "📌" not in confirm.text and confirm.choices[0].label == "✅ 기록"


# ── 금액 확인 (EX-11) ───────────────────────────────────────────
def test_amount_not_in_evidence_shows_warning(tmp_path):
    data = {**BLURRY, "amount": 6000, "date": "2025-11-30", "category": "의료", "amount_evidence": "합계 8,500"}
    h = Harness(tmp_path, llm=ScriptedDraftLLM(data))
    h.link()
    assert "⚠️ 금액이 근거 문구의 숫자와 달라요" in h.say(image=photo("receipt_happy_mart.png")).text


# ── 중복 의심 (EX-06) ───────────────────────────────────────────
def test_same_payment_sent_by_both_asks_and_user_decides_same(linked):
    linked.press(linked.say(sample("card_mcdonalds.txt"), user=WOONG), "✅")
    second = linked.press(linked.say(sample("card_mcdonalds.txt"), user=BYEOL), "✅", user=BYEOL)
    assert "⚠️ 이미 기록된 이 내역과 같은 결제인가요?" in second.text
    assert "맥도날드 10,000원 · 웅이 기록(18:05)" in second.text
    assert linked.press(second, "같은 결제예요", user=BYEOL).text.startswith("이미 기록된 내역이라")
    assert len(linked.ledger_rows()) == 1


def test_duplicate_question_different_payment_records(linked):
    linked.press(linked.say(sample("card_mcdonalds.txt")), "✅")
    second = linked.press(linked.say(sample("card_mcdonalds.txt")), "✅")
    done = linked.press(second, "다른 결제예요")
    assert "오늘 총지출: 20,000원" in done.text
    assert len(linked.ledger_rows()) == 2


def test_same_amount_different_merchant_is_still_asked(linked):
    linked.press(linked.say(sample("card_mcdonalds.txt")), "✅")
    linked.spreadsheet.tab("지출내역").grid[1][3] = "버거킹"  # 같은 날·같은 금액, 가맹점만 다름
    second = linked.press(linked.say(sample("card_mcdonalds.txt")), "✅")
    assert "같은 결제인가요" in second.text  # 가맹점이 달라도 판단은 사용자에게


# ── 승인취소 (EX-05) ────────────────────────────────────────────
def record_coupang(h: Harness) -> None:
    ask = h.say(sample("card_coupang.txt"))
    h.press(h.press(ask, "생활용품"), "✅")


def test_cancel_with_original_offers_delete(linked):
    record_coupang(linked)
    question = linked.say(sample("card_coupang_cancel.txt"))
    assert "결제 취소 문자예요" in question.text
    assert "🏷 생활용품" in question.text  # 원래 기록의 분류를 그대로 씀
    assert "원래 결제 기록: 11/30 쿠팡 32,000원 (2번째 줄)" in question.text
    assert [c.label for c in question.choices] == ["🗑 원래 내역 삭제", "➖ -32,000원으로 기록", "❌ 그냥 두기"]
    done = linked.press(question, "🗑")
    assert "원래 내역(11/30 쿠팡 32,000원)을 지웠어요" in done.text
    assert "오늘 총지출: 0원" in done.text
    assert linked.ledger_rows() == []


def test_cancel_recorded_as_negative(linked):
    record_coupang(linked)
    done = linked.press(linked.say(sample("card_coupang_cancel.txt")), "➖")
    assert "오늘 총지출: 0원" in done.text
    assert [r[5] for r in linked.ledger_rows()] == ["32,000", "-32,000"]


def test_cancel_without_original(linked):
    ask = linked.say(sample("card_coupang_cancel.txt"))
    assert "품목(분류)을 잘 모르겠어요" in ask.text  # 원래 기록이 없으면 분류를 물어봄
    question = linked.press(ask, "생활용품")
    assert "원래 결제 기록은 찾지 못했어요" in question.text
    assert [c.label for c in question.choices] == ["➖ -32,000원으로 기록", "❌ 그냥 두기"]
    assert linked.press(question, "❌").text == "기록하지 않았어요."


def test_cancel_is_not_treated_as_duplicate(linked):
    record_coupang(linked)
    done = linked.press(linked.say(sample("card_coupang_cancel.txt")), "➖")
    assert "같은 결제인가요" not in done.text


# ── 입력 순서 (FR-21) ───────────────────────────────────────────
def test_second_input_while_receipt_is_processing_is_queued(tmp_path):
    h = Harness(tmp_path, llm=FakeLLM(SAMPLES_DIR, delay_seconds=0.3))
    h.link()
    results: list = []
    first = threading.Thread(
        target=lambda: results.append(h.agent.handle(IncomingMessage(CHAT, WOONG, image=photo("receipt_happy_mart.png"))))
    )
    first.start()
    time.sleep(0.1)  # 영수증 처리 중
    second_msg = IncomingMessage(CHAT, BYEOL, text=sample("card_mcdonalds.txt"))
    assert h.agent.progress_text(second_msg) == "⏳ 앞의 내역을 읽고 있어요. 순서대로 처리할게요."
    second = h.agent.handle(second_msg)  # 앞의 작업이 끝날 때까지 기다렸다가 처리
    first.join()
    assert "행복마트" in results[0][0].text
    assert "맥도날드" in second[0].text
    assert h.agent.progress_text(second_msg) is None  # 모두 끝나면 다시 대기 없음
