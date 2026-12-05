"""대화 흐름 테스트: 가짜 LLM + 가짜 시트 + 고정 시각."""

from datetime import datetime
from pathlib import Path

import pytest
from fake_sheets import FakeSpreadsheet, FakeWorksheet

from gachi.config import load_settings
from gachi.core.agent import Agent
from gachi.core.extractor import Extractor
from gachi.core.llm.base import LLMClient, LLMRequest, LLMResult, LLMUnavailable
from gachi.core.llm.factory import SAMPLES_DIR
from gachi.core.llm.fake import FakeLLM
from gachi.core.sheets import LEDGER_TAB, SheetAccessDenied
from gachi.core.store import ChatStore
from gachi.core.types import IncomingMessage, Reply

SHEET_URL = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit"
SHEET_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"
CHAT = "telegram:-100"
WOONG, BYEOL, STRANGER = "telegram:111", "telegram:222", "telegram:999"
NOW = datetime(2025, 11, 30, 18, 5)


def sample(name: str) -> str:
    return (SAMPLES_DIR / name).read_text(encoding="utf-8")


class Harness:
    def __init__(self, tmp_path: Path, llm: LLMClient | None = None):
        self.settings = load_settings(
            env_file=None,
            environ={"CHANNEL": "cli", "ALLOWED_USERS": f"{WOONG}=웅이,{BYEOL}=별이", "LLM_PROVIDER": "fake"},
        )
        self.spreadsheet = FakeSpreadsheet(FakeWorksheet("일일 가계부", [["기존", "가계부"]]))
        self.opened: list[str] = []
        self.deny = False
        self.store_path = tmp_path / "chats.json"
        self.llm = llm or FakeLLM(SAMPLES_DIR)
        self.agent = self.make_agent()

    def make_agent(self) -> Agent:
        return Agent(
            settings=self.settings,
            extractor=Extractor(self.llm),
            store=ChatStore(self.store_path),
            open_sheet=self.open_sheet,
            service_email="bot@example.iam.gserviceaccount.com",
            clock=lambda: NOW,
        )

    def open_sheet(self, sheet_id: str):
        self.opened.append(sheet_id)
        if self.deny:
            raise SheetAccessDenied("시트를 열 수 없어요. bot@example 을(를) 공유해 주세요")
        return self.spreadsheet

    def say(self, text: str | None = None, user: str = WOONG, **kw) -> Reply:
        replies = self.agent.handle(IncomingMessage(CHAT, user, text=text, **kw))
        assert len(replies) == 1, replies
        return replies[0]

    def press(self, reply: Reply, label_start: str, user: str = WOONG) -> Reply:
        choice = next(c for c in reply.choices if c.label.startswith(label_start))
        return self.say(action=choice.action, user=user)

    def link(self) -> None:
        self.press(self.say(command="start"), "✨")
        assert "준비 완료" in self.say(SHEET_URL).text

    def ledger_rows(self) -> list[list[str]]:
        return self.spreadsheet.tab(LEDGER_TAB).get_all_values()[1:]


@pytest.fixture
def h(tmp_path) -> Harness:
    return Harness(tmp_path)


@pytest.fixture
def linked(h) -> Harness:
    h.link()
    return h


# ── 허용 사용자 (FR-17) ─────────────────────────────────────────
def test_stranger_is_ignored(h):
    assert h.agent.handle(IncomingMessage(CHAT, STRANGER, text="안녕")) == []


# ── 온보딩 (FR-01~04) ───────────────────────────────────────────
def test_first_message_without_sheet_starts_onboarding(h):
    reply = h.say("안녕")
    assert "가계부가 있나요" in reply.text
    assert [c.action for c in reply.choices] == ["onboard:have", "onboard:new"]


def test_new_ledger_onboarding_creates_template_and_keeps_existing_tabs(h):
    guide = h.press(h.say(command="start"), "✨")
    assert "지출내역 탭" in guide.text and "bot@example.iam.gserviceaccount.com" in guide.text
    done = h.say(SHEET_URL)
    assert "준비 완료" in done.text
    assert h.spreadsheet.titles() == ["일일 가계부", "분류표", LEDGER_TAB]
    assert h.opened == [SHEET_ID]
    link = ChatStore(h.store_path).get(CHAT)  # 파일에 저장됨
    assert (link.sheet_id, link.ledger_tab, link.linked_by) == (SHEET_ID, LEDGER_TAB, "웅이")


def test_existing_ledger_guide_has_no_template_preview(h):
    guide = h.press(h.say(command="start"), "📄")
    assert "지출내역 탭" not in guide.text
    assert "공유" in guide.text


def test_invalid_url_keeps_waiting(h):
    h.press(h.say(command="start"), "✨")
    assert "주소가 아닌 것 같아요" in h.say("가계부 여기 있어").text
    assert "준비 완료" in h.say(SHEET_URL).text


def test_unshared_sheet_explains_and_keeps_waiting(h):
    h.press(h.say(command="start"), "✨")
    h.deny = True
    assert "공유" in h.say(SHEET_URL).text
    h.deny = False
    assert "준비 완료" in h.say(SHEET_URL).text


def test_sheet_command_shows_link_and_can_relink(linked):
    info = linked.say(command="sheet")
    assert SHEET_ID in info.text
    assert "공유" in linked.press(info, "🔄").text


def test_link_survives_restart(linked):
    linked.agent = linked.make_agent()  # 프로그램 재시작
    reply = linked.say(sample("card_mcdonalds.txt"))
    assert "이렇게 기록할까요" in reply.text


