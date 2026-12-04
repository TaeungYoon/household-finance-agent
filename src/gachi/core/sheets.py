"""구글 시트 가계부 연동 (요구사항 FR-03~05, FR-09, FR-14~15, EX-06, EX-07, §5.1).

원칙
- 부부가 만든 기존 탭은 절대 수정·삭제하지 않습니다 (FR-04). 필요한 탭만 새로 만듭니다.
- 오늘 합계는 매번 시트를 다시 읽어 계산합니다. 부부가 시트를 직접 고쳐도 합계가 맞습니다.
- 사용자 입력에서 온 글자는 수식으로 실행되지 않게 처리합니다 (=, +, -, @로 시작하는 값).

gspread의 Spreadsheet/Worksheet 중 몇 가지 메서드만 사용하므로, 테스트에서는 가짜 객체로 바꿔 끼웁니다.
"""

import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any

from gachi.core.categories import DEFAULT_CATEGORIES, resolve_categories
from gachi.core.models import LEDGER_COLUMNS, LedgerRow

LEDGER_TAB = "지출내역"
ALT_LEDGER_TAB = "같이장부"  # 기존 `지출내역` 탭의 형식이 다를 때 대신 쓰는 탭 (FR-05)
CATEGORY_TAB = "분류표"
CATEGORY_HEADER = "분류"

_SHEET_ID = re.compile(r"/spreadsheets/d/([A-Za-z0-9_-]{20,})")
_BARE_ID = re.compile(r"[A-Za-z0-9_-]{20,}")
_FORMULA_START = ("=", "+", "-", "@")


# ── 오류 ─────────────────────────────────────────────────────────
class SheetError(Exception):
    """시트 작업 실패. 메시지는 사용자에게 그대로 보여 줄 수 있는 한국어입니다."""


class InvalidSheetUrl(SheetError):
    pass


class SheetAccessDenied(SheetError):
    """공유가 안 되어 있거나 없는 시트 (EX-07)."""


class SheetTemplateConflict(SheetError):
    """`지출내역`과 `같이장부` 탭이 모두 다른 형식이라 기록할 곳을 정할 수 없음."""


# ── 시트 주소·키 ──────────────────────────────────────────────────
def parse_sheet_id(url_or_id: str) -> str:
    """시트 주소나 ID에서 시트 ID를 뽑습니다."""
    text = (url_or_id or "").strip()
    match = _SHEET_ID.search(text)
    if match:
        return match.group(1)
    if _BARE_ID.fullmatch(text):
        return text
    raise InvalidSheetUrl("구글 시트 주소가 아닌 것 같아요. https://docs.google.com/spreadsheets/d/... 주소를 붙여 넣어 주세요")


def service_account_email(key_file: Path) -> str:
    """키 파일에서 서비스 계정 이메일(공유 안내용)을 읽습니다. 비밀 값은 읽지 않습니다."""
    try:
        return json.loads(Path(key_file).read_text(encoding="utf-8"))["client_email"]
    except (OSError, ValueError, KeyError) as error:
        raise SheetError("구글 서비스 계정 키 파일을 읽을 수 없어요 (docs/setup.md 2-4)") from error


def open_spreadsheet(key_file: Path, url_or_id: str) -> Any:
    """서비스 계정으로 시트를 엽니다. 실패하면 SheetError 계열을 냅니다."""
    import gspread  # 테스트에서는 이 함수를 쓰지 않으므로 여기서 가져옵니다

    sheet_id = parse_sheet_id(url_or_id)
    email = service_account_email(key_file)
    try:
        client = gspread.service_account(filename=str(key_file))
        return client.open_by_key(sheet_id)
    except gspread.exceptions.SpreadsheetNotFound as error:
        raise SheetAccessDenied(_share_hint(email)) from error
    except gspread.exceptions.APIError as error:
        status = getattr(getattr(error, "response", None), "status_code", None)
        if status in (403, 404):
            raise SheetAccessDenied(_share_hint(email)) from error
        raise SheetError(f"구글 시트 오류가 났어요 ({status}). 잠시 후 다시 시도해 주세요") from error


