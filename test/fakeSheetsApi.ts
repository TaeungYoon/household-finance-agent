/** 테스트용 가짜 Google Sheets API (메모리 안의 표). 실제 API처럼 범위 문자열을 해석합니다. */
import type { SheetsApi } from "../src/core/google.ts";
import { colIndex } from "../src/core/sheetRange.ts";

interface Tab {
	title: string;
	sheetId: number;
	grid: string[][];
}

function parseRange(range: string): {
	title: string;
	startRow: number;
	startCol: number;
	endRow?: number;
	endCol?: number;
} {
	const m = /^'((?:[^']|'')*)'!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(range);
	if (!m) throw new Error(`범위 형식이 달라요: ${range}`);
	return {
		title: m[1].replace(/''/g, "'"),
		startCol: colIndex(m[2]),
		startRow: m[3] ? Number(m[3]) - 1 : 0,
		endCol: m[4] ? colIndex(m[4]) : undefined,
		endRow: m[5] ? Number(m[5]) - 1 : undefined,
	};
}

const READS = new Set(["listSheets", "getValues", "batchGetValues"]);

export class FakeSheetsApi implements SheetsApi {
	tabs: Tab[] = [];
	requests: Record<string, unknown>[] = [];
	appendedWith: (string | number)[][] = [];
	private nextId = 100;
	denied = false;

	constructor(initial: Record<string, (string | number)[][]> = {}) {
		for (const [title, rows] of Object.entries(initial))
			this.tabs.push({ title, sheetId: this.nextId++, grid: rows.map((r) => r.map(String)) });
	}

	tab(title: string): Tab {
		const t = this.tabs.find((x) => x.title === title);
		if (!t) throw new Error(`탭 없음: ${title}`);
		return t;
	}

	titles() {
		return this.tabs.map((t) => t.title);
	}

	private check() {
		if (this.denied) throw new (class extends Error {})("denied");
	}

	/** API 요청 기록 (요청 이름만, 시트 한도 계산·호출 횟수 확인용, G3-2) */
	calls: string[] = [];

	/** 구글 한도 기준 읽기·쓰기 요청 수 */
	get readCalls() {
		return this.calls.filter((c) => READS.has(c)).length;
	}
	get writeCalls() {
		return this.calls.filter((c) => !READS.has(c)).length;
	}

	async listSheets() {
		this.check();
		this.calls.push("listSheets");
		return this.tabs.map((t) => ({ title: t.title, sheetId: t.sheetId }));
	}

	/** 읽은 범위 기록 (호출 횟수 확인용) */
	reads: string[] = [];

	async getValues(_id: string, range: string) {
		this.check();
		this.calls.push("getValues");
		this.reads.push(range);
		return this.read(range);
	}

	async batchGetValues(_id: string, ranges: string[]) {
		this.check();
		this.calls.push("batchGetValues");
		this.reads.push(...ranges);
		return ranges.map((range) => this.read(range)); // 없는 탭이 있으면 실제 API처럼 전체 실패
	}

	private read(range: string): string[][] {
		const r = parseRange(range);
		const t = this.tab(r.title);
		const rows = t.grid.slice(r.startRow, r.endRow === undefined ? undefined : r.endRow + 1);
		const cut = rows.map((row) =>
			row.slice(r.startCol, r.endCol === undefined ? undefined : r.endCol + 1),
		);
		// 실제 API처럼 줄 끝의 빈 칸과 끝쪽 빈 줄은 빼고 돌려줌
		const trimmed = cut.map((row) => {
			const copy = [...row];
			while (copy.length && copy[copy.length - 1] === "") copy.pop();
			return copy;
		});
		while (trimmed.length && trimmed[trimmed.length - 1].length === 0) trimmed.pop();
		return trimmed;
	}

	async updateValues(_id: string, range: string, values: (string | number)[][]) {
		this.calls.push("updateValues");
		this.write(range, values);
	}

	private write(range: string, values: (string | number)[][]) {
		const r = parseRange(range);
		const t = this.tab(r.title);
		values.forEach((row, i) => {
			const target = (t.grid[r.startRow + i] ??= []);
			row.forEach((v, j) => {
				while (target.length < r.startCol + j) target.push("");
				target[r.startCol + j] = String(v);
			});
		});
	}

