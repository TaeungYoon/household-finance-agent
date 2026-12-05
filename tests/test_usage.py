"""7단계 사용 기록·보고서 테스트."""

import json
from datetime import datetime

from test_agent import CHAT, NOW, Harness, sample
from test_agent_exceptions import BLURRY, ScriptedDraftLLM, photo

from gachi.core.usage import UsageLog, read_events
from gachi.tools.usage_report import build_report


def with_usage(h: Harness, tmp_path):
    h.agent.usage = UsageLog(tmp_path / "usage.jsonl")
    return tmp_path / "usage.jsonl"


def test_recorded_as_is_is_logged_without_payment_details(tmp_path):
    h = Harness(tmp_path)
    h.link()
    path = with_usage(h, tmp_path)
    h.press(h.say(sample("card_mcdonalds.txt")), "✅")
    [event] = read_events(path)
    assert event["outcome"] == "recorded"
    assert event["source"] == "card_text"
    assert event["touched"] == [] and event["asked"] == []
    assert event["chat"] == CHAT
    raw = path.read_text(encoding="utf-8")
    for secret in ("맥도날드", "10000", "10,000", "1234", "삼성"):  # 결제 내용은 남기지 않음 (NFR-04)
        assert secret not in raw


def test_asked_and_touched_fields_are_logged(tmp_path):
    h = Harness(tmp_path, llm=ScriptedDraftLLM(BLURRY))
    h.link()
    path = with_usage(h, tmp_path)
    h.say(image=photo("receipt_happy_mart.png"))
    h.say("4,500")
    h.say("오늘")
    h.press(h.say("생활용품"), "✅")
    [event] = read_events(path)
    assert event["source"] == "receipt"
    assert event["asked"] == ["amount", "date", "category"]
    assert event["touched"] == ["amount", "category", "date"]


def test_cancel_not_expense_and_duplicate_are_logged(tmp_path):
    h = Harness(tmp_path)
    h.link()
    path = with_usage(h, tmp_path)
    h.press(h.say(sample("card_mcdonalds.txt")), "❌")
    h.say("오늘 저녁 뭐 먹지?")
    h.press(h.say(sample("card_mcdonalds.txt")), "✅")
    h.press(h.press(h.say(sample("card_mcdonalds.txt")), "✅"), "같은 결제예요")
    outcomes = [(e["outcome"], e.get("duplicate_asked")) for e in read_events(path)]
    assert outcomes == [("cancelled", False), ("not_expense", None), ("recorded", False), ("cancelled", True)]


def test_free_text_edit_logs_changed_field(tmp_path):
    h = Harness(tmp_path)
    h.link()
    path = with_usage(h, tmp_path)
    h.press(h.say(sample("card_mcdonalds.txt")), "✏️")
    h.press(h.say("분류는 육아야"), "✅")
    assert read_events(path)[0]["touched"] == ["category"]


def event(at, outcome="recorded", source="card_text", touched=(), seconds=3.0, asked=()):
    return {"at": at, "chat": CHAT, "outcome": outcome, "source": source, "model": "m",
            "extract_seconds": seconds, "touched": list(touched), "asked": list(asked), "duplicate_asked": False}


def test_report_pass_and_pending_judgement():
    events = [event(f"2026-12-{d:02d}T12:00:00") for d in range(1, 10)] + [event("2026-12-10T12:00:00", touched=["category"])]
    report = build_report(events)
    assert "기록 10건 중 그대로 9건 / 고쳐서 1건 → 90%  ✅ 통과" in report
    assert "분류 1건" in report
    assert "10일 중 10일 사용" in report and "4일 남음" in report

    few = build_report(events[:3])
    assert "판단 보류 (기록 3건" in few


def test_report_fail_and_slow_receipt():
    events = [event("2026-12-01T10:00:00", touched=["amount"]) for _ in range(5)] + [
        event("2026-12-01T11:00:00") for _ in range(5)
    ] + [event("2026-12-01T12:00:00", source="receipt", seconds=300)]
    report = build_report(events)
    assert "→ 55%  ❌ 미달" in report
    assert "⚠️ 영수증 사진: 평균 300.0초" in report


def test_report_since_and_empty():
    events = [event("2026-12-01T10:00:00"), event("2026-12-05T10:00:00")]
    assert "기록 1건" in build_report(events, since=datetime(2026, 12, 3).date())
    assert "아직 사용 기록이 없어요" in build_report([])


def test_read_events_skips_broken_lines(tmp_path):
    path = tmp_path / "u.jsonl"
    path.write_text(json.dumps(event("2026-12-01T10:00:00")) + "\n{깨진 줄\n\n", encoding="utf-8")
    assert len(read_events(path)) == 1
