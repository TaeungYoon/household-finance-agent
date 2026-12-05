"""실사용 검증 보고서 (7단계, 요구사항 §7 수용 기준).

    python -m gachi.tools.usage_report
    python -m gachi.tools.usage_report --since 2026-12-05

`data/usage.jsonl`을 읽어 다음을 보여 줍니다. 결제 내용은 기록에 없으므로 보고서에도 없습니다.
1. 그대로 기록한 비율 (기준: 10건 중 8건 이상)
2. 입력 종류별 처리 시간 (기준: 카드 문자 10초, 그 밖의 문자 60초, 영수증 4분)
3. 사용자가 많이 고친 값 (다음 개선 대상)
4. 사용한 날 수 (기준: 2주 동안 매일)
"""

import argparse
import sys
from collections import Counter
from datetime import date, datetime
from pathlib import Path
from typing import Any

from gachi.core.usage import read_events

TARGET_RATIO = 0.8
MIN_RECORDS = 10
TIME_TARGETS = {"card_text": 10, "text": 60, "receipt": 240}
SOURCE_LABELS = {"card_text": "카드 문자(규칙)", "text": "그 밖의 문자", "receipt": "영수증 사진"}
FIELD_LABELS = {"amount": "금액", "date": "날짜", "category": "분류", "merchant": "가맹점",
                "payment_method": "결제수단", "transaction_type": "승인/취소", "edit": "기타 수정"}
TARGET_DAYS = 14


def build_report(events: list[dict[str, Any]], since: date | None = None) -> str:
    if since:
        events = [e for e in events if datetime.fromisoformat(e["at"]).date() >= since]
    if not events:
        return "아직 사용 기록이 없어요. 봇으로 지출을 기록하면 data/usage.jsonl에 쌓여요."

    lines: list[str] = []
    outcomes = Counter(e["outcome"] for e in events)
    recorded = [e for e in events if e["outcome"] == "recorded"]
    as_is = [e for e in recorded if not e.get("touched")]

    # 1. 그대로 기록한 비율
    lines.append("## 1. 그대로 기록한 비율 (기준: 10건 중 8건 이상)")
    if recorded:
        ratio = len(as_is) / len(recorded)
        verdict = (
            f"{'✅ 통과' if ratio >= TARGET_RATIO else '❌ 미달'}"
            if len(recorded) >= MIN_RECORDS
            else f"⏳ 판단 보류 (기록 {len(recorded)}건, {MIN_RECORDS}건 이상 필요)"
        )
        lines.append(f"기록 {len(recorded)}건 중 그대로 {len(as_is)}건 / 고쳐서 {len(recorded) - len(as_is)}건 → {ratio:.0%}  {verdict}")
        for source, label in SOURCE_LABELS.items():
            rs = [e for e in recorded if e["source"] == source]
            if rs:
                ok = sum(1 for e in rs if not e.get("touched"))
                lines.append(f"  • {label}: {ok}/{len(rs)}")
    else:
        lines.append("아직 기록한 건이 없어요.")
    other = {k: v for k, v in outcomes.items() if k != "recorded"}
    if other:
        names = {"cancelled": "취소", "deleted_original": "원래 내역 삭제", "not_expense": "지출 아님",
                 "llm_failed": "처리 실패", "invalid_image": "사진 오류"}
        lines.append("기록 외: " + ", ".join(f"{names.get(k, k)} {v}건" for k, v in other.items()))

    # 2. 처리 시간
    lines.append("\n## 2. 처리 시간 (확인 카드가 나오기까지)")
    for source, target in TIME_TARGETS.items():
        times = [e["extract_seconds"] for e in events if e.get("source") == source and "extract_seconds" in e
                 and e["outcome"] not in ("llm_failed", "invalid_image")]
        if times:
            times.sort()
            worst = times[-1]
            mark = "✅" if worst <= target else "⚠️"
            lines.append(f"{mark} {SOURCE_LABELS[source]}: 평균 {sum(times) / len(times):.1f}초, 가장 느림 {worst:.1f}초 (기준 {target}초, {len(times)}건)")

    # 3. 많이 고친 값
    touched = Counter(f for e in recorded for f in e.get("touched", []))
    asked = Counter(f for e in recorded for f in e.get("asked", []))
    lines.append("\n## 3. 많이 고친 값 (개선 대상)")
    if touched:
        lines.append(", ".join(f"{FIELD_LABELS.get(k, k)} {v}건" for k, v in touched.most_common()))
        if asked:
            lines.append("  (그중 봇이 먼저 물어본 값: " + ", ".join(f"{FIELD_LABELS.get(k, k)} {v}건" for k, v in asked.most_common()) + ")")
    else:
        lines.append("고친 값이 없어요.")
    duplicates = sum(1 for e in events if e.get("duplicate_asked"))
    if duplicates:
        lines.append(f"중복 질문을 받은 건: {duplicates}건")

    # 4. 사용한 날
    days = sorted({datetime.fromisoformat(e["at"]).date() for e in events})
    span = (days[-1] - days[0]).days + 1
    lines.append(f"\n## 4. 사용한 날 (기준: {TARGET_DAYS}일 동안 매일)")
    lines.append(f"{days[0]} ~ {days[-1]} ({span}일 중 {len(days)}일 사용)")
    if span >= TARGET_DAYS:
        lines.append("✅ 통과" if len(days) >= TARGET_DAYS else f"❌ 빠진 날 {span - len(days)}일")
    else:
        lines.append(f"⏳ 진행 중 ({TARGET_DAYS - span}일 남음)")
    return "\n".join(lines)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    from gachi.config import load_settings

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--since", type=date.fromisoformat, help="이 날짜부터 집계 (YYYY-MM-DD)")
    parser.add_argument("--file", type=Path, help="사용 기록 파일 (기본: data/usage.jsonl)")
    args = parser.parse_args()
    path = args.file or load_settings().data_dir / "usage.jsonl"
    print(f"# 같이장부 실사용 보고서 ({path.name})\n")
    print(build_report(read_events(path), args.since))


if __name__ == "__main__":
    main()
