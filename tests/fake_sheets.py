"""테스트용 가짜 구글 시트 (gspread Spreadsheet/Worksheet 중 쓰는 메서드만 흉내)."""

from typing import Any


def _col_index(letters: str) -> int:
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


class FakeWorksheet:
    def __init__(self, title: str, rows: list[list[Any]] | None = None):
        self.title = title
        self.grid: list[list[str]] = [[str(c) for c in r] for r in (rows or [])]
        self.frozen_rows = 0
        self.formats: dict[str, dict] = {}
        self.validations: list[tuple] = []
        self.appended_with: list[str] = []

    # 읽기
    def get_all_values(self) -> list[list[str]]:
        return [list(r) for r in self.grid]

    def row_values(self, row: int) -> list[str]:
        return list(self.grid[row - 1]) if row <= len(self.grid) else []

    # 쓰기
    def update(self, values=None, range_name="A1", **_):
        start_row = int("".join(ch for ch in range_name if ch.isdigit())) - 1
        start_col = _col_index("".join(ch for ch in range_name if ch.isalpha()))
        for i, row in enumerate(values):
            r = start_row + i
            while len(self.grid) <= r:
                self.grid.append([])
            line = self.grid[r]
            while len(line) < start_col + len(row):
                line.append("")
            for j, v in enumerate(row):
                line[start_col + j] = str(v)

    def append_row(self, values, value_input_option="RAW", **_):
        self.appended_with.append(value_input_option)
        # 실제 시트처럼 USER_ENTERED이면 숫자에 천 단위 표시가 붙은 형태로 보인다고 가정
        shown = [f"{v:,}" if isinstance(v, int) else str(v) for v in values]
        self.grid.append(shown)
        n = len(self.grid)
        return {"updates": {"updatedRange": f"'{self.title}'!A{n}:I{n}"}}

    def delete_rows(self, index: int, end_index: int | None = None):
        del self.grid[index - 1 : (end_index or index)]

    def freeze(self, rows=None, cols=None):
        self.frozen_rows = rows or 0

    def format(self, ranges, fmt, **_):
        self.formats[ranges] = fmt

    def add_validation(self, range, condition_type, values, **kwargs):  # noqa: A002
        self.validations.append((range, condition_type, list(values), kwargs))


class FakeSpreadsheet:
    def __init__(self, *tabs: FakeWorksheet):
        self.tabs = list(tabs)
        self.deleted: list[str] = []

    def worksheets(self) -> list[FakeWorksheet]:
        return list(self.tabs)

    def add_worksheet(self, title: str, rows: int, cols: int, **_) -> FakeWorksheet:
        assert title not in {t.title for t in self.tabs}, f"이미 있는 탭: {title}"
        ws = FakeWorksheet(title)
        self.tabs.append(ws)
        return ws

    def del_worksheet(self, ws):  # 호출되면 안 됨 (기존 탭 삭제 금지)
        self.deleted.append(ws.title)
        raise AssertionError("탭을 삭제하면 안 됩니다")

    def titles(self) -> list[str]:
        return [t.title for t in self.tabs]

    def tab(self, title: str) -> FakeWorksheet:
        return next(t for t in self.tabs if t.title == title)
