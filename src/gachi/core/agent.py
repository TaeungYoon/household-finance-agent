"""대화 흐름: 창구와 무관한 에이전트 본체 (요구사항 FR-01~17, 구현 계획 4단계).

Agent.handle(IncomingMessage) → list[Reply] 하나만 외부에 공개합니다.
텔레그램·CLI 같은 어댑터는 메시지를 넘기고 답을 그리기만 합니다 (NFR-03).

흐름
  허용 사용자 확인 → (시트 미연결이면) 온보딩 → 추출 → 확인 카드 → [기록 / 수정 / 취소]
  → 시트에 기록 → 오늘 총지출

4단계 범위: 기본 흐름과 수정 요청. 빠진 값 전용 질문, 날짜·취소·중복 확인,
입력 순서 처리 같은 예외 처리는 5단계에서 더합니다.
"""

from collections.abc import Callable
from datetime import datetime
from typing import Any

from gachi.config import Settings
from gachi.core import formatter as fmt
from gachi.core.card_parser import parse_card_message
from gachi.core.categories import UNKNOWN_CATEGORY
from gachi.core.extractor import Extractor
from gachi.core.images import InvalidImage
from gachi.core.llm.base import LLMError
from gachi.core.models import DraftNotReady, LedgerRow
from gachi.core.pending import ChatState, PendingDraft, PendingStore
from gachi.core.sheets import LedgerSheet, SheetError, ensure_template, parse_sheet_id
from gachi.core.store import ChatLink, ChatStore
from gachi.core.types import Choice, IncomingMessage, Reply

ONBOARD_CHOICES = (
    Choice("📄 있어요, 연결할게요", "onboard:have"),
    Choice("✨ 없어요, 새로 만들래요", "onboard:new"),
)


