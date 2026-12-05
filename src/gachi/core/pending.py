"""확인 대기 중인 초안 보관 (메모리만, 디스크에 쓰지 않음 — 요구사항 §5.5 ③).

초안마다 짧은 ID를 붙여 버튼 동작에 넣습니다. 그래서 확인 카드가 여러 개 떠 있어도
각 버튼은 자기 초안에만 적용됩니다 (EX-09). 프로그램을 다시 켜면 비워집니다 (EX-10).
"""

import secrets
from dataclasses import dataclass, field

from gachi.core.models import ExpenseDraft
from gachi.core.sheets import LedgerRecord
from gachi.core.usage import DraftTrace


@dataclass
class PendingDraft:
    draft_id: str
    chat_key: str
    payer: str
    draft: ExpenseDraft
    categories: list[str] = field(default_factory=list)  # 분류 버튼 번호 → 이름
    duplicate_checked: bool = False  # EX-06 질문에 "다른 결제예요"라고 답함
    cancel_target: LedgerRecord | None = None  # EX-05 지울 수 있는 원래 결제 기록
    trace: DraftTrace | None = None  # 7단계 사용 기록용 (결제 내용 없음)


@dataclass
class ChatState:
    awaiting_sheet_url: bool = False
    awaiting_correction: str | None = None  # 자유 수정 내용을 기다리는 초안 ID
    awaiting_field: tuple[str, str] | None = None  # (초안 ID, "amount"|"date"|"category") 답을 기다림

    def clear_waiting(self) -> None:
        self.awaiting_correction = None
        self.awaiting_field = None


@dataclass
class PendingStore:
    drafts: dict[str, PendingDraft] = field(default_factory=dict)
    states: dict[str, ChatState] = field(default_factory=dict)

    def add(self, chat_key: str, payer: str, draft: ExpenseDraft, categories: list[str]) -> PendingDraft:
        draft_id = secrets.token_hex(3)
        while draft_id in self.drafts:
            draft_id = secrets.token_hex(3)
        pending = PendingDraft(draft_id, chat_key, payer, draft, list(categories))
        self.drafts[draft_id] = pending
        return pending

    def get(self, chat_key: str, draft_id: str) -> PendingDraft | None:
        pending = self.drafts.get(draft_id)
        return pending if pending and pending.chat_key == chat_key else None

    def pop(self, chat_key: str, draft_id: str) -> PendingDraft | None:
        pending = self.get(chat_key, draft_id)
        if pending:
            del self.drafts[draft_id]
            state = self.state(chat_key)
            if state.awaiting_correction == draft_id:
                state.awaiting_correction = None
            if state.awaiting_field and state.awaiting_field[0] == draft_id:
                state.awaiting_field = None
        return pending

    def state(self, chat_key: str) -> ChatState:
        return self.states.setdefault(chat_key, ChatState())
