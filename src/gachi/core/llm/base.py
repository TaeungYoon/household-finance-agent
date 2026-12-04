"""LLM 공통 인터페이스 (요구사항 §4.1, NFR-10).

core는 이 파일의 형식만 사용합니다. 제공사별 코드(가짜, Ollama, 나중에 클라우드)는
각 어댑터 파일에만 둡니다.
"""

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class LLMImage:
    data: bytes
    media_type: str = "image/jpeg"


@dataclass(frozen=True)
class LLMRequest:
    system: str
    user_text: str
    json_schema: dict[str, Any]
    images: tuple[LLMImage, ...] = ()
    purpose: str = "extract"  # "extract"(새 입력 추출) 또는 "revise"(수정 요청 반영)
    # 모델에는 보내지 않는 참고 정보. 가짜 LLM과 로그에서만 씁니다.
    context: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class LLMResult:
    data: dict[str, Any]
    model: str
    elapsed_seconds: float
    input_tokens: int | None = None
    output_tokens: int | None = None


class LLMError(Exception):
    """LLM 호출 실패의 공통 부모."""


class LLMUnavailable(LLMError):
    """서버 꺼짐, 시간 초과, 메모리 부족 등으로 지금 쓸 수 없음 (EX-08)."""


class LLMRefused(LLMError):
    """모델이 요청 처리를 거절함 (EX-08)."""


class LLMBadOutput(LLMError):
    """정해진 JSON 형식으로 답하지 않음 (재시도 후에도 틀리면 EX-08)."""


class LLMClient(ABC):
    """모든 LLM 어댑터가 따라야 하는 형식."""

    name: str = "unknown"

    @abstractmethod
    def generate_structured(self, request: LLMRequest) -> LLMResult:
        """request.json_schema 형식의 JSON(dict)을 돌려줍니다.

        실패하면 LLMUnavailable / LLMRefused / LLMBadOutput 중 하나를 냅니다.
        """
