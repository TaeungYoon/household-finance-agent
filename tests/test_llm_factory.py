import pytest

from gachi.config import load_settings
from gachi.core.llm.factory import LLMNotAvailableYet, create_llms
from gachi.core.llm.fake import FakeLLM

ENV = {"CHANNEL": "cli", "ALLOWED_USERS": "cli:woong=웅이"}


def test_fake_provider_returns_same_client_for_text_and_image():
    llm, text_llm = create_llms(load_settings(env_file=None, environ={**ENV, "LLM_PROVIDER": "fake"}))
    assert isinstance(llm, FakeLLM)
    assert text_llm is llm


def test_ollama_is_not_available_until_step_2_1():
    settings = load_settings(env_file=None, environ={**ENV, "LLM_PROVIDER": "ollama", "LLM_MODEL": "gemma3:4b"})
    with pytest.raises(LLMNotAvailableYet):
        create_llms(settings)