def _share_hint(email: str) -> str:
    return f"시트를 열 수 없어요. 시트의 [공유]에서 {email} 을(를) '편집자'로 추가했는지 확인해 주세요"


# ── 템플릿 (FR-04, FR-05) ──────────────────────────────────────────
@dataclass
class TemplateResult:
    ledger_tab: str
    created_tabs: list[str] = field(default_factory=list)


def ensure_template(spreadsheet: Any, categories: tuple[str, ...] = DEFAULT_CATEGORIES) -> TemplateResult:
    """가계부에 필요한 탭을 준비합니다. 기존 탭은 수정·삭제하지 않습니다.

    - `분류표` 탭이 없으면 기본 분류로 만듭니다. 있으면 그대로 둡니다.
    - `지출내역` 탭이 없으면 만들고, 비어 있으면 헤더를 씁니다.
    - `지출내역` 탭에 다른 내용이 있으면 `같이장부` 탭을 따로 만들어 씁니다.
    """
    tabs = {ws.title: ws for ws in spreadsheet.worksheets()}
    result = TemplateResult(ledger_tab=LEDGER_TAB)

    if CATEGORY_TAB not in tabs:
        ws = spreadsheet.add_worksheet(title=CATEGORY_TAB, rows=100, cols=1)
        ws.update(values=[[CATEGORY_HEADER], *[[c] for c in categories]], range_name="A1")
        ws.freeze(rows=1)
        result.created_tabs.append(CATEGORY_TAB)

    for title in (LEDGER_TAB, ALT_LEDGER_TAB):
        ws = tabs.get(title)
        if ws is None:
            ws = spreadsheet.add_worksheet(title=title, rows=1000, cols=len(LEDGER_COLUMNS))
            _setup_ledger(ws)
            result.created_tabs.append(title)
            result.ledger_tab = title
            return result
        if _header_matches(ws):
            result.ledger_tab = title
            return result
        if not any(any(cell.strip() for cell in row) for row in ws.get_all_values()):
            _setup_ledger(ws)  # 이름만 있는 빈 탭이면 그 탭에 양식을 씁니다
            result.ledger_tab = title
            return result
    raise SheetTemplateConflict(
        f"'{LEDGER_TAB}'과 '{ALT_LEDGER_TAB}' 탭에 이미 다른 내용이 있어서 기록할 곳을 정할 수 없어요. "
        "두 탭 중 하나의 이름을 바꿔 주세요"
    )


def _header_matches(ws: Any) -> bool:
    return [c.strip() for c in ws.row_values(1)[: len(LEDGER_COLUMNS)]] == list(LEDGER_COLUMNS)


def _setup_ledger(ws: Any) -> None:
    ws.update(values=[list(LEDGER_COLUMNS)], range_name="A1")
    ws.freeze(rows=1)
    ws.format("A1:I1", {"textFormat": {"bold": True}})
    ws.format("A2:A", {"numberFormat": {"type": "DATE", "pattern": "yyyy-mm-dd"}})
    ws.format("F2:F", {"numberFormat": {"type": "NUMBER", "pattern": "#,##0"}})
    ws.format("H2:H", {"numberFormat": {"type": "DATE_TIME", "pattern": "yyyy-mm-dd hh:mm"}})
    from gspread.utils import ValidationConditionType

    # 분류 열: 분류표 탭 목록에서 고르는 드롭다운. strict=False라 목록에 없는 값은 경고만 표시
    ws.add_validation("E2:E", ValidationConditionType.one_of_range, [f"={CATEGORY_TAB}!A2:A"], strict=False, showCustomUi=True)


# ── 읽기·쓰기 ────────────────────────────────────────────────────
@dataclass(frozen=True)
class LedgerRecord:
    """시트에서 읽은 한 줄."""

    row_number: int
    date: date
    payer: str
    payment_method: str
    merchant_items: str
    category: str
    amount: int
    evidence: str
    entered_at: str
    entered_by: str


@dataclass(frozen=True)
class DailyTotal:
    day: date
    total: int
    by_payer: dict[str, int]
    count: int


def _safe_text(value: str | int) -> str | int:
    """사용자 입력 글자가 수식으로 실행되지 않게 앞에 '를 붙입니다."""
    if isinstance(value, str) and value.startswith(_FORMULA_START):
        return "'" + value
    return value


