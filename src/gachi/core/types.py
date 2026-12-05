"""창구(텔레그램·CLI 등)와 core 사이의 공통 메시지 형식 (요구사항 NFR-03).

어댑터는 창구의 메시지를 IncomingMessage로 바꿔 Agent.handle()에 넘기고,
돌려받은 Reply를 창구 화면(버튼·번호 목록 등)으로 그립니다.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Choice:
    """사용자가 누를 수 있는 선택지. 버튼이 없는 창구는 번호 목록으로 보여 줍니다."""

    label: str
    action: str  # 눌렸을 때 IncomingMessage.action으로 되돌아오는 값


@dataclass(frozen=True)
class IncomingMessage:
    chat_key: str  # "채널:채팅방ID" 예: telegram:-100123
    user_key: str  # "채널:사용자ID" 예: telegram:111 (ALLOWED_USERS와 같은 형식)
    text: str | None = None
    image: bytes | None = None
    action: str | None = None  # 선택지를 눌렀을 때
    command: str | None = None  # "start", "sheet" 등 (텔레그램 /start → "start")


@dataclass(frozen=True)
class Reply:
    text: str
    choices: tuple[Choice, ...] = ()
