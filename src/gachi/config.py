"""설정 읽기 (.env).

비밀 값(봇 토큰)은 화면·로그에 나오지 않도록 repr에서 숨기고,
오류 메시지에도 값 자체를 넣지 않습니다 (NFR-04).

점검: `python -m gachi.config` → 비밀 값 없이 설정 요약과 문제점을 보여 줍니다.
"""

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from dotenv import dotenv_values

SUPPORTED_CHANNELS = ("telegram", "cli")
SUPPORTED_LLM_PROVIDERS = ("fake", "ollama")
PLACEHOLDER_USER_ID = "000000000"

PROJECT_ROOT = Path(__file__).resolve().parents[2]


class ConfigError(Exception):
    """설정이 잘못됨. 메시지에는 문제 목록이 한국어로 들어 있습니다."""

    def __init__(self, problems: list[str]):
        self.problems = problems
        super().__init__("설정에 문제가 있어요:\n" + "\n".join(f"- {p}" for p in problems))


@dataclass(frozen=True)
class Settings:
    channel: str
    allowed_users: dict[str, str]  # "telegram:123" → "웅이"
    llm_provider: str
    llm_model: str
    llm_text_model: str | None
    ollama_host: str
    llm_timeout_seconds: int
    ollama_keep_alive: str
    ollama_num_ctx: int
    google_service_account_file: Path
    timezone: ZoneInfo
    data_dir: Path
    telegram_bot_token: str | None = field(default=None, repr=False)

    def payer_name(self, user_key: str) -> str | None:
        """`채널:ID` 형식의 사용자 키 → 결제자 이름. 허용되지 않은 사용자면 None (FR-17)."""
        return self.allowed_users.get(user_key)

    @property
    def text_model(self) -> str:
        return self.llm_text_model or self.llm_model


def parse_allowed_users(raw: str | None) -> tuple[dict[str, str], list[str]]:
    """`telegram:111=웅이,telegram:222=별이` → ({"telegram:111": "웅이", ...}, 문제 목록)."""
    users: dict[str, str] = {}
    problems: list[str] = []
    if not raw or not raw.strip():
        return users, ["ALLOWED_USERS가 비어 있어요. 예: telegram:111=웅이,telegram:222=별이"]

    for chunk in raw.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        match = re.fullmatch(r"([a-z]+):([^\s=:]+)=(.+)", chunk)
        if not match:
            problems.append(f"ALLOWED_USERS 항목 '{chunk}'의 형식이 달라요. '채널:ID=이름' 형식이어야 해요")
            continue
        channel, user_id, name = match.group(1), match.group(2), match.group(3).strip()
        key = f"{channel}:{user_id}"
        if channel not in SUPPORTED_CHANNELS:
            problems.append(f"ALLOWED_USERS의 채널 '{channel}'은 지원하지 않아요 ({', '.join(SUPPORTED_CHANNELS)})")
        if key in users:
            problems.append(f"ALLOWED_USERS에 같은 사용자({key})가 두 번 있어요")
        if name in users.values():
            problems.append(f"ALLOWED_USERS에 같은 이름('{name}')이 두 번 있어요. 결제자별 합계가 섞여요")
        users[key] = name
    return users, problems


