"""텔레그램 창구 어댑터 (구현 계획 6단계).

텔레그램 메시지·사진·버튼 ↔ core 공통 형식(IncomingMessage, Reply) 변환만 담당합니다.
판단은 모두 core.agent가 합니다 (NFR-03).

    python -m gachi.main          (.env의 CHANNEL=telegram)

- polling 방식이라 PC에서 공개 주소 없이 실행됩니다.
- 여러 업데이트를 동시에 받아, 영수증을 읽는 동안 들어온 입력에도 바로 "순서대로 처리할게요"를 보냅니다.
  실제 LLM 작업은 core가 한 번에 하나씩 처리합니다 (FR-21).
- 오래 걸리는 입력은 "읽는 중" 메시지를 먼저 보내고, 30초마다 갱신하다가 결과로 바꿉니다 (FR-16).
"""

import asyncio
import logging
import time
from typing import Any

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.constants import ChatAction
from telegram.error import TelegramError
from telegram.ext import Application, ApplicationBuilder, CallbackQueryHandler, CommandHandler, ContextTypes, MessageHandler, filters

from gachi.core.agent import Agent
from gachi.core.types import Choice, IncomingMessage, Reply

log = logging.getLogger("gachi.telegram")

PROGRESS_UPDATE_SECONDS = 30
TYPING_SECONDS = 4
LONG_LABEL = 12  # 이보다 긴 버튼은 한 줄에 하나


# ── 변환 (테스트하기 쉬운 순수 함수) ─────────────────────────────────
def keyboard(choices: tuple[Choice, ...]) -> InlineKeyboardMarkup | None:
    """선택지 → 인라인 버튼. 짧은 버튼(분류 등)은 한 줄에 3개, 긴 버튼은 한 줄에 하나."""
    if not choices:
        return None
    rows: list[list[InlineKeyboardButton]] = []
    short: list[InlineKeyboardButton] = []
    for choice in choices:
        button = InlineKeyboardButton(choice.label, callback_data=choice.action)
        if len(choice.label) > LONG_LABEL or choice.label.startswith(("✅", "❌", "✏️")):
            if short:
                rows.append(short)
                short = []
            rows.append([button])
        else:
            short.append(button)
            if len(short) == 3:
                rows.append(short)
                short = []
    if short:
        rows.append(short)
    return InlineKeyboardMarkup(rows)


def keys(update: Update) -> tuple[str, str]:
    return f"telegram:{update.effective_chat.id}", f"telegram:{update.effective_user.id}"


def pressed_label(markup: Any, action: str) -> str | None:
    """누른 버튼의 글자 (카드에 '누가 무엇을 눌렀는지' 남기기용)."""
    for row in getattr(markup, "inline_keyboard", ()) or ():
        for button in row:
            if button.callback_data == action:
                return button.text
    return None


