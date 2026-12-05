"""대화 흐름: 창구와 무관한 에이전트 본체 (요구사항 FR-01~21, EX-01~11).

Agent.handle(IncomingMessage) → list[Reply] 하나만 외부에 공개합니다.
텔레그램·CLI 같은 어댑터는 메시지를 넘기고 답을 그리기만 합니다 (NFR-03).

흐름
  허용 사용자 확인 → (시트 미연결이면) 온보딩 → 추출
  → 빠진 값을 하나씩 묻기 (금액 → 날짜 → 분류, EX-02·EX-03)
  → 확인 카드 (날짜·금액 확인 안내 EX-04·EX-11, 승인취소는 처리 방법 선택 EX-05)
  → [기록] 누르면 중복 후보 확인 (EX-06) → 시트에 기록 → 오늘 총지출

한 번에 하나의 LLM 작업만 실행합니다. 처리 중에 들어온 입력은 순서대로 기다립니다 (FR-21).
"""

import threading
from collections.abc import Callable
from datetime import datetime
from typing import Any

from gachi.config import Settings
from gachi.core import formatter as fmt
from gachi.core.answers import parse_amount_answer, parse_date_answer
from gachi.core.card_parser import parse_card_message
from gachi.core.categories import UNKNOWN_CATEGORY
from gachi.core.extractor import Extractor, normalize
from gachi.core.images import InvalidImage
from gachi.core.llm.base import LLMError
from gachi.core.models import DraftNotReady, LedgerRow
from gachi.core.pending import ChatState, PendingDraft, PendingStore
from gachi.core.sheets import LedgerRecord, LedgerSheet, SheetError, ensure_template, parse_sheet_id
from gachi.core.store import ChatLink, ChatStore
from gachi.core.types import Choice, IncomingMessage, Reply
from gachi.core.usage import DraftTrace, UsageLog