	async appendValues(_id: string, range: string, values: (string | number)[][]) {
		this.calls.push("appendValues");
		const t = this.tab(parseRange(range).title);
		for (const row of values) {
			this.appendedWith.push(row);
			// USER_ENTERED + 금액 서식(#,##0)처럼 숫자는 천 단위 쉼표로 보인다고 가정
			t.grid.push(row.map((v) => (typeof v === "number" ? v.toLocaleString("en-US") : v)));
		}
		const n = t.grid.length;
		return `'${t.title}'!A${n}:I${n}`;
	}

	valueWrites = 0;

	async batchUpdateValues(_id: string, data: { range: string; values: (string | number)[][] }[]) {
		this.check();
		this.calls.push("batchUpdateValues");
		this.valueWrites++;
		for (const d of data) this.write(d.range, d.values);
	}

	async batchUpdate(_id: string, requests: Record<string, unknown>[]) {
		this.calls.push("batchUpdate");
		for (const req of requests) {
			this.requests.push(req);
			if ("sortRange" in req) {
				// 실제 시트처럼: 범위 안의 줄을 정렬 열 기준 오름차순, 빈 칸은 맨 아래
				const { range, sortSpecs } = req.sortRange as {
					range: {
						sheetId: number;
						startRowIndex: number;
						endRowIndex: number;
						startColumnIndex: number;
						endColumnIndex: number;
					};
					sortSpecs: { dimensionIndex: number }[];
				};
				const t = this.tabs.find((x) => x.sheetId === range.sheetId)!;
				const {
					startRowIndex: r0,
					endRowIndex: r1,
					startColumnIndex: c0,
					endColumnIndex: c1,
				} = range;
				const key = sortSpecs[0].dimensionIndex;
				const rows = [];
				for (let r = r0; r < r1; r++) {
					const row = (t.grid[r] ??= []);
					while (row.length < c1) row.push("");
					rows.push(row.slice(c0, c1));
				}
				rows.sort((a, b) => {
					const x = a[key - c0] ?? "";
					const y = b[key - c0] ?? "";
					if (!x || !y) return x ? -1 : y ? 1 : 0;
					return x.localeCompare(y);
				});
				rows.forEach((cells, i) => t.grid[r0 + i].splice(c0, c1 - c0, ...cells));
			}
			if ("addSheet" in req) {
				const title = (req.addSheet as { properties: { title: string } }).properties.title;
				if (this.tabs.some((t) => t.title === title)) throw new Error(`이미 있는 탭: ${title}`);
				this.tabs.push({ title, sheetId: this.nextId++, grid: [] });
			}
			if ("duplicateSheet" in req) {
				const { sourceSheetId, newSheetName } = req.duplicateSheet as {
					sourceSheetId: number;
					newSheetName: string;
				};
				if (this.tabs.some((t) => t.title === newSheetName))
					throw new Error(`이미 있는 탭: ${newSheetName}`);
				const source = this.tabs.find((t) => t.sheetId === sourceSheetId)!;
				this.tabs.push({
					title: newSheetName,
					sheetId: this.nextId++,
					grid: source.grid.map((r) => [...r]),
				});
			}
			if ("deleteSheet" in req) {
				// 지워도 되는 탭은 명세서 비교가 만든 임시 탭뿐 (B3)
				const { sheetId } = req.deleteSheet as { sheetId: number };
				if (this.tabs.find((t) => t.sheetId === sheetId)?.title !== "명세서 확인")
					throw new Error("탭을 삭제하면 안 됩니다");
				this.tabs = this.tabs.filter((t) => t.sheetId !== sheetId);
			}
			if ("deleteDimension" in req) {
				const { range } = req.deleteDimension as {
					range: { sheetId: number; startIndex: number; endIndex: number };
				};
				const t = this.tabs.find((x) => x.sheetId === range.sheetId)!;
				t.grid.splice(range.startIndex, range.endIndex - range.startIndex);
			}
		}
	}
}
