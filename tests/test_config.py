from pathlib import Path

import pytest

from gachi.config import ConfigError, describe, load_settings, parse_allowed_users

FAKE_TOKEN = "1234567890:" + "A" * 35

BASE = {
    "CHANNEL": "telegram",
    "TELEGRAM_BOT_TOKEN": FAKE_TOKEN,
    "ALLOWED_USERS": "telegram:111=웅이,telegram:222=별이",
    "LLM_PROVIDER": "fake",
}


def load(**overrides) -> object:
    env = {**BASE, **overrides}
    env = {k: v for k, v in env.items() if v is not None}
    return load_settings(env_file=None, environ=env)


def problems_of(**overrides) -> str:
    with pytest.raises(ConfigError) as info:
        load(**overrides)
    return "\n".join(info.value.problems)


def test_valid_settings_and_defaults():
    s = load()
    assert s.channel == "telegram"
    assert s.payer_name("telegram:111") == "웅이"
    assert s.payer_name("telegram:222") == "별이"
    assert s.payer_name("telegram:999") is None
    assert s.llm_provider == "fake"
    assert s.ollama_host == "http://localhost:11434"
    assert s.llm_timeout_seconds == 240
    assert s.timezone.key == "Asia/Seoul"
    assert s.google_service_account_file.name == "google-service-account.json"


def test_token_never_appears_in_repr_or_errors():
    s = load()
    assert FAKE_TOKEN not in repr(s)
    assert FAKE_TOKEN not in describe(s)
    bad = "123:short-token"
    assert bad not in problems_of(TELEGRAM_BOT_TOKEN=bad)


def test_missing_token_is_reported_only_for_telegram():
    assert "TELEGRAM_BOT_TOKEN" in problems_of(TELEGRAM_BOT_TOKEN=None)
    s = load(CHANNEL="cli", TELEGRAM_BOT_TOKEN=None, ALLOWED_USERS="cli:woong=웅이,cli:byeol=별이")
    assert s.channel == "cli"


def test_placeholder_user_ids_are_rejected():
    text = problems_of(ALLOWED_USERS="telegram:000000000=웅이,telegram:000000000=별이")
    assert "000000000" in text


def test_all_problems_are_reported_together():
    text = problems_of(CHANNEL="kakao", LLM_PROVIDER="claude", LLM_TIMEOUT_SECONDS="0", TIMEZONE="Mars/Base")
    for word in ("CHANNEL", "LLM_PROVIDER", "LLM_TIMEOUT_SECONDS", "TIMEZONE"):
        assert word in text


def test_ollama_requires_model():
    assert "LLM_MODEL" in problems_of(LLM_PROVIDER="ollama", LLM_MODEL=None)
    s = load(LLM_PROVIDER="ollama", LLM_MODEL="qwen2.5vl:3b")
    assert s.text_model == "qwen2.5vl:3b"
    s = load(LLM_PROVIDER="ollama", LLM_MODEL="qwen2.5vl:3b", LLM_TEXT_MODEL="qwen2.5:3b")
    assert s.text_model == "qwen2.5:3b"


def test_parse_allowed_users_problems():
    users, problems = parse_allowed_users("telegram:111=웅이, telegram:111=별이")
    assert any("두 번" in p for p in problems)
    users, problems = parse_allowed_users("telegram:111=웅이,telegram:222=웅이")
    assert any("같은 이름" in p for p in problems)
    users, problems = parse_allowed_users("웅이")
    assert any("형식" in p for p in problems)
    users, problems = parse_allowed_users("")
    assert problems


def test_env_file_values_and_relative_paths(tmp_path: Path):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "CHANNEL=cli\nALLOWED_USERS=cli:woong=웅이\nGOOGLE_SERVICE_ACCOUNT_FILE=secrets/key.json\n",
        encoding="utf-8",
    )
    s = load_settings(env_file=env_file, environ={})
    assert s.channel == "cli"
    assert s.google_service_account_file == tmp_path / "secrets" / "key.json"
    assert s.data_dir == tmp_path / "data"


def test_environment_overrides_env_file(tmp_path: Path):
    env_file = tmp_path / ".env"
    env_file.write_text("CHANNEL=cli\nALLOWED_USERS=cli:woong=웅이\nLLM_PROVIDER=fake\n", encoding="utf-8")
    s = load_settings(env_file=env_file, environ={"LLM_PROVIDER": "ollama", "LLM_MODEL": "gemma3:4b"})
    assert s.llm_provider == "ollama"
    assert s.llm_model == "gemma3:4b"


def test_ollama_tuning_settings():
    s = load()
    assert (s.ollama_keep_alive, s.ollama_num_ctx) == ("10m", 4096)
    text = problems_of(OLLAMA_KEEP_ALIVE="forever", OLLAMA_NUM_CTX="100")
    assert "OLLAMA_KEEP_ALIVE" in text and "OLLAMA_NUM_CTX" in text