ONBOARD_CHOICES = (
    Choice("📄 있어요, 연결할게요", "onboard:have"),
    Choice("✨ 없어요, 새로 만들래요", "onboard:new"),
)
ASK_ORDER = ("amount", "date", "category")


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
        usage: UsageLog | None = None,
    ):
        self.settings = settings
        self.extractor = extractor
        self.store = store
        self.open_sheet = open_sheet  # 시트 ID → gspread Spreadsheet (테스트에서는 가짜)
        self.service_email = service_email
        self.clock = clock or (lambda: datetime.now(settings.timezone).replace(tzinfo=None))
        self.payers = list(dict.fromkeys(settings.allowed_users.values()))
        self.usage = usage or UsageLog(None)  # 7단계: 건별 결과·처리 시간 (결제 내용 없음)
        self.pending = PendingStore()
        self._sheets: dict[str, LedgerSheet] = {}
        self._llm_lock = threading.Lock()  # 로컬 모델은 한 번에 한 건만 (FR-21)
        self._llm_jobs = 0
        self._jobs_lock = threading.Lock()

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
            return [self._on_action(msg, payer, state)]

        link = self.store.get(msg.chat_key)
        if state.awaiting_sheet_url:
            return [self._link_sheet(msg, payer, state)]
        if link is None:
            return [self._welcome(state)]  # 시트가 없으면 첫 메시지에 온보딩 (FR-01)

        is_new_expense = msg.image is not None or (
            msg.text is not None and parse_card_message(msg.text, self.clock().date()) is not None
        )
        if not is_new_expense and msg.text:
            if state.awaiting_field:
                return [self._answer_field(msg, state)]
            if state.awaiting_correction:
                return [self._correct(msg, state)]
        state.clear_waiting()  # 답을 기다리는 중에 새 결제 문자·사진이 오면 새 지출로 처리
        return [self._extract(msg, payer, link)]

    def progress_text(self, msg: IncomingMessage) -> str | None:
        """처리 전에 먼저 보여 줄 문구 (FR-16, FR-21). 어댑터가 handle() 전에 부릅니다."""
        if self.settings.payer_name(msg.user_key) is None:
            return None  # 허용되지 않은 사용자에게는 아무것도 보내지 않음 (FR-17)
        state = self.pending.state(msg.chat_key)
        if not self.store.get(msg.chat_key) or state.awaiting_sheet_url or msg.action or msg.command:
            return None
        if msg.image is None and msg.text is None:
            return None
        if self._llm_jobs > 0:
            return fmt.QUEUED
        if msg.image is not None:
            return fmt.READING_RECEIPT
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

    def _sheet(self, chat_key: str) -> LedgerSheet:
        link = self.store.get(chat_key)
        if link is None:
            raise SheetError("가계부 시트가 연결되어 있지 않아요. /start 로 연결해 주세요")
        if chat_key not in self._sheets:
            self._sheets[chat_key] = LedgerSheet(self.open_sheet(link.sheet_id), link.ledger_tab)
        return self._sheets[chat_key]

    # ── LLM 작업 (한 번에 하나, FR-21) ────────────────────────────
    def _with_llm(self, job: Callable[[], Any]) -> Any:
        with self._jobs_lock:
            self._llm_jobs += 1
        try:
            with self._llm_lock:
                return job()
        finally:
            with self._jobs_lock:
                self._llm_jobs -= 1

    # ── 추출 ────────────────────────────────────────────────────
    def _extract(self, msg: IncomingMessage, payer: str, link: ChatLink) -> Reply:
        if msg.text is None and msg.image is None:
            return Reply(fmt.NOT_EXPENSE)
        today = self.clock().date()
        try:
            categories = self._sheet(msg.chat_key).categories()
        except SheetError as error:
            return Reply(str(error))
        started = self.clock()
        source = "receipt" if msg.image is not None else "text"
        try:
            if msg.image is not None:
                result = self._with_llm(lambda: self.extractor.extract(image=msg.image, today=today, categories=categories))
            else:
                result = self._with_llm(lambda: self.extractor.extract(text=msg.text, today=today, categories=categories))
        except InvalidImage:
            self.usage.early(msg.chat_key, "invalid_image", source, self.clock())
            return Reply(fmt.INVALID_IMAGE)
        except LLMError:
            self.usage.early(msg.chat_key, "llm_failed", source, self.clock())
            return Reply(fmt.LLM_FAILED)  # EX-08

        if source == "text" and result.model.startswith("규칙"):
            source = "card_text"
        if not result.draft.is_expense:
            self.usage.early(msg.chat_key, "not_expense", source, self.clock(), result.elapsed_seconds, result.model)
            return Reply(fmt.NOT_EXPENSE)  # EX-01
        pending = self.pending.add(msg.chat_key, payer, result.draft, categories)
        pending.trace = DraftTrace(source, result.model, result.elapsed_seconds, started)
        return self._next_step(pending)

    # ── 다음 할 일: 빠진 값 질문 → 확인 카드 ─────────────────────
    def _next_step(self, pending: PendingDraft) -> Reply:
        draft = pending.draft
        state = self.pending.state(pending.chat_key)
        today = self.clock().date()
        cancel = Choice("❌ 취소", f"cancel:{pending.draft_id}")

        if draft.transaction_type == "cancel":  # EX-05: 원래 결제 기록이 있으면 그 분류를 그대로 씀
            pending.cancel_target = self._find_original(pending)
            if pending.cancel_target and draft.category == UNKNOWN_CATEGORY and pending.cancel_target.category in pending.categories:
                draft = pending.draft = normalize(
                    draft.model_copy(update={"category": pending.cancel_target.category}), pending.categories
                )

        missing = {"amount": draft.amount is None, "date": draft.date is None, "category": draft.category == UNKNOWN_CATEGORY}
        for field in ASK_ORDER:
            if missing[field]:
                state.awaiting_field = (pending.draft_id, field)
                if pending.trace and field not in pending.trace.asked:
                    pending.trace.asked.append(field)
                choices: tuple[Choice, ...] = ()
                if field == "category":
                    choices = tuple(
                        Choice(name, f"cat:{pending.draft_id}:{i}") for i, name in enumerate(pending.categories)
                    )
                return Reply(fmt.ask_field(field, draft, pending.payer, today), (*choices, cancel))

        if state.awaiting_field and state.awaiting_field[0] == pending.draft_id:
            state.awaiting_field = None
        edit = Choice("✏️ 수정", f"edit:{pending.draft_id}")

        if draft.transaction_type == "cancel":  # EX-05
            minus = Choice(f"➖ -{fmt.won(draft.amount)}으로 기록", f"confirm:{pending.draft_id}")
            keep = Choice("❌ 그냥 두기", f"cancel:{pending.draft_id}")
            if pending.cancel_target:
                choices = (Choice("🗑 원래 내역 삭제", f"undo:{pending.draft_id}"), minus, keep)
            else:
                choices = (minus, keep)
            return Reply(fmt.cancel_question(draft, pending.payer, today, pending.cancel_target), choices)

        label = "✅ 기록" if draft.date == today else f"✅ {fmt.short_day(draft.date, today)}로 기록"  # EX-04
        return Reply(fmt.confirm_card(draft, pending.payer, today), (Choice(label, f"confirm:{pending.draft_id}"), edit, cancel))

    def _find_original(self, pending: PendingDraft) -> LedgerRecord | None:
        """승인취소 문자의 원래 결제 기록: 같은 금액·같은 가맹점, 취소 날짜 이전 중 가장 최근."""
        draft = pending.draft
        try:
            records = self._sheet(pending.chat_key).records()
        except SheetError:
            return None
        merchant = (draft.merchant or "").replace(" ", "")
        candidates = [
            r for r in records
            if r.amount == draft.amount
            and merchant
            and merchant in r.merchant_items.replace(" ", "")
            and (draft.date is None or r.date <= draft.date)
        ]
        return max(candidates, key=lambda r: (r.date, r.row_number)) if candidates else None

    # ── 빠진 값 답 받기 (EX-02, EX-03) ─────────────────────────────
    def _answer_field(self, msg: IncomingMessage, state: ChatState) -> Reply:
        draft_id, field = state.awaiting_field
        pending = self.pending.get(msg.chat_key, draft_id)
        if pending is None:
            state.awaiting_field = None
            return Reply(fmt.EXPIRED)
        text = msg.text or ""
        today = self.clock().date()

        if field == "amount":
            amount = parse_amount_answer(text)
            if amount is None:
                return Reply(fmt.retry_field("amount"), (Choice("❌ 취소", f"cancel:{draft_id}"),))
            return self._update(pending, amount=amount, evidence_key="amount", evidence=f"직접 입력: {text.strip()}")
        if field == "date":
            day = parse_date_answer(text, today)
            if day is None:
                return Reply(fmt.retry_field("date"), (Choice("❌ 취소", f"cancel:{draft_id}"),))
            return self._update(pending, date=day)

        # 분류: 분류표 이름 그대로면 바로, 아니면 LLM에 수정 요청으로 물어봄 ("아이 실내화" → 육아)
        if text.strip() in pending.categories:
            return self._update(pending, category=text.strip())
        state.awaiting_field = None
        try:
            result = self._with_llm(
                lambda: self.extractor.revise(pending.draft, f"구매한 것: {text}", today=today, categories=pending.categories)
            )
        except LLMError:
            state.awaiting_field = (draft_id, field)
            return Reply(fmt.LLM_FAILED)
        if result.draft.category == UNKNOWN_CATEGORY:
            reply = self._next_step(pending)  # 다시 분류 버튼으로 묻기
            return Reply(fmt.retry_field("category") + "\n\n" + reply.text, reply.choices)
        pending.draft = pending.draft.model_copy(update={"category": result.draft.category})
        pending.draft = normalize(pending.draft, pending.categories)
        if pending.trace:
            pending.trace.touched.add("category")
        return self._next_step(pending)

    def _update(self, pending: PendingDraft, *, evidence_key: str | None = None, evidence: str | None = None, **values) -> Reply:
        update: dict[str, Any] = dict(values)
        if pending.trace:
            pending.trace.touched |= set(values)
        if evidence_key and evidence:
            update["evidence"] = {**pending.draft.evidence, evidence_key: evidence}
        update["missing_fields"] = [f for f in pending.draft.missing_fields if f not in values]
        pending.draft = normalize(pending.draft.model_copy(update=update), pending.categories)
        return self._next_step(pending)

    # ── 버튼 ─────────────────────────────────────────────────────
    def _on_action(self, msg: IncomingMessage, payer: str, state: ChatState) -> Reply:
        kind, _, rest = (msg.action or "").partition(":")
        if kind == "onboard":
            return self._start_linking(state, new_sheet=rest == "new")

        draft_id, _, extra = rest.partition(":")
        pending = self.pending.get(msg.chat_key, draft_id)
        if pending is None:
            return Reply(fmt.EXPIRED)  # EX-10
        if kind == "confirm":
            return self._confirm(msg, payer, pending)
        if kind == "dupdiff":  # "다른 결제예요" → 기록
            pending.duplicate_checked = True
            return self._confirm(msg, payer, pending)
        if kind == "dupsame":  # "같은 결제예요" → 기록 안 함
            self._finish(self.pending.pop(msg.chat_key, draft_id), "cancelled")
            return Reply("이미 기록된 내역이라 기록하지 않았어요.")
        if kind == "undo":
            return self._delete_original(msg, pending)
        if kind == "cat" and extra.isdigit() and int(extra) < len(pending.categories):
            return self._update(pending, category=pending.categories[int(extra)])
        if kind == "edit":
            state.awaiting_field = None
            state.awaiting_correction = draft_id
            return Reply(fmt.ASK_CORRECTION, (Choice("❌ 취소", f"cancel:{draft_id}"),))
        if kind == "cancel":
            self._finish(self.pending.pop(msg.chat_key, draft_id), "cancelled")
            return Reply(fmt.CANCELLED)
        return Reply(fmt.EXPIRED)

    def _confirm(self, msg: IncomingMessage, payer: str, pending: PendingDraft) -> Reply:
        now = self.clock()
        draft = pending.draft
        try:
            row = LedgerRow.from_draft(
                draft,
                payer=pending.payer,
                entered_by=payer,  # 확인 버튼을 누른 사람 (§5.1 입력자)
                entered_at=now,
                as_negative=draft.transaction_type == "cancel",
            )
        except DraftNotReady:
            return self._next_step(pending)  # 모르는 값이 남아 있으면 기록하지 않음
        try:
            sheet = self._sheet(msg.chat_key)
            if draft.transaction_type == "approval" and not pending.duplicate_checked:
                similar = sheet.similar(draft.date, draft.amount)
                if similar:  # EX-06: 중복인지는 사용자가 정함
                    if pending.trace:
                        pending.trace.duplicate_asked = True
                    return Reply(
                        fmt.duplicate_question(similar, now.date()),
                        (
                            Choice("같은 결제예요 → 기록 안 함", f"dupsame:{pending.draft_id}"),
                            Choice("다른 결제예요 → 기록", f"dupdiff:{pending.draft_id}"),
                        ),
                    )
            sheet.append(row)
            total = sheet.daily_total(now.date())
        except SheetError as error:
            return Reply(f"{error}\n(아직 기록하지 않았어요. 다시 눌러 주세요)", (Choice("✅ 기록", f"confirm:{pending.draft_id}"),))
        self._finish(self.pending.pop(msg.chat_key, pending.draft_id), "recorded")
        done = "기록했어요 ✅"
        if draft.date != now.date():
            done += f" ({fmt.short_day(draft.date, now.date())} 지출로 기록)"
        return Reply(done + "\n" + fmt.daily_total_text(total, self.payers))

    def _delete_original(self, msg: IncomingMessage, pending: PendingDraft) -> Reply:
        target = pending.cancel_target
        if target is None:
            return self._next_step(pending)
        try:
            sheet = self._sheet(msg.chat_key)
            sheet.delete(target)
            total = sheet.daily_total(self.clock().date())
        except SheetError as error:
            return Reply(str(error))
        self._finish(self.pending.pop(msg.chat_key, pending.draft_id), "deleted_original")
        today = self.clock().date()
        return Reply(
            f"원래 내역({fmt.short_day(target.date, today)} {target.merchant_items} {fmt.won(target.amount)})을 지웠어요 🗑\n"
            + fmt.daily_total_text(total, self.payers)
        )

    def _correct(self, msg: IncomingMessage, state: ChatState) -> Reply:
        pending = self.pending.get(msg.chat_key, state.awaiting_correction or "")
        state.awaiting_correction = None
        if pending is None:
            return Reply(fmt.EXPIRED)
        try:
            result = self._with_llm(
                lambda: self.extractor.revise(
                    pending.draft, msg.text or "", today=self.clock().date(), categories=pending.categories
                )
            )
        except LLMError:
            state.awaiting_correction = pending.draft_id
            return Reply(fmt.LLM_FAILED)
        if pending.trace:
            before, after = pending.draft, result.draft
            pending.trace.touched |= {
                name for name in ("date", "amount", "category", "merchant", "payment_method", "transaction_type")
                if getattr(before, name) != getattr(after, name)
            } or {"edit"}
        pending.draft = result.draft
        pending.duplicate_checked = False
        return self._next_step(pending)

    def _finish(self, pending: PendingDraft | None, outcome: str) -> None:
        if pending is not None and pending.trace is not None:
            self.usage.finish(pending.chat_key, pending.trace, outcome, self.clock())
