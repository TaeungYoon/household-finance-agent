"""터미널 채팅 창구 (개발·테스트용, 구현 계획 4단계).

텔레그램 없이 PC에서 전체 흐름을 시험합니다. 선택지는 번호로 누릅니다.

    python -m gachi.channels.cli

명령
    /as 별이          말하는 사람 바꾸기 (ALLOWED_USERS의 이름)
    /photo <파일>     영수증 사진 보내기
    /start, /sheet    온보딩 다시 시작, 연결된 시트 보기
    1, 2, 3 …        마지막 답장의 선택지 누르기
    /quit             끝내기
그 밖의 글은 그대로 메시지로 보냅니다. 여러 줄 결제 문자는 '\\n'으로 줄을 나눠 입력하세요.
"""

import sys
from collections.abc import Callable, Iterable
from pathlib import Path

from gachi.core.agent import Agent
from gachi.core.types import Choice, IncomingMessage, Reply

CHAT_KEY = "cli:local"


class CliSession:
    def __init__(self, agent: Agent, users: dict[str, str], write: Callable[[str], None] = print):
        if not users:
            raise ValueError("ALLOWED_USERS에 사용자가 없어요")
        self.agent = agent
        self.users = users  # 사용자 키 → 이름
        self.user_key = next(iter(users))
        self.write = write
        self.last_choices: tuple[Choice, ...] = ()

    @property
    def name(self) -> str:
        return self.users[self.user_key]

    def send(self, line: str) -> bool:
        """한 줄을 처리합니다. 끝내야 하면 False."""
        line = line.strip()
        if not line:
            return True
        if line == "/quit":
            return False
        if line.startswith("/as "):
            return self._switch_user(line[4:].strip())
        if line.isdigit() and self.last_choices:
            index = int(line) - 1
            if 0 <= index < len(self.last_choices):
                return self._deliver(IncomingMessage(CHAT_KEY, self.user_key, action=self.last_choices[index].action))
            self.write(f"(1~{len(self.last_choices)} 중에서 골라 주세요)")
            return True
        if line in ("/start", "/sheet"):
            return self._deliver(IncomingMessage(CHAT_KEY, self.user_key, command=line[1:]))
        if line.startswith("/photo "):
            path = Path(line[7:].strip().strip('"'))
            if not path.exists():
                self.write(f"(파일이 없어요: {path})")
                return True
            return self._deliver(IncomingMessage(CHAT_KEY, self.user_key, image=path.read_bytes()))
        return self._deliver(IncomingMessage(CHAT_KEY, self.user_key, text=line.replace("\\n", "\n")))

    def _switch_user(self, name: str) -> bool:
        for key, user_name in self.users.items():
            if user_name == name:
                self.user_key = key
                self.write(f"(이제 {name}(으)로 말해요)")
                return True
        self.write(f"(없는 이름이에요: {', '.join(self.users.values())})")
        return True

    def _deliver(self, message: IncomingMessage) -> bool:
        progress = self.agent.progress_text(message)
        if progress:
            self.write(f"봇: {progress}")
        for reply in self.agent.handle(message):
            self._show(reply)
        return True

    def _show(self, reply: Reply) -> None:
        body = reply.text.replace("\n", "\n     ")
        self.write(f"봇: {body}")
        for number, choice in enumerate(reply.choices, start=1):
            self.write(f"     [{number}] {choice.label}")
        self.last_choices = reply.choices

    def run(self, lines: Iterable[str]) -> None:
        for line in lines:
            if not self.send(line):
                break


def _prompt_lines(session: CliSession) -> Iterable[str]:
    while True:
        try:
            yield input(f"{session.name}> ")
        except (EOFError, KeyboardInterrupt):
            return


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    from gachi.app import build_agent
    from gachi.config import ConfigError, load_settings

    try:
        settings = load_settings()
    except ConfigError as error:
        print(f"❌ {error}")
        raise SystemExit(1)
    session = CliSession(build_agent(settings), settings.allowed_users)
    print(f"같이장부 터미널 창구 (LLM: {settings.llm_provider}) — /quit 로 끝내기, 명령 목록은 파일 맨 위 설명 참고")
    print(f"지금 말하는 사람: {session.name}  (/as 이름 으로 바꾸기)\n")
    session.run(_prompt_lines(session))


if __name__ == "__main__":
    main()