# ── 어댑터 ───────────────────────────────────────────────────────
class TelegramChannel:
    def __init__(self, agent: Agent, *, progress_seconds: float = PROGRESS_UPDATE_SECONDS, typing_seconds: float = TYPING_SECONDS):
        self.agent = agent
        self.progress_seconds = progress_seconds
        self.typing_seconds = typing_seconds

    # 텔레그램 핸들러 ------------------------------------------------
    async def on_start(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        await self.deliver(update, context, command="start")

    async def on_sheet(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        await self.deliver(update, context, command="sheet")

    async def on_text(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        await self.deliver(update, context, text=update.effective_message.text)

    async def on_photo(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        message = update.effective_message
        if not self._allowed(update):
            return
        source = message.photo[-1] if message.photo else message.document  # 사진은 가장 큰 해상도
        file = await source.get_file()
        data = bytes(await file.download_as_bytearray())  # 메모리로만 받음 (디스크 저장 안 함, §5.5 ⑦)
        await self.deliver(update, context, image=data)

    async def on_button(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        query = update.callback_query
        await query.answer()  # 버튼의 로딩 표시 끄기
        if not self._allowed(update):
            return
        label = pressed_label(query.message.reply_markup, query.data) if query.message else None
        replies = await self._handle(update, action=query.data)
        if query.message is not None and replies:
            # 누른 카드에서 버튼을 없애 같은 버튼을 다시 누를 수 없게 함 (EX-10)
            who = self.agent.settings.payer_name(keys(update)[1])
            note = f"\n\n👉 {who}: {label}" if label else ""
            try:
                await query.edit_message_text(query.message.text + note, reply_markup=None)
            except TelegramError as error:
                log.info("버튼 카드 수정 실패: %s", type(error).__name__)
        for reply in replies:
            await context.bot.send_message(update.effective_chat.id, reply.text, reply_markup=keyboard(reply.choices))

    # 공통 처리 -------------------------------------------------------
    def _allowed(self, update: Update) -> bool:
        user_key = keys(update)[1]
        if self.agent.settings.payer_name(user_key) is None:
            log.info("허용되지 않은 사용자의 메시지를 무시함: %s (등록하려면 .env ALLOWED_USERS에 추가)", user_key)
            return False
        return True

    async def _handle(self, update: Update, **fields: Any) -> list[Reply]:
        chat_key, user_key = keys(update)
        message = IncomingMessage(chat_key, user_key, **fields)
        return await asyncio.to_thread(self.agent.handle, message)

    async def deliver(self, update: Update, context: ContextTypes.DEFAULT_TYPE, **fields: Any) -> None:
        if not self._allowed(update):
            return
        chat_id = update.effective_chat.id
        chat_key, user_key = keys(update)
        progress = self.agent.progress_text(IncomingMessage(chat_key, user_key, **fields))

        placeholder = None
        if progress:
            placeholder = await context.bot.send_message(chat_id, progress)
        ticker = asyncio.create_task(self._keep_alive(context, chat_id, placeholder, progress))
        try:
            replies = await self._handle(update, **fields)
        finally:
            ticker.cancel()

        for index, reply in enumerate(replies):
            markup = keyboard(reply.choices)
            if index == 0 and placeholder is not None:
                try:
                    await placeholder.edit_text(reply.text, reply_markup=markup)  # "읽는 중"을 결과로 바꿈
                    continue
                except TelegramError:
                    pass
            await context.bot.send_message(chat_id, reply.text, reply_markup=markup)

    async def _keep_alive(self, context: Any, chat_id: int, placeholder: Any, progress: str | None) -> None:
        """처리하는 동안 '입력 중…' 표시를 유지하고, 오래 걸리면 안내 문구를 갱신합니다 (FR-16)."""
        started = time.monotonic()
        last_update = started
        try:
            while True:
                try:
                    await context.bot.send_chat_action(chat_id, ChatAction.TYPING)
                except TelegramError:
                    pass
                await asyncio.sleep(self.typing_seconds)
                now = time.monotonic()
                if placeholder is not None and progress and now - last_update >= self.progress_seconds:
                    last_update = now
                    try:
                        await placeholder.edit_text(f"{progress}\n⏱ 아직 읽고 있어요 ({int(now - started)}초)")
                    except TelegramError:
                        pass
        except asyncio.CancelledError:
            return


async def _on_error(update: object, context: ContextTypes.DEFAULT_TYPE) -> None:
    log.error("텔레그램 처리 중 오류: %s", type(context.error).__name__, exc_info=context.error)


def build_application(token: str, agent: Agent) -> Application:
    channel = TelegramChannel(agent)
    app = ApplicationBuilder().token(token).concurrent_updates(8).build()
    app.add_handler(CommandHandler("start", channel.on_start))
    app.add_handler(CommandHandler("sheet", channel.on_sheet))
    app.add_handler(MessageHandler(filters.PHOTO | filters.Document.IMAGE, channel.on_photo))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, channel.on_text))
    app.add_handler(CallbackQueryHandler(channel.on_button))
    app.add_error_handler(_on_error)
    return app


def run(settings: Any, agent: Agent) -> None:
    app = build_application(settings.telegram_bot_token, agent)
    log.info("텔레그램 봇을 시작해요 (멈추려면 Ctrl+C)")
    app.run_polling(allowed_updates=Update.ALL_TYPES)
