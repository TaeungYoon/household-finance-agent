"""사용자에게 보여 줄 한국어 문구 (요구사항 NFR-09: 짧고 친근한 존댓말)."""

from datetime import date

from gachi.core.categories import DEFAULT_CATEGORIES, UNKNOWN_CATEGORY
from gachi.core.models import LEDGER_COLUMNS, ExpenseDraft
from gachi.core.sheets import DailyTotal

UNKNOWN_MARK = "❓"

FIELD_LABELS = {"date": "날짜", "amount": "금액", "category": "분류", "merchant": "가맹점", "time": "시각"}


def won(amount: int) -> str:
    return f"{amount:,}원"


def _day(d: date | None, today: date) -> str:
    if d is None:
        return UNKNOWN_MARK
    return f"{d.month}/{d.day}" if d.year == today.year else d.isoformat()


def confirm_card(draft: ExpenseDraft, payer: str, today: date) -> str:
    """기록 전 확인 카드 (FR-10, FR-12). 모르는 값은 ❓로 보여 줍니다."""
    when = _day(draft.date, today) + (f" {draft.time.strftime('%H:%M')}" if draft.time else "")
    pay_icon = {"card": "💳", "cash": "💵"}.get(draft.payment_method, "💰")
    amount = won(draft.amount) if draft.amount is not None else UNKNOWN_MARK
    if draft.transaction_type == "cancel" and draft.amount is not None:
        amount = f"-{amount} (결제 취소)"
    category = UNKNOWN_MARK if draft.category == UNKNOWN_CATEGORY else draft.category
    place = draft.merchant_items_label() or UNKNOWN_MARK

    lines = [
        "이렇게 기록할까요?",
        f"📅 {when}  👤 {payer}  {pay_icon} {draft.payment_label()}",
        f"🏪 {place}  🏷 {category}  💰 {amount}",
    ]
    evidence = " · ".join(f'"{p}"' for p in dict.fromkeys(draft.evidence.values()))
    if evidence:
        lines.append(f"근거: {evidence}")
    return "\n".join(lines)


def missing_notice(missing: list[str]) -> str:
    names = ", ".join(FIELD_LABELS.get(f, f) for f in missing)
    return f"\n\n{UNKNOWN_MARK} {names}을(를) 잘 모르겠어요. [✏️ 수정]을 눌러 알려 주세요."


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