def _parse_date(text: str) -> date | None:
    digits = re.findall(r"\d+", text or "")
    if len(digits) >= 3 and len(digits[0]) == 4:
        try:
            return date(int(digits[0]), int(digits[1]), int(digits[2]))
        except ValueError:
            return None
    return None


def _parse_amount(text: str) -> int | None:
    cleaned = re.sub(r"[^\d-]", "", text or "")
    if not cleaned or cleaned == "-":
        return None
    try:
        return int(cleaned)
    except ValueError:
        return None


class LedgerSheet:
    def __init__(self, spreadsheet: Any, ledger_tab: str = LEDGER_TAB):
        self.spreadsheet = spreadsheet
        self.ledger_tab = ledger_tab

    def _ws(self, title: str) -> Any:
        for ws in self.spreadsheet.worksheets():
            if ws.title == title:
                return ws
        raise SheetError(f"시트에 '{title}' 탭이 없어요. /sheet 로 다시 연결해 주세요")

    def categories(self) -> list[str]:
        """`분류표` 탭의 분류 목록 (비어 있으면 기본 분류표, FR-09)."""
        try:
            values = self._ws(CATEGORY_TAB).get_all_values()
        except SheetError:
            return list(DEFAULT_CATEGORIES)
        cells = [row[0] if row else "" for row in values]
        if cells and cells[0].strip() == CATEGORY_HEADER:
            cells = cells[1:]
        return resolve_categories(cells)

    def append(self, row: LedgerRow) -> int:
        """한 줄을 추가하고 추가된 줄 번호를 돌려줍니다 (FR-14)."""
        values = [_safe_text(v) for v in row.to_row()]
        response = self._ws(self.ledger_tab).append_row(values, value_input_option="USER_ENTERED")
        updated = (response or {}).get("updates", {}).get("updatedRange", "")
        match = re.search(r"!A(\d+)", updated)
        return int(match.group(1)) if match else -1

    def records(self) -> list[LedgerRecord]:
        """기록 탭의 모든 줄. 날짜·금액을 읽을 수 없는 줄(부부가 직접 쓴 메모 등)은 건너뜁니다."""
        rows = self._ws(self.ledger_tab).get_all_values()
        records: list[LedgerRecord] = []
        for number, row in enumerate(rows[1:], start=2):
            row = (row + [""] * len(LEDGER_COLUMNS))[: len(LEDGER_COLUMNS)]
            day, amount = _parse_date(row[0]), _parse_amount(row[5])
            if day is None or amount is None:
                continue
            records.append(
                LedgerRecord(number, day, row[1], row[2], row[3], row[4], amount, row[6], row[7], row[8])
            )
        return records

    def daily_total(self, day: date) -> DailyTotal:
        """그날의 총지출과 결제자별 합계 (FR-15). 취소(음수)도 반영됩니다."""
        todays = [r for r in self.records() if r.date == day]
        by_payer: dict[str, int] = {}
        for r in todays:
            by_payer[r.payer] = by_payer.get(r.payer, 0) + r.amount
        return DailyTotal(day, sum(r.amount for r in todays), by_payer, len(todays))

    def similar(self, day: date, amount: int) -> list[LedgerRecord]:
        """같은 날짜·같은 금액의 기존 기록 (EX-06). 중복인지는 사용자가 정합니다."""
        return [r for r in self.records() if r.date == day and r.amount == amount]

    def delete(self, record: LedgerRecord) -> None:
        """기록 한 줄을 지웁니다 (EX-05 원래 내역 삭제).

        읽은 뒤 부부가 시트를 고쳐 줄 번호가 밀렸을 수 있으므로, 지우기 직전에 같은 내용인지 확인합니다.
        """
        current = {r.row_number: r for r in self.records()}.get(record.row_number)
        if current != record:
            raise SheetError("시트 내용이 바뀌어서 지우지 않았어요. 시트에서 직접 확인해 주세요")
        self._ws(self.ledger_tab).delete_rows(record.row_number)


def format_entered_at(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%d %H:%M")
