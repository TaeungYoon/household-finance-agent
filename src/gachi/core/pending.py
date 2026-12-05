"""확인 대기 중인 초안 보관 (메모리만, 디스크에 쓰지 않음 — 요구사항 §5.5 ③).

초안마다 짧은 ID를 붙여 버튼 동작에 넣습니다. 그래서 확인 카드가 여러 개 떠 있어도
각 버튼은 자기 초안에만 적용됩니다 (EX-09). 프로그램을 다시 켜면 비워집니다 (EX-10).
"""

import secrets
from dataclasses import dataclass, field

from gachi.core.models import ExpenseDraft


@dataclass
class PendingDraft:
    draft_id: str
    chat_key: str
    payer: str
    draft: ExpenseDraft


@dataclass
class ChatState:
    awaiting_sheet_url: bool = False
    awaiting_correction: str | None = None  # 수정 내용을 기다리는 초안 ID


@dataclass
class PendingStore:
    drafts: dict[str, PendingDraft] = field(default_factory=dict)
    states: dict[str, ChatState] = field(default_factory=dict)

    def add(self, chat_key: str, payer: str, draft: ExpenseDraft) -> PendingDraft:
        draft_id = secrets.token_hex(3)
        while draft_id in self.drafts:
            draft_id = secrets.token_hex(3)
        pending = PendingDraft(draft_id, chat_key, payer, draft)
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
        return pending

    def state(self, chat_key: str) -> ChatState:
        return self.states.setdefault(chat_key, ChatState())
