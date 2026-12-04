"""추출 점검: samples/의 모든 샘플을 LLM에 보내고 정답(samples/expected)과 비교합니다.

모델끼리 정확도·처리 시간을 비교하는 데 씁니다 (요구사항 §4.1 비교 평가, 2-1단계).

    python -m gachi.tools.check_extraction                      # .env의 LLM 사용
    python -m gachi.tools.check_extraction --provider ollama --model gemma3:4b
    python -m gachi.tools.check_extraction --only receipt_happy_mart
    python -m gachi.tools.check_extraction --samples samples/real   # 실제 영수증 (git 제외 폴더)
"""

import argparse
import sys
import time
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path

from gachi.config import load_settings
from gachi.core.categories import DEFAULT_CATEGORIES
from gachi.core.extractor import Extractor
from gachi.core.llm.base import LLMError
from gachi.core.llm.factory import SAMPLES_DIR, create_llms
from gachi.core.llm.fake import IMAGE_SUFFIXES, load_expectations
from gachi.core.models import ExpenseDraft

# 사용자가 고치지 않고 저장하려면 맞아야 하는 필드
KEY_FIELDS = ("is_expense", "transaction_type", "date", "amount", "payment_method", "category")
SAMPLE_TODAY = date(2025, 11, 30)


@dataclass
class SampleResult:
    name: str
    seconds: float
    wrong: dict[str, tuple[object, object]]  # 필드 → (정답, 모델 답)
    error: str | None = None

    @property
    def passed(self) -> bool:
        return self.error is None and not self.wrong


def _coerce(name: str, value: object) -> object:
    """정답 파일의 값(문자열 등)을 ExpenseDraft 필드 타입으로 바꿉니다."""
    return getattr(ExpenseDraft.model_validate({"is_expense": True, name: value}), name)


def compare(
    expected: ExpenseDraft, actual: ExpenseDraft, accept: dict[str, list[object]] | None = None
) -> dict[str, tuple[object, object]]:
    wrong: dict[str, tuple[object, object]] = {}
    accept = accept or {}
    fields = KEY_FIELDS if expected.is_expense else ("is_expense",)
    for name in fields:
        want, got = getattr(expected, name), getattr(actual, name)
        allowed = [want, *(_coerce(name, v) for v in accept.get(name, []))]
        if got not in allowed:
            wrong[name] = (want, got)
    if expected.is_expense and expected.merchant:
        squash = lambda s: (s or "").replace(" ", "")  # noqa: E731
        got = squash(actual.merchant)
        if not got or (squash(expected.merchant) not in got and got not in squash(expected.merchant)):
            wrong["merchant"] = (expected.merchant, actual.merchant)
    return wrong


def run(extractor: Extractor, samples_dir: Path, only: str | None = None, *, show: bool = False) -> list[SampleResult]:
    categories = list(DEFAULT_CATEGORIES)
    results: list[SampleResult] = []
    for exp in load_expectations(samples_dir):
        if only and exp.name != only:
            continue
        expected = ExpenseDraft.model_validate(exp.draft)
        today = exp.today or SAMPLE_TODAY
        started = time.perf_counter()
        try:
            if exp.input_path.suffix.lower() in IMAGE_SUFFIXES:
                out = extractor.extract(image=exp.input_path.read_bytes(), today=today, categories=categories)
            else:
                out = extractor.extract(text=exp.input_path.read_text(encoding="utf-8"), today=today, categories=categories)
            results.append(SampleResult(exp.name, time.perf_counter() - started, compare(expected, out.draft, exp.accept)))
            if show:
                d = out.draft
                print(f"   ↳ [{out.model}] {d.date} {d.time} | {d.transaction_type} | {d.merchant_items_label()} | {d.category} | {d.amount} | {d.payment_label()} | 빠짐: {d.missing_fields}")
        except LLMError as error:
            results.append(SampleResult(exp.name, time.perf_counter() - started, {}, f"{type(error).__name__}: {error}"))
        print_result(results[-1])
    return results


def print_result(r: SampleResult) -> None:
    mark = "✅" if r.passed else "❌"
    detail = r.error or ", ".join(f"{k}: 정답 {w!r} / 모델 {g!r}" for k, (w, g) in r.wrong.items())
    print(f"{mark} {r.name:<28} {r.seconds:6.1f}초  {detail}")


def summary(results: list[SampleResult]) -> str:
    if not results:
        return "샘플이 없어요"
    passed = sum(r.passed for r in results)
    total_time = sum(r.seconds for r in results)
    image_times = [r.seconds for r in results if r.name.startswith("receipt")]
    text_times = [r.seconds for r in results if not r.name.startswith("receipt")]
    avg = lambda xs: f"{sum(xs) / len(xs):.1f}초" if xs else "-"  # noqa: E731
    return (
        f"\n정확도(핵심 필드 모두 맞음): {passed}/{len(results)}"
        f"\n평균 처리 시간: 문자 {avg(text_times)} / 영수증 {avg(image_times)} (전체 {total_time:.1f}초)"
    )


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--provider")
    parser.add_argument("--model")
    parser.add_argument("--only", help="샘플 하나만 (예: receipt_happy_mart)")
    parser.add_argument("--samples", type=Path, default=SAMPLES_DIR, help="샘플 폴더 (expected/ 하위 폴더에 정답)")
    parser.add_argument("--show", action="store_true", help="모델이 뽑은 값을 함께 보여 줌")
    parser.add_argument("--max-side", type=int, help="영수증 사진 긴 변 픽셀 (기본 1000)")
    args = parser.parse_args()

    settings = load_settings()
    if args.provider:
        settings = replace(settings, llm_provider=args.provider)
    if args.model:
        settings = replace(settings, llm_model=args.model, llm_text_model=None)
    llm, text_llm = create_llms(settings)
    print(f"LLM: {settings.llm_provider}" + (f" / {settings.llm_model}" if settings.llm_provider != "fake" else "") + "\n")
    extractor = Extractor(llm, text_llm=text_llm, **({"max_image_side": args.max_side} if args.max_side else {}))
    results = run(extractor, args.samples, args.only, show=args.show)
    print(summary(results))


if __name__ == "__main__":
    main()
