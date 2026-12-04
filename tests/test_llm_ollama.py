"""Ollama 어댑터 테스트. 실제 Ollama 서버 없이 가짜 client로 확인합니다."""

import json
from types import SimpleNamespace

import httpx
import pytest
from ollama import ResponseError

from gachi.core.llm.base import LLMBadOutput, LLMImage, LLMRequest, LLMUnavailable
from gachi.core.llm.ollama import OllamaLLM

REQUEST = LLMRequest(system="시스템", user_text="사용자", json_schema={"type": "object"})


class FakeClient:
    def __init__(self, content: str | None = None, error: Exception | None = None):
        self.content = content
        self.error = error
        self.calls: list[dict] = []

    def chat(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return SimpleNamespace(
            message=SimpleNamespace(content=self.content), prompt_eval_count=120, eval_count=45
        )


def make(client: FakeClient) -> OllamaLLM:
    return OllamaLLM("gemma3:4b", client=client, keep_alive="5m", num_ctx=6144)


def test_success_returns_parsed_json_and_tokens():
    client = FakeClient(json.dumps({"is_expense": False}))
    result = make(client).generate_structured(REQUEST)
    assert result.data == {"is_expense": False}
    assert (result.model, result.input_tokens, result.output_tokens) == ("gemma3:4b", 120, 45)


def test_request_uses_schema_format_and_settings():
    client = FakeClient("{}")
    request = LLMRequest(
        system="S", user_text="U", json_schema={"type": "object", "x": 1}, images=(LLMImage(b"jpegbytes"),)
    )
    make(client).generate_structured(request)
    call = client.calls[0]
    assert call["model"] == "gemma3:4b"
    assert call["format"] == {"type": "object", "x": 1}
    assert call["keep_alive"] == "5m"
    assert call["options"] == {"temperature": 0, "num_ctx": 6144}
    assert call["messages"][0] == {"role": "system", "content": "S"}
    assert call["messages"][1]["images"] == [b"jpegbytes"]


def test_text_request_has_no_images_key():
    client = FakeClient("{}")
    make(client).generate_structured(REQUEST)
    assert "images" not in client.calls[0]["messages"][1]


@pytest.mark.parametrize(
    "error, message",
    [
        (ResponseError("model not found", 404), "ollama pull"),
        (ResponseError("out of memory", 500), "500"),
        (httpx.ReadTimeout("slow"), "시간 초과"),
        (ConnectionError("refused"), "켜져 있는지"),
        (httpx.ConnectError("refused"), "켜져 있는지"),
    ],
)
def test_errors_become_llm_unavailable(error, message):
    with pytest.raises(LLMUnavailable, match=message):
        make(FakeClient(error=error)).generate_structured(REQUEST)


@pytest.mark.parametrize("content", ["not json", "[1, 2]", ""])
def test_non_object_json_is_bad_output(content):
    with pytest.raises(LLMBadOutput):
        make(FakeClient(content)).generate_structured(REQUEST)