def load_settings(
    env_file: str | Path | None = PROJECT_ROOT / ".env",
    environ: Mapping[str, str] | None = None,
) -> Settings:
    """`.env`와 환경 변수에서 설정을 읽습니다. 환경 변수가 `.env`보다 우선합니다.

    문제가 하나라도 있으면 모든 문제를 모아 ConfigError로 알려 줍니다.
    """
    values: dict[str, str] = {}
    base_dir = PROJECT_ROOT
    if env_file is not None:
        env_path = Path(env_file)
        base_dir = env_path.resolve().parent
        if env_path.exists():
            values.update({k: v for k, v in dotenv_values(env_path).items() if v is not None})
    overrides = os.environ if environ is None else environ
    values.update({k: v for k, v in overrides.items() if v and v.strip()})

    def get(name: str, default: str | None = None) -> str | None:
        value = values.get(name)
        if value is None or not str(value).strip():
            return default
        return str(value).strip()

    problems: list[str] = []

    channel = get("CHANNEL", "telegram")
    if channel not in SUPPORTED_CHANNELS:
        problems.append(f"CHANNEL은 {', '.join(SUPPORTED_CHANNELS)} 중 하나여야 해요")

    token = get("TELEGRAM_BOT_TOKEN")
    if channel == "telegram":
        if token is None:
            problems.append("TELEGRAM_BOT_TOKEN이 비어 있어요 (docs/setup.md 1-1)")
        elif not re.fullmatch(r"\d+:[A-Za-z0-9_-]{20,}", token):
            problems.append("TELEGRAM_BOT_TOKEN 형식이 달라요. BotFather가 준 '숫자:문자열' 전체를 넣어 주세요")

    allowed_users, user_problems = parse_allowed_users(get("ALLOWED_USERS"))
    problems.extend(user_problems)
    if channel == "telegram":
        if any(key.endswith(f":{PLACEHOLDER_USER_ID}") for key in allowed_users):
            problems.append("ALLOWED_USERS에 예시 ID(000000000)가 남아 있어요. 실제 텔레그램 ID로 바꿔 주세요 (docs/setup.md 1-3)")
        if allowed_users and not any(key.startswith("telegram:") for key in allowed_users):
            problems.append("CHANNEL=telegram인데 ALLOWED_USERS에 telegram 사용자가 없어요")

    llm_provider = get("LLM_PROVIDER", "fake")
    if llm_provider not in SUPPORTED_LLM_PROVIDERS:
        problems.append(f"LLM_PROVIDER는 {', '.join(SUPPORTED_LLM_PROVIDERS)} 중 하나여야 해요")
    llm_model = get("LLM_MODEL", "")
    if llm_provider == "ollama" and not llm_model:
        problems.append("LLM_PROVIDER=ollama일 때는 LLM_MODEL이 필요해요 (예: qwen2.5vl:3b)")

    ollama_host = get("OLLAMA_HOST", "http://localhost:11434")
    if not re.match(r"https?://", ollama_host):
        problems.append("OLLAMA_HOST는 http:// 로 시작해야 해요")

    timeout_raw = get("LLM_TIMEOUT_SECONDS", "240")
    timeout = 0
    try:
        timeout = int(timeout_raw)
        if timeout <= 0:
            raise ValueError
    except ValueError:
        problems.append("LLM_TIMEOUT_SECONDS는 1 이상의 정수여야 해요")

    keep_alive = get("OLLAMA_KEEP_ALIVE", "10m")
    if not re.fullmatch(r"-?\d+[smh]?", keep_alive):
        problems.append("OLLAMA_KEEP_ALIVE는 10m, 1h, 0 같은 형식이어야 해요")

    num_ctx_raw = get("OLLAMA_NUM_CTX", "4096")
    num_ctx = 0
    try:
        num_ctx = int(num_ctx_raw)
        if num_ctx < 1024:
            raise ValueError
    except ValueError:
        problems.append("OLLAMA_NUM_CTX는 1024 이상의 정수여야 해요")

    tz_name = get("TIMEZONE", "Asia/Seoul")
    timezone = None
    try:
        timezone = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        problems.append(f"TIMEZONE '{tz_name}'을 찾을 수 없어요 (예: Asia/Seoul)")

    key_file = Path(get("GOOGLE_SERVICE_ACCOUNT_FILE", "secrets/google-service-account.json"))
    if not key_file.is_absolute():
        key_file = base_dir / key_file
    data_dir = Path(get("DATA_DIR", "data"))
    if not data_dir.is_absolute():
        data_dir = base_dir / data_dir

    if problems:
        raise ConfigError(problems)

    return Settings(
        channel=channel,
        allowed_users=allowed_users,
        llm_provider=llm_provider,
        llm_model=llm_model,
        llm_text_model=get("LLM_TEXT_MODEL"),
        ollama_host=ollama_host,
        llm_timeout_seconds=timeout,
        ollama_keep_alive=keep_alive,
        ollama_num_ctx=num_ctx,
        google_service_account_file=key_file,
        timezone=timezone,
        data_dir=data_dir,
        telegram_bot_token=token,
    )


def describe(settings: Settings) -> str:
    """비밀 값 없이 설정 요약을 만듭니다."""
    users = ", ".join(f"{name}({key.split(':', 1)[0]})" for key, name in settings.allowed_users.items())
    key_state = "있음" if settings.google_service_account_file.exists() else "없음 (3단계 전까지 준비)"
    lines = [
        f"채널: {settings.channel}",
        f"텔레그램 봇 토큰: {'설정됨' if settings.telegram_bot_token else '없음'}",
        f"허용 사용자: {users}",
        f"LLM: {settings.llm_provider}" + (f" / {settings.llm_model}" if settings.llm_provider != "fake" else ""),
        f"구글 키 파일: {key_state}",
        f"시간대: {settings.timezone.key}",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    import sys

    sys.stdout.reconfigure(encoding="utf-8")  # Windows 콘솔에서 한글·이모지가 깨지지 않게
    try:
        print("✅ 설정을 읽었어요\n" + describe(load_settings()))
    except ConfigError as error:
        print(f"❌ {error}")
        raise SystemExit(1)
