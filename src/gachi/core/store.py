"""채팅방 ↔ 구글 시트 연결 정보 저장 (`data/chats.json`, 요구사항 §5.4).

결제 정보는 저장하지 않습니다. 채팅방 키, 시트 ID, 기록 탭 이름, 연결한 사람·시각만 저장합니다.
"""

import json
import os
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path


@dataclass(frozen=True)
class ChatLink:
    sheet_id: str
    ledger_tab: str
    linked_by: str
    linked_at: str

    @property
    def sheet_url(self) -> str:
        return f"https://docs.google.com/spreadsheets/d/{self.sheet_id}/edit"


class ChatStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._links: dict[str, ChatLink] = {}
        if self.path.exists():
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            self._links = {key: ChatLink(**value) for key, value in raw.items()}

    def get(self, chat_key: str) -> ChatLink | None:
        return self._links.get(chat_key)

    def set(self, chat_key: str, link: ChatLink) -> None:
        self._links[chat_key] = link
        self._save()

    def _save(self) -> None:
        """임시 파일에 쓴 뒤 바꿔치기해서, 쓰는 도중에 꺼져도 파일이 깨지지 않게 합니다."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        data = {key: asdict(link) for key, link in self._links.items()}
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(data, file, ensure_ascii=False, indent=2)
        os.replace(tmp, self.path)
