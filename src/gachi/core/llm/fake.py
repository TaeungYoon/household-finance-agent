"""가짜 LLM: 모델 없이 정해 둔 정답을 돌려줍니다 (요구사항 §4.1).

`samples/expected/*.json` 정답 파일을 읽습니다.
- 텍스트 입력: 정답 파일의 `match_keywords`가 모두 들어 있는 것 중 키워드가 가장 많은 것
- 이미지 입력: 원본 이미지의 SHA-256이 정답 파일 `input` 이미지와 같은 것
- 맞는 것이 없으면 "지출 아님"
- 답은 실제 LLM과 같은 단순 형식(extractor.to_llm_output)으로 돌려줍니다
- 수정 요청(revise): 수정 문장에서 분류·금액·날짜를 간단히 찾아 반영
"""

import hashlib
import json
import re
import time
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from gachi.core.llm.base import LLMClient, LLMRequest, LLMResult

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
NOT_EXPENSE: dict[str, Any] = {"is_expense": False}


@dataclass(frozen=True)
class Expectation:
    name: str
    input_path: Path
    match_keywords: tuple[str, ...]
    draft: dict[str, Any]
    # 정답이 하나가 아닐 때 허용하는 값 (예: 품목이 섞인 영수증의 분류) — 정확도 점검용
    accept: dict[str, list[Any]] = field(default_factory=dict)
    # 이 샘플을 점검할 때 쓸 '오늘 날짜' (실제 영수증처럼 날짜가 다른 샘플용). 없으면 점검 도구의 기본값
    today: date | None = None


def load_expectations(samples_dir: Path) -> list[Expectation]:
    expectations: list[Expectation] = []
    for path in sorted((samples_dir / "expected").glob("*.json")):
        spec = json.loads(path.read_text(encoding="utf-8"))
        expectations.append(
            Expectation(
                name=path.stem,
                input_path=samples_dir / spec["input"],
                match_keywords=tuple(spec.get("match_keywords", ())),
                draft=spec["draft"],
                accept=spec.get("accept", {}),
                today=date.fromisoformat(spec["today"]) if spec.get("today") else None,
            )
        )
    return expectations


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FakeLLM(LLMClient):
    name = "fake"

    def __init__(self, samples_dir: Path, *, delay_seconds: float = 0.0):
        self.expectations = load_expectations(samples_dir)
        self.delay_seconds = delay_seconds
        self._by_image_hash = {
            sha256(e.input_path.read_bytes()): e
            for e in self.expectations
            if e.input_path.suffix.lower() in IMAGE_SUFFIXES and e.input_path.exists()
        }
        self.requests: list[LLMRequest] = []  # 테스트에서 호출 내용을 확인하는 용도

    def generate_structured(self, request: LLMRequest) -> LLMResult:
        self.requests.append(request)
        started = time.perf_counter()
        if self.delay_seconds:
            time.sleep(self.delay_seconds)
        from gachi.core.extractor import to_llm_output

        if request.purpose == "categorize":
            data = {"category": self._extract(request.context).get("category", "모름")}
        elif request.purpose == "revise":
            data = to_llm_output(self._revise(request.context))
        else:
            data = to_llm_output(self._extract(request.context))
        return LLMResult(data=data, model=self.name, elapsed_seconds=time.perf_counter() - started)

    # ── 추출 ────────────────────────────────────────────────
    def _extract(self, context: dict[str, Any]) -> dict[str, Any]:
        image_hash = context.get("image_sha256")
        if image_hash:
            found = self._by_image_hash.get(image_hash)
            return dict(found.draft) if found else dict(NOT_EXPENSE)

        text = context.get("source_text") or ""
        candidates = [
            e for e in self.expectations if e.match_keywords and all(k in text for k in e.match_keywords)
        ]
        if not candidates:
            return dict(NOT_EXPENSE)
        best = max(candidates, key=lambda e: len(e.match_keywords))
        return dict(best.draft)

    # ── 수정 요청 반영 ──────────────────────────────────────────
    def _revise(self, context: dict[str, Any]) -> dict[str, Any]:
        draft = dict(context["draft"])
        correction: str = context.get("correction", "")
        missing = [f for f in draft.get("missing_fields", []) if f]

        for category in context.get("categories", []):
            if category in correction:
                draft["category"] = category
                missing = [f for f in missing if f != "category"]
                break

        amount = re.search(r"(\d[\d,]*)\s*원", correction)
        if amount:
            draft["amount"] = int(amount.group(1).replace(",", ""))
            missing = [f for f in missing if f != "amount"]

        day = re.search(r"(\d{1,2})\s*(?:/|월)\s*(\d{1,2})", correction)
        if day:
            year = date.fromisoformat(draft["date"]).year if draft.get("date") else context["today"].year
            draft["date"] = date(year, int(day.group(1)), int(day.group(2))).isoformat()
            missing = [f for f in missing if f != "date"]

        draft["missing_fields"] = missing
        return draft
