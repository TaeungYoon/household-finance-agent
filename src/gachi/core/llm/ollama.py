"""로컬 모델 어댑터 (Ollama) — 요구사항 §4.1, §4.2.

- 출력은 Ollama의 구조화 출력(format에 JSON 스키마)으로 받습니다.
- 오류는 공통 오류로 바꿉니다: 서버 꺼짐·시간 초과·모델 없음·메모리 부족 → LLMUnavailable,
  JSON이 아닌 답 → LLMBadOutput (EX-08).
- 결제 문자·영수증은 이 PC의 Ollama로만 보냅니다 (NFR-05).
"""

import json
import time

import httpx
from ollama import Client, RequestError, ResponseError

from gachi.core.llm.base import LLMBadOutput, LLMClient, LLMRequest, LLMResult, LLMUnavailable


class OllamaLLM(LLMClient):
    name = "ollama"

    def __init__(
        self,
        model: str,
        *,
        host: str = "http://localhost:11434",
        timeout_seconds: float = 240,
        keep_alive: str = "10m",
        num_ctx: int = 4096,
        client: Client | None = None,
    ):
        self.model = model
        self.keep_alive = keep_alive
        self.num_ctx = num_ctx
        self.client = client or Client(host=host, timeout=timeout_seconds)

    def generate_structured(self, request: LLMRequest) -> LLMResult:
        user_message: dict = {"role": "user", "content": request.user_text}
        if request.images:
            user_message["images"] = [image.data for image in request.images]

        started = time.perf_counter()
        try:
            response = self.client.chat(
                model=self.model,
                messages=[{"role": "system", "content": request.system}, user_message],
                format=request.json_schema,
                options={"temperature": 0, "num_ctx": self.num_ctx},
                keep_alive=self.keep_alive,
            )
        except ResponseError as error:
            if error.status_code == 404:
                raise LLMUnavailable(f"Ollama에 모델 '{self.model}'이 없어요 (ollama pull {self.model})") from error
            raise LLMUnavailable(f"Ollama 오류({error.status_code}): {error.error}") from error
        except httpx.TimeoutException as error:
            raise LLMUnavailable("Ollama 응답 시간 초과") from error
        except (ConnectionError, httpx.HTTPError) as error:
            raise LLMUnavailable("Ollama 서버에 연결할 수 없어요. Ollama가 켜져 있는지 확인해 주세요") from error
        except RequestError as error:
            raise LLMUnavailable(f"Ollama 요청 오류: {error.error}") from error
        elapsed = time.perf_counter() - started

        content = response.message.content or ""
        try:
            data = json.loads(content)
        except json.JSONDecodeError as error:
            raise LLMBadOutput("JSON이 아닌 답") from error
        if not isinstance(data, dict):
            raise LLMBadOutput("JSON 객체가 아닌 답")

        return LLMResult(
            data=data,
            model=self.model,
            elapsed_seconds=elapsed,
            input_tokens=response.prompt_eval_count,
            output_tokens=response.eval_count,
        )
