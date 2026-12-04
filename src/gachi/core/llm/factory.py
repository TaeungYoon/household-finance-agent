"""설정(LLM_PROVIDER)에 맞는 LLM 어댑터를 만듭니다."""

from pathlib import Path

from gachi.config import PROJECT_ROOT, Settings
from gachi.core.llm.base import LLMClient

SAMPLES_DIR = PROJECT_ROOT / "samples"


class LLMNotAvailableYet(Exception):
    """설정은 맞지만 아직 구현되지 않은 제공사."""


def create_llms(settings: Settings, *, samples_dir: Path = SAMPLES_DIR) -> tuple[LLMClient, LLMClient]:
    """(이미지·일반용 LLM, 텍스트 전용 LLM)을 돌려줍니다.

    텍스트 전용 모델(LLM_TEXT_MODEL)을 따로 정하지 않으면 둘은 같은 객체입니다.
    """
    if settings.llm_provider == "fake":
        from gachi.core.llm.fake import FakeLLM

        llm = FakeLLM(samples_dir)
        return llm, llm

    if settings.llm_provider == "ollama":
        raise LLMNotAvailableYet("Ollama 어댑터는 2-1단계에서 추가됩니다. 지금은 LLM_PROVIDER=fake를 써 주세요")

    raise LLMNotAvailableYet(f"지원하지 않는 LLM_PROVIDER: {settings.llm_provider}")
