"""사용자에게 보여 줄 한국어 문구 (요구사항 NFR-09: 짧고 친근한 존댓말)."""

from datetime import date

from gachi.core.answers import amount_matches_evidence
from gachi.core.categories import DEFAULT_CATEGORIES, UNKNOWN_CATEGORY
from gachi.core.models import LEDGER_COLUMNS, ExpenseDraft
from gachi.core.sheets import DailyTotal, LedgerRecord

UNKNOWN_MARK = "❓"


def won(amount: int) -> str:
    return f"{amount:,}원"


def short_day(d: date | None, today: date) -> str:
    if d is None:
        return UNKNOWN_MARK
    return f"{d.month}/{d.day}" if d.year == today.year else d.isoformat()


def summary(draft: ExpenseDraft, payer: str, today: date) -> str:
    """초안 요약 2~3줄. 모르는 값은 ❓로 보여 줍니다 (FR-10)."""
    when = short_day(draft.date, today) + (f" {draft.time.strftime('%H:%M')}" if draft.time else "")
    pay_icon = {"card": "💳", "cash": "💵"}.get(draft.payment_method, "💰")
    amount = won(draft.amount) if draft.amount is not None else UNKNOWN_MARK
    if draft.transaction_type == "cancel" and draft.amount is not None:
        amount = f"-{amount} (결제 취소)"
    category = UNKNOWN_MARK if draft.category == UNKNOWN_CATEGORY else draft.category
    place = draft.merchant_items_label() or UNKNOWN_MARK

    lines = [
        f"📅 {when}  👤 {payer}  {pay_icon} {draft.payment_label()}",
        f"🏪 {place}  🏷 {category}  💰 {amount}",
    ]
    evidence = " · ".join(f'"{p}"' for p in dict.fromkeys(draft.evidence.values()))
    if evidence:
        lines.append(f"근거: {evidence}")
    return "\n".join(lines)


def confirm_card(draft: ExpenseDraft, payer: str, today: date) -> str:
    """기록 전 확인 카드 (FR-12) + 날짜 확인(EX-04)·금액 확인(EX-11) 안내."""
    text = "이렇게 기록할까요?\n" + summary(draft, payer, today)
    if draft.date is not None and draft.date != today:
        text += f"\n📌 오늘이 아닌 {short_day(draft.date, today)} 지출이에요."
    if not amount_matches_evidence(draft.amount, draft.evidence.get("amount")):
        text += "\n⚠️ 금액이 근거 문구의 숫자와 달라요. 금액을 한 번 더 확인해 주세요."
    return text


def ask_field(field: str, draft: ExpenseDraft, payer: str, today: date) -> str:
    """빠진 값 하나만 묻습니다 (EX-02, EX-03)."""
    question = {
        "amount": "금액을 못 읽었어요. 얼마였나요? (예: 12,000)",
        "date": "날짜를 못 읽었어요. 언제 쓴 돈인가요? (예: 오늘, 어제, 11/29)",
        "category": "품목(분류)을 잘 모르겠어요. 무엇을 구매하셨나요?\n아래에서 고르거나 직접 입력해 주세요. (예: 아이 실내화)",
    }[field]
    return summary(draft, payer, today) + "\n\n" + question


def retry_field(field: str) -> str:
    return {
        "amount": "금액을 알아듣지 못했어요. 숫자로 알려 주세요. (예: 12,000)",
        "date": "날짜를 알아듣지 못했어요. 오늘·어제 또는 11/29처럼 알려 주세요. (미래 날짜는 안 돼요)",
        "category": "어떤 분류인지 모르겠어요. 아래 버튼에서 골라 주세요.",
    }[field]


def duplicate_question(records: list[LedgerRecord], today: date) -> str:
    """같은 날짜·같은 금액 기록이 있을 때 (EX-06). 판단은 사용자가 합니다."""
    lines = ["⚠️ 이미 기록된 이 내역과 같은 결제인가요?"]
    for r in records[:3]:
        at = r.entered_at[-5:] if len(r.entered_at) >= 5 else r.entered_at
        lines.append(f"• {short_day(r.date, today)} {r.merchant_items} {won(r.amount)} · {r.entered_by} 기록({at})")
    return "\n".join(lines)


def cancel_question(draft: ExpenseDraft, payer: str, today: date, target: LedgerRecord | None) -> str:
    """승인취소·환불 문자 (EX-05)."""
    text = "결제 취소 문자예요.\n" + summary(draft, payer, today)
    if target:
        text += f"\n\n원래 결제 기록: {short_day(target.date, today)} {target.merchant_items} {won(target.amount)} ({target.row_number}번째 줄)\n어떻게 할까요?"
    else:
        text += "\n\n원래 결제 기록은 찾지 못했어요. 마이너스 금액으로 기록할까요?"
    return text


def daily_total_text(total: DailyTotal, payers: list[str]) -> str:
    """오늘 총지출 (FR-15). 등록된 결제자는 0원이어도 보여 줍니다."""
    names = list(dict.fromkeys([*payers, *total.by_payer]))
    detail = " / ".join(f"{name} {total.by_payer.get(name, 0):,}" for name in names)
    return f"오늘 총지출: {won(total.total)} ({detail})"


# ── 온보딩 (FR-01~03) ──────────────────────────────────────────────
WELCOME = "안녕하세요, 같이장부예요 👋\n지금 쓰고 있는 구글 시트 가계부가 있나요?"


def template_preview() -> str:
    return (
        "이런 가계부를 만들어 드릴게요.\n"
        f"• 지출내역 탭: {' | '.join(LEDGER_COLUMNS[:7])}\n"
        f"• 분류표 탭: {', '.join(DEFAULT_CATEGORIES)} (직접 수정 가능)"
    )


def share_steps(service_email: str, new_sheet: bool) -> str:
    first = "1) sheets.new 에서 빈 시트를 만들어 주세요\n" if new_sheet else "1) 가계부 시트를 열어 주세요\n"
    return (
        f"{first}"
        f"2) [공유] → {service_email} 을(를) '편집자'로 추가해 주세요\n"
        "3) 시트 주소를 여기에 붙여 넣어 주세요"
    )


def linked_text(ledger_tab: str, created_tabs: list[str]) -> str:
    text = "✅ 가계부 준비 완료! 이제 결제 문자나 영수증 사진을 보내주세요."
    if ledger_tab != "지출내역":
        text += f"\n(기존 '지출내역' 탭은 그대로 두고 '{ledger_tab}' 탭에 기록할게요)"
    return text


NOT_EXPENSE = "지출 내역이 아닌 것 같아요. 결제 문자나 영수증 사진을 보내주세요 🙂"
LLM_FAILED = "지금 처리하지 못했어요. 잠시 후 다시 보내주세요."
EXPIRED = "만료된 요청이에요. 다시 보내주세요."
ASK_CORRECTION = "고칠 내용을 알려 주세요. 예: '분류는 육아야', '금액은 12,000원', '날짜는 11/29'"
CANCELLED = "기록하지 않았어요."
INVALID_IMAGE = "사진을 읽을 수 없어요. 다른 사진으로 다시 보내주세요."
QUEUED = "⏳ 앞의 내역을 읽고 있어요. 순서대로 처리할게요."
READING_RECEIPT = "🧾 영수증 읽는 중이에요… (1~3분쯤 걸려요)"