class Agent:
    def __init__(
        self,
        *,
        settings: Settings,
        extractor: Extractor,
        store: ChatStore,
        open_sheet: Callable[[str], Any],
        service_email: str,
        clock: Callable[[], datetime] | None = None,
    ):
        self.settings = settings
        self.extractor = extractor
        self.store = store
        self.open_sheet = open_sheet  # 시트 ID → gspread Spreadsheet (테스트에서는 가짜)
        self.service_email = service_email
        self.clock = clock or (lambda: datetime.now(settings.timezone).replace(tzinfo=None))
        self.payers = list(dict.fromkeys(settings.allowed_users.values()))
        self.pending = PendingStore()
        self._sheets: dict[str, LedgerSheet] = {}

    # ── 입구 ────────────────────────────────────────────────────
    def handle(self, msg: IncomingMessage) -> list[Reply]:
        payer = self.settings.payer_name(msg.user_key)
        if payer is None:
            return []  # 허용되지 않은 사용자는 무시 (FR-17)

        state = self.pending.state(msg.chat_key)
        if msg.command == "start":
            return [self._welcome(state)]
        if msg.command == "sheet":
            return [self._sheet_info(msg.chat_key, state)]
        if msg.action:
            return self._on_action(msg, payer, state)

        link = self.store.get(msg.chat_key)
        if state.awaiting_sheet_url:
            return [self._link_sheet(msg, payer, state)]
        if link is None:
            return [self._welcome(state)]  # 시트가 없으면 첫 메시지에 온보딩 (FR-01)

        if state.awaiting_correction and msg.text and parse_card_message(msg.text, self.clock().date()) is None:
            return [self._correct(msg, state)]
        state.awaiting_correction = None  # 수정 대기 중에 새 결제 문자·사진이 오면 새 지출로 처리
        return [self._extract(msg, payer, link)]

    def progress_text(self, msg: IncomingMessage) -> str | None:
        """오래 걸리는 입력이면 먼저 보여 줄 '읽는 중' 문구 (FR-16). 어댑터가 사용합니다."""
        if msg.image is not None and self.store.get(msg.chat_key) and not self.pending.state(msg.chat_key).awaiting_sheet_url:
            return "🧾 영수증 읽는 중이에요… (1~3분쯤 걸려요)"
        return None

    # ── 온보딩 (FR-01~06) ────────────────────────────────────────
    def _welcome(self, state: ChatState) -> Reply:
        state.awaiting_sheet_url = False
        return Reply(fmt.WELCOME, ONBOARD_CHOICES)

    def _sheet_info(self, chat_key: str, state: ChatState) -> Reply:
        link = self.store.get(chat_key)
        if link is None:
            return self._welcome(state)
        return Reply(
            f"지금 연결된 가계부예요: {link.sheet_url}\n(기록 탭: {link.ledger_tab})",
            (Choice("🔄 다른 시트로 바꾸기", "onboard:relink"),),
        )

    def _start_linking(self, state: ChatState, new_sheet: bool) -> Reply:
        state.awaiting_sheet_url = True
        preview = fmt.template_preview() + "\n\n" if new_sheet else ""
        return Reply(preview + fmt.share_steps(self.service_email, new_sheet))

    def _link_sheet(self, msg: IncomingMessage, payer: str, state: ChatState) -> Reply:
        if not msg.text:
            return Reply("시트 주소를 글로 붙여 넣어 주세요. (https://docs.google.com/spreadsheets/d/…)")
        try:
            sheet_id = parse_sheet_id(msg.text)
            spreadsheet = self.open_sheet(sheet_id)
            result = ensure_template(spreadsheet)
        except SheetError as error:
            return Reply(str(error))  # EX-07: 안내하고 다시 기다림
        link = ChatLink(sheet_id, result.ledger_tab, payer, self.clock().strftime("%Y-%m-%d %H:%M"))
        self.store.set(msg.chat_key, link)
        self._sheets[msg.chat_key] = LedgerSheet(spreadsheet, result.ledger_tab)
        state.awaiting_sheet_url = False
        return Reply(fmt.linked_text(result.ledger_tab, result.created_tabs))

    def _sheet(self, chat_key: str, link: ChatLink) -> LedgerSheet:
        if chat_key not in self._sheets:
            self._sheets[chat_key] = LedgerSheet(self.open_sheet(link.sheet_id), link.ledger_tab)
        return self._sheets[chat_key]

    # ── 추출 → 확인 카드 ─────────────────────────────────────────
    def _extract(self, msg: IncomingMessage, payer: str, link: ChatLink) -> Reply:
        if msg.text is None and msg.image is None:
            return Reply(fmt.NOT_EXPENSE)
        today = self.clock().date()
        try:
            categories = self._sheet(msg.chat_key, link).categories()
        except SheetError as error:
            return Reply(str(error))
        try:
            if msg.image is not None:
                result = self.extractor.extract(image=msg.image, today=today, categories=categories)
            else:
                result = self.extractor.extract(text=msg.text, today=today, categories=categories)
        except InvalidImage:
            return Reply(fmt.INVALID_IMAGE)
        except LLMError:
            return Reply(fmt.LLM_FAILED)  # EX-08

        if not result.draft.is_expense:
            return Reply(fmt.NOT_EXPENSE)  # EX-01
        return self._card(self.pending.add(msg.chat_key, payer, result.draft))

    def _card(self, pending: PendingDraft) -> Reply:
        draft = pending.draft
        text = fmt.confirm_card(draft, pending.payer, self.clock().date())
        ready = draft.date is not None and draft.amount is not None and draft.category != UNKNOWN_CATEGORY
        edit = Choice("✏️ 수정", f"edit:{pending.draft_id}")
        cancel = Choice("❌ 취소", f"cancel:{pending.draft_id}")
        if ready:
            return Reply(text, (Choice("✅ 기록", f"confirm:{pending.draft_id}"), edit, cancel))
        missing = [f for f in ("date", "amount", "category") if f in draft.missing_fields] or ["category"]
        return Reply(text + fmt.missing_notice(missing), (edit, cancel))

    # ── 버튼 ─────────────────────────────────────────────────────
    def _on_action(self, msg: IncomingMessage, payer: str, state: ChatState) -> list[Reply]:
        kind, _, draft_id = (msg.action or "").partition(":")
        if kind == "onboard":
            if draft_id == "relink":
                return [self._start_linking(state, new_sheet=False)]
            return [self._start_linking(state, new_sheet=draft_id == "new")]

        pending = self.pending.get(msg.chat_key, draft_id)
        if pending is None:
            return [Reply(fmt.EXPIRED)]  # EX-10
        if kind == "confirm":
            return [self._confirm(msg, payer, pending)]
        if kind == "edit":
            state.awaiting_correction = pending.draft_id
            return [Reply(fmt.ASK_CORRECTION, (Choice("❌ 취소", f"cancel:{pending.draft_id}"),))]
        if kind == "cancel":
            self.pending.pop(msg.chat_key, pending.draft_id)
            return [Reply(fmt.CANCELLED)]
        return [Reply(fmt.EXPIRED)]

    def _confirm(self, msg: IncomingMessage, payer: str, pending: PendingDraft) -> Reply:
        link = self.store.get(msg.chat_key)
        if link is None:
            return self._welcome(self.pending.state(msg.chat_key))
        now = self.clock()
        try:
            row = LedgerRow.from_draft(
                pending.draft,
                payer=pending.payer,
                entered_by=payer,  # 확인 버튼을 누른 사람 (§5.1 입력자)
                entered_at=now,
                as_negative=pending.draft.transaction_type == "cancel",
            )
        except DraftNotReady:
            return self._card(pending)  # 모르는 값이 남아 있으면 기록하지 않음
        try:
            sheet = self._sheet(msg.chat_key, link)
            sheet.append(row)
            total = sheet.daily_total(now.date())
        except SheetError as error:
            return Reply(f"{error}\n(아직 기록하지 않았어요. 다시 눌러 주세요)", (Choice("✅ 기록", f"confirm:{pending.draft_id}"),))
        self.pending.pop(msg.chat_key, pending.draft_id)
        return Reply("기록했어요 ✅\n" + fmt.daily_total_text(total, self.payers))

    def _correct(self, msg: IncomingMessage, state: ChatState) -> Reply:
        pending = self.pending.get(msg.chat_key, state.awaiting_correction or "")
        state.awaiting_correction = None
        if pending is None:
            return Reply(fmt.EXPIRED)
        link = self.store.get(msg.chat_key)
        try:
            categories = self._sheet(msg.chat_key, link).categories() if link else []
            result = self.extractor.revise(pending.draft, msg.text or "", today=self.clock().date(), categories=categories)
        except (LLMError, SheetError):
            state.awaiting_correction = pending.draft_id
            return Reply(fmt.LLM_FAILED)
        pending.draft = result.draft
        return self._card(pending)
