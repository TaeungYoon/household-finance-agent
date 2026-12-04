from gachi.config import load_settings
from gachi.core.llm.factory import create_llms
from gachi.core.llm.fake import FakeLLM
from gachi.core.llm.ollama import OllamaLLM

ENV = {"CHANNEL": "cli", "ALLOWED_USERS": "cli:woong=웅이"}


def settings(**env):
    return load_settings(env_file=None, environ={**ENV, **env})


def test_fake_provider_returns_same_client_for_text_and_image():
    llm, text_llm = create_llms(settings(LLM_PROVIDER="fake"))
    assert isinstance(llm, FakeLLM)
    assert text_llm is llm


def test_ollama_provider_uses_settings():
    llm, text_llm = create_llms(
        settings(LLM_PROVIDER="ollama", LLM_MODEL="gemma3:4b", OLLAMA_KEEP_ALIVE="30m", OLLAMA_NUM_CTX="8192")
    )
    assert isinstance(llm, OllamaLLM)
    assert (llm.model, llm.keep_alive, llm.num_ctx) == ("gemma3:4b", "30m", 8192)
    assert text_llm is llm


def test_ollama_separate_text_model():
    llm, text_llm = create_llms(settings(LLM_PROVIDER="ollama", LLM_MODEL="qwen2.5vl:3b", LLM_TEXT_MODEL="gemma3:4b"))
    assert (llm.model, text_llm.model) == ("qwen2.5vl:3b", "gemma3:4b")
