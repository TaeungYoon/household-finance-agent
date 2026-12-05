"""텔레그램 어댑터 테스트: 실제 텔레그램 없이 가짜 Update/Bot으로 확인합니다."""

import asyncio
from types import SimpleNamespace

from test_agent import WOONG, Harness, sample

from gachi.channels.telegram import TelegramChannel, keyboard, pressed_label
from gachi.core.llm.factory import SAMPLES_DIR
from gachi.core.llm.fake import FakeLLM
from gachi.core.types import Choice

CHAT_ID, WOONG_ID, STRANGER_ID = -100, 111, 999  # Harness의 CHAT="telegram:-100", WOONG="telegram:111"


class FakeSent:
    def __init__(self, bot, text, reply_markup):
        self.bot, self.text, self.reply_markup = bot, text, reply_markup
        self.edits: list[str] = []

    async def edit_text(self, text, reply_markup=None):
        self.edits.append(text)
        self.text, self.reply_markup = text, reply_markup


class FakeBot:
    def __init__(self):
        self.sent: list[FakeSent] = []
        self.actions = 0

    async def send_message(self, chat_id, text, reply_markup=None):
        assert chat_id == CHAT_ID
        message = FakeSent(self, text, reply_markup)
        self.sent.append(message)
        return message

    async def send_chat_action(self, chat_id, action):
        self.actions += 1


def update(user_id=WOONG_ID, text=None, photo=None, callback=None):
    message = SimpleNamespace(text=text, photo=photo or [], document=None)
    return SimpleNamespace(
        effective_chat=SimpleNamespace(id=CHAT_ID),
        effective_user=SimpleNamespace(id=user_id),
        effective_message=message,
        callback_query=callback,
    )


class Env:
    def __init__(self, tmp_path, llm=None):
        self.h = Harness(tmp_path, llm=llm)
        self.bot = FakeBot()
        self.context = SimpleNamespace(bot=self.bot)
        self.channel = TelegramChannel(self.h.agent, progress_seconds=0.05, typing_seconds=0.01)

    def text(self, text, user_id=WOONG_ID):
        asyncio.run(self.channel.on_text(update(user_id, text=text), self.context))

    def command(self, name):
        handler = {"start": self.channel.on_start, "sheet": self.channel.on_sheet}[name]
        asyncio.run(handler(update(text=f"/{name}"), self.context))

    def press(self, label_start):
        card = next(m for m in reversed(self.bot.sent) if m.reply_markup)
        button = next(b for row in card.reply_markup.inline_keyboard for b in row if b.text.startswith(label_start))
        edited = {}

        async def answer():
            pass

        async def edit_message_text(text, reply_markup=None):
            edited["text"] = text
            card.text, card.reply_markup = text, reply_markup

        query = SimpleNamespace(data=button.callback_data, message=card, answer=answer, edit_message_text=edit_message_text)
        asyncio.run(self.channel.on_button(update(callback=query), self.context))
        return edited.get("text")

    def photo(self, name):
        data = (SAMPLES_DIR / name).read_bytes()

        async def download_as_bytearray():
            return bytearray(data)

        async def get_file():
            return SimpleNamespace(download_as_bytearray=download_as_bytearray)

        asyncio.run(self.channel.on_photo(update(photo=[SimpleNamespace(get_file=get_file)]), self.context))

    def link(self):
        self.command("start")
        self.press("✨")
        self.text("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit")


# ── 순수 함수 ───────────────────────────────────────────────────
def test_keyboard_layout_short_buttons_in_rows_of_three():
    choices = tuple(Choice(n, f"cat:x:{i}") for i, n in enumerate(["장보기", "외식", "육아", "생활용품", "교통"])) + (
        Choice("❌ 취소", "cancel:x"),
    )
    rows = keyboard(choices).inline_keyboard
    assert [[b.text for b in row] for row in rows] == [["장보기", "외식", "육아"], ["생활용품", "교통"], ["❌ 취소"]]
    assert rows[0][0].callback_data == "cat:x:0"


def test_keyboard_main_actions_each_on_own_row_and_empty_is_none():
    rows = keyboard((Choice("✅ 기록", "confirm:a"), Choice("✏️ 수정", "edit:a"), Choice("❌ 취소", "cancel:a"))).inline_keyboard
    assert [len(r) for r in rows] == [1, 1, 1]
    assert keyboard(()) is None


def test_callback_data_fits_telegram_limit():
    for action in ("confirm:abcdef", "cat:abcdef:12", "dupdiff:abcdef", "onboard:relink"):
        assert len(action.encode()) <= 64


def test_pressed_label():
    markup = keyboard((Choice("✅ 기록", "confirm:a"), Choice("❌ 취소", "cancel:a")))
    assert pressed_label(markup, "cancel:a") == "❌ 취소"
    assert pressed_label(markup, "zzz") is None
    assert pressed_label(None, "x") is None


# ── 흐름 ────────────────────────────────────────────────────────
def test_stranger_gets_no_reply(tmp_path):
    env = Env(tmp_path)
    env.text("안녕", user_id=STRANGER_ID)
    assert env.bot.sent == []


def test_onboarding_and_card_message_flow(tmp_path):
    env = Env(tmp_path)
    env.link()
    assert "준비 완료" in env.bot.sent[-1].text
    env.text(sample("card_mcdonalds.txt"))
    card = env.bot.sent[-1]
    assert "이렇게 기록할까요" in card.text
    assert [b.text for row in card.reply_markup.inline_keyboard for b in row] == ["✅ 기록", "✏️ 수정", "❌ 취소"]

    edited = env.press("✅")
    assert edited.endswith("👉 웅이: ✅ 기록")  # 누른 카드에 표시
    assert card.reply_markup is None  # 같은 버튼을 다시 누를 수 없음
    assert env.bot.sent[-1].text.startswith("기록했어요 ✅")
    assert len(env.h.ledger_rows()) == 1


def test_photo_shows_progress_then_replaces_it_with_card(tmp_path):
    env = Env(tmp_path, llm=FakeLLM(SAMPLES_DIR, delay_seconds=0.15))
    env.link()
    before = len(env.bot.sent)
    env.photo("receipt_happy_mart.png")
    new = env.bot.sent[before:]
    assert len(new) == 1  # "읽는 중" 메시지 하나가 결과로 바뀜
    assert new[0].edits[0].startswith("🧾 영수증 읽는 중이에요")  # 30초(테스트에선 0.05초)마다 갱신
    assert "⏱ 아직 읽고 있어요" in new[0].edits[0]
    assert "이렇게 기록할까요" in new[0].text and "행복마트" in new[0].text
    assert env.bot.actions > 0  # '입력 중…' 표시


def test_sheet_command(tmp_path):
    env = Env(tmp_path)
    env.link()
    env.command("sheet")
    assert "지금 연결된 가계부" in env.bot.sent[-1].text


def test_progress_text_is_none_for_stranger(tmp_path):
    h = Harness(tmp_path)
    h.link()
    from gachi.core.types import IncomingMessage

    assert h.agent.progress_text(IncomingMessage("telegram:-100", "telegram:999", image=b"x")) is None
    assert h.agent.progress_text(IncomingMessage("telegram:-100", WOONG, image=b"x")) is not None