# ── 기본 흐름: 문자 → 확인 카드 → 기록 → 오늘 총지출 (시나리오 ②) ─────────
def test_card_message_confirm_records_and_reports_total(linked):
    card = linked.say(sample("card_mcdonalds.txt"))
    assert "이렇게 기록할까요" in card.text
    assert "맥도날드" in card.text and "외식" in card.text and "10,000원" in card.text
    assert '근거: "10,000원"' in card.text
    assert [c.label for c in card.choices] == ["✅ 기록", "✏️ 수정", "❌ 취소"]

    done = linked.press(card, "✅")
    assert done.text == "기록했어요 ✅\n오늘 총지출: 10,000원 (웅이 10,000 / 별이 0)"
    assert linked.ledger_rows() == [
        ["2025-11-30", "웅이", "카드(삼성1234)", "맥도날드", "외식", "10,000",
         "10,000원 / 11/30 18:00 / 맥도날드", "2025-11-30 18:05", "웅이"]
    ]


def test_receipt_photo_by_byeol_and_total_by_payer(linked):
    linked.press(linked.say(sample("card_mcdonalds.txt")), "✅")
    card = linked.say(image=(SAMPLES_DIR / "receipt_happy_mart.png").read_bytes(), user=BYEOL)
    assert "👤 별이" in card.text and "💵 현금" in card.text
    done = linked.press(card, "✅", user=BYEOL)
    assert "오늘 총지출: 17,800원 (웅이 10,000 / 별이 7,800)" in done.text


def test_either_spouse_can_confirm_and_entered_by_is_who_pressed(linked):
    card = linked.say(sample("card_mcdonalds.txt"), user=WOONG)
    linked.press(card, "✅", user=BYEOL)
    row = linked.ledger_rows()[0]
    assert (row[1], row[8]) == ("웅이", "별이")  # 결제자 웅이, 입력자 별이


def test_cancel_button_records_nothing(linked):
    card = linked.say(sample("card_mcdonalds.txt"))
    assert linked.press(card, "❌").text == "기록하지 않았어요."
    assert linked.ledger_rows() == []


def test_pressing_twice_records_once(linked):
    card = linked.say(sample("card_mcdonalds.txt"))
    linked.press(card, "✅")
    assert "만료된 요청" in linked.press(card, "✅").text
    assert len(linked.ledger_rows()) == 1


def test_not_expense(linked):
    assert "지출 내역이 아닌 것 같아요" in linked.say("오늘 저녁 뭐 먹지?").text


def test_two_cards_are_independent(linked):
    first = linked.say(sample("card_mcdonalds.txt"))
    second = linked.say(sample("kakao_shinhan_kidsmall.txt"))
    linked.press(second, "✅")
    linked.press(first, "❌")
    assert [r[3] for r in linked.ledger_rows()] == ["아이옷몰"]


def test_cancel_transaction_is_recorded_as_negative(linked):
    card = linked.say(sample("card_coupang_cancel.txt"))
    assert "-32,000원 (결제 취소)" in card.text


# ── 모르는 값: 기록 버튼 없이 먼저 물어봄 (FR-12, FR-13, EX-03) ─────────────
def test_unknown_category_asks_with_buttons_before_record(linked):
    card = linked.say(sample("card_coupang.txt"))  # 쿠팡 → 분류 모름
    assert "품목(분류)을 잘 모르겠어요" in card.text
    labels = [c.label for c in card.choices]
    assert "✅ 기록" not in labels and labels[-1] == "❌ 취소"
    confirm = linked.press(card, "육아")
    assert [c.label for c in confirm.choices] == ["✅ 기록", "✏️ 수정", "❌ 취소"]
    linked.press(confirm, "✅")
    assert linked.ledger_rows()[0][4] == "육아"


def test_edit_button_takes_free_text_correction(linked):
    confirm = linked.say(sample("card_mcdonalds.txt"))
    assert "고칠 내용" in linked.press(confirm, "✏️").text
    revised = linked.say("분류는 육아야")
    assert "🏷 육아" in revised.text
    linked.press(revised, "✅")
    assert linked.ledger_rows()[0][4] == "육아"


def test_new_card_message_while_waiting_for_correction_is_a_new_expense(linked):
    linked.press(linked.say(sample("card_mcdonalds.txt")), "✏️")
    linked.say(sample("card_coupang.txt"))  # 분류를 묻는 중
    reply = linked.say(sample("card_mcdonalds.txt"))
    assert "맥도날드" in reply.text and "이렇게 기록할까요" in reply.text


# ── LLM 오류 (EX-08) ────────────────────────────────────────────
class DownLLM(LLMClient):
    name = "down"

    def generate_structured(self, request: LLMRequest) -> LLMResult:
        raise LLMUnavailable("꺼짐")


def test_llm_down_receipt_gets_friendly_message(tmp_path):
    h = Harness(tmp_path, llm=DownLLM())
    h.link()
    reply = h.say(image=(SAMPLES_DIR / "receipt_happy_mart.png").read_bytes())
    assert reply.text == "지금 처리하지 못했어요. 잠시 후 다시 보내주세요."


def test_llm_down_card_message_still_works_with_unknown_category(tmp_path):
    h = Harness(tmp_path, llm=DownLLM())
    h.link()
    reply = h.say(sample("card_mcdonalds.txt"))
    assert "10,000원" in reply.text and "❓" in reply.text


def test_invalid_image(linked):
    assert "사진을 읽을 수 없어요" in linked.say(image=b"not an image").text


def test_progress_text_only_for_photos_after_linking(h):
    photo = IncomingMessage(CHAT, WOONG, image=b"x")
    assert h.agent.progress_text(photo) is None  # 아직 시트 연결 전
    h.link()
    assert "영수증 읽는 중" in h.agent.progress_text(photo)
    assert h.agent.progress_text(IncomingMessage(CHAT, WOONG, text="hi")) is None
