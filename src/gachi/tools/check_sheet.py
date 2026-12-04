"""실제 구글 시트 연결 점검 (3단계).

    python -m gachi.tools.check_sheet "https://docs.google.com/spreadsheets/d/.../edit"

하는 일
1. 서비스 계정으로 시트를 엽니다 (공유 확인, EX-07)
2. 템플릿을 준비합니다 (`분류표`·`지출내역` 탭, 기존 탭은 그대로)
3. 테스트 줄 2개(웅이·별이)를 추가하고 오늘 합계·중복 후보를 읽어 봅니다
4. 테스트 줄을 지웁니다 (--keep 을 주면 남겨 둡니다)
"""

import argparse
import sys
from datetime import datetime

from gachi.config import load_settings
from gachi.core.models import ExpenseDraft, LedgerRow
from gachi.core.sheets import LedgerSheet, SheetError, ensure_template, open_spreadsheet


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("sheet", help="구글 시트 주소 또는 ID")
    parser.add_argument("--keep", action="store_true", help="테스트 줄을 지우지 않고 남겨 둠")
    args = parser.parse_args()

    settings = load_settings()
    now = datetime.now(settings.timezone).replace(tzinfo=None)
    today = now.date()

    try:
        spreadsheet = open_spreadsheet(settings.google_service_account_file, args.sheet)
        print(f"✅ 시트 열기: '{spreadsheet.title}'")
        before = [ws.title for ws in spreadsheet.worksheets()]

        result = ensure_template(spreadsheet)
        after = [ws.title for ws in spreadsheet.worksheets()]
        print(f"✅ 템플릿: 기록 탭 '{result.ledger_tab}', 새로 만든 탭 {result.created_tabs or '없음'}")
        print(f"   탭 목록 {before} → {after}")
        assert set(before) <= set(after), "기존 탭이 사라졌어요!"

        sheet = LedgerSheet(spreadsheet, result.ledger_tab)
        print(f"✅ 분류표: {', '.join(sheet.categories())}")

        tests = [
            ("웅이", ExpenseDraft(is_expense=True, date=today, merchant="[테스트] 맥도날드", amount=10000,
                                 payment_method="card", card_issuer="삼성", card_last4="1234", category="외식",
                                 evidence={"amount": "10,000원 일시불"})),
            ("별이", ExpenseDraft(is_expense=True, date=today, merchant="[테스트] 행복마트", items=["딸기"], amount=7800,
                                 payment_method="cash", category="장보기", evidence={"amount": "합계 7,800"})),
        ]
        before_total = sheet.daily_total(today).total
        rows = [sheet.append(LedgerRow.from_draft(d, payer=p, entered_by=p, entered_at=now)) for p, d in tests]
        print(f"✅ 기록: {rows}번째 줄에 테스트 2건 추가")

        total = sheet.daily_total(today)
        print(f"✅ 오늘 합계: {total.total:,}원 (테스트 전 {before_total:,}원) / 결제자별 {total.by_payer}")
        assert total.total - before_total == 17800, "합계가 맞지 않아요"

        similar = sheet.similar(today, 10000)
        print(f"✅ 중복 후보(오늘·10,000원): {[(r.row_number, r.payer, r.merchant_items) for r in similar]}")

        if args.keep:
            print("ℹ️ 테스트 줄을 남겨 두었어요. 시트에서 확인한 뒤 직접 지워 주세요.")
        else:
            for record in sorted((r for r in sheet.records() if r.merchant_items.startswith("[테스트]")),
                                 key=lambda r: r.row_number, reverse=True):
                sheet.delete(record)
            print("✅ 테스트 줄을 지웠어요")
    except SheetError as error:
        print(f"❌ {error}")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
