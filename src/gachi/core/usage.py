"""사용 기록 (7단계 실사용 검증, 요구사항 §7 수용 기준).

건마다 결과와 처리 시간만 `data/usage.jsonl`에 한 줄씩 남깁니다.
결제 내용(금액·가맹점·문자 원문·카드번호)은 남기지 않습니다 (NFR-04, §5.5).

결과(outcome)
- recorded      : 시트에 기록함. touched가 비어 있으면 "고치지 않고 그대로" 기록한 것
- cancelled     : 사용자가 취소함 (중복이라 기록 안 함 포함)
- deleted_original : 승인취소 문자로 원래 내역을 지움
- not_expense / llm_failed / invalid_image : 확인 카드까지 가지 못함
"""

import json
import threading
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any


@dataclass
class DraftTrace:
    """초안 하나가 확인될 때까지의 기록 (결제 내용 없음)."""

    source: str  # "card_text"(규칙으로 읽은 카드 문자) / "text" / "receipt"
    model: str
    extract_seconds: float
    started_at: datetime
    asked: list[str] = field(default_factory=list)  # 사용자에게 물어본 값 (amount/date/category)
    touched: set[str] = field(default_factory=set)  # 사용자가 채우거나 고친 값
    duplicate_asked: bool = False


class UsageLog:
    def __init__(self, path: Path | None):
        self.path = Path(path) if path else None
        self._lock = threading.Lock()

    def write(self, event: dict[str, Any]) -> None:
        if self.path is None:
            return
        line = json.dumps(event, ensure_ascii=False)
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as file:
                file.write(line + "\n")

    def finish(self, chat_key: str, trace: DraftTrace, outcome: str, finished_at: datetime) -> None:
        self.write(
            {
                "at": finished_at.isoformat(timespec="seconds"),
                "chat": chat_key,
                "outcome": outcome,
                "source": trace.source,
                "model": trace.model,
                "extract_seconds": round(trace.extract_seconds, 1),
                "total_seconds": round((finished_at - trace.started_at).total_seconds(), 1),
                "asked": trace.asked,
                "touched": sorted(trace.touched),
                "duplicate_asked": trace.duplicate_asked,
            }
        )

    def early(self, chat_key: str, outcome: str, source: str, at: datetime, seconds: float = 0.0, model: str = "") -> None:
        """확인 카드까지 가지 못한 입력 (지출 아님, LLM 오류 등)."""
        self.write(
            {"at": at.isoformat(timespec="seconds"), "chat": chat_key, "outcome": outcome,
             "source": source, "model": model, "extract_seconds": round(seconds, 1)}
        )


def read_events(path: Path) -> list[dict[str, Any]]:
    if not Path(path).exists():
        return []
    events = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return events
