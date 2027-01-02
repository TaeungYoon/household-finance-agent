/**
 * 구글 시트 가계부 규칙 (요구사항 FR-03~05, FR-09, FR-14~15, EX-05~07, §5.1).
 *
 * - 부부가 만든 기존 탭은 절대 수정·삭제하지 않습니다 (FR-04). 필요한 탭만 새로 만듭니다.
 * - 오늘 합계는 매번 시트를 다시 읽어 계산합니다. 부부가 시트를 직접 고쳐도 합계가 맞습니다.
 * - 사용자 입력에서 온 글자는 수식으로 실행되지 않게 처리합니다 (=, +, -, @로 시작하는 값).
 */
import { DEFAULT_CATEGORIES, DEFAULT_INCOME_CATEGORIES, resolveCategories } from "./categories.ts";
import { InvalidSheetUrl, SheetError, type SheetsApi } from "./google.ts";
import type { DailyTotal, LedgerRecord } from "./ledger.ts";
import { INCOME_COLUMNS, LEDGER_COLUMNS, type LedgerRow, ledgerRowValues } from "./models.ts";
import { quote } from "./sheetRange.ts";

export const LEDGER_TAB = "지출내역";
export const ALT_LEDGER_TAB = "같이장부"; // 기존 `지출내역` 탭 형식이 다를 때 대신 쓰는 탭 (FR-05)
export const CATEGORY_TAB = "분류표";
/** 월간 목표 예산이 있는 탭 (B2). 봇은 읽기만 함 */
export const BUDGET_TAB = "설정";
export const CATEGORY_HEADER = "분류";
export const INCOME_TAB = "수입내역"; // 수입 기록 탭 (E1). 처음 수입을 기록할 때 새로 만듦
export const INCOME_CATEGORY_HEADER = "수입 분류"; // 분류표 C열 머리글. D열은 수입의 가계부 분류

/** 기록 탭 모양: 머리글과 분류 드롭다운이 가리키는 분류표 열 */
interface LedgerLayout {
	columns: readonly string[];
	categoryColumn: "A" | "C";
}
const EXPENSE_LAYOUT: LedgerLayout = { columns: LEDGER_COLUMNS, categoryColumn: "A" };
const INCOME_LAYOUT: LedgerLayout = { columns: INCOME_COLUMNS, categoryColumn: "C" };

export class SheetTemplateConflict extends SheetError {}

/** 시트 주소나 ID에서 시트 ID를 뽑습니다 (FR-03). */
export function parseSheetId(urlOrId: string): string {
	const text = (urlOrId ?? "").trim();
	const m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(text);
	if (m) return m[1];
	if (/^[A-Za-z0-9_-]{20,}$/.test(text)) return text;
	throw new InvalidSheetUrl(
		"구글 시트 주소가 아닌 것 같아요. https://docs.google.com/spreadsheets/d/... 주소를 붙여 넣어 주세요",
	);
}

// ── 템플릿 (FR-04, FR-05) ──────────────────────────────────────────
export interface TemplateResult {
	ledgerTab: string;
	createdTabs: string[];
	/** 연결할 때 시트에 있던 탭 이름 (G4: 출력설정이 있는지 보려고) */
	existingTabs: string[];
}

export async function addSheet(
	api: SheetsApi,
	id: string,
	title: string,
	rows: number,
	cols: number,
): Promise<number> {
	await api.batchUpdate(id, [
		{ addSheet: { properties: { title, gridProperties: { rowCount: rows, columnCount: cols } } } },
	]);
	const created = (await api.listSheets(id)).find((s) => s.title === title);
	if (!created) throw new SheetError(`'${title}' 탭을 만들지 못했어요`);
	return created.sheetId;
}

/** 지출내역·수입내역 탭의 날짜·금액·입력시각 표시 형식 (2행부터 끝까지). 여러 번 적용해도 같음 */
function ledgerFormatRequests(sheetId: number): Record<string, unknown>[] {
	const numberFormat = (index: number, type: string, pattern: string) => ({
		repeatCell: {
			range: { sheetId, startRowIndex: 1, startColumnIndex: index, endColumnIndex: index + 1 },
			cell: { userEnteredFormat: { numberFormat: { type, pattern } } },
			fields: "userEnteredFormat.numberFormat",
		},
	});
	return [
		numberFormat(0, "DATE", "yyyy-mm-dd"),
		numberFormat(5, "NUMBER", "#,##0"),
		numberFormat(7, "DATE_TIME", "yyyy-mm-dd hh:mm"),
	];
}

async function setupLedger(
	api: SheetsApi,
	id: string,
	title: string,
	sheetId: number,
	categoryTab: string,
	layout: LedgerLayout = EXPENSE_LAYOUT,
): Promise<void> {
	const { columns, categoryColumn } = layout;
	await api.updateValues(id, `${quote(title)}!A1`, [[...columns]]);
	const col = (index: number) => ({
		sheetId,
		startRowIndex: 1,
		startColumnIndex: index,
		endColumnIndex: index + 1,
	});
	await api.batchUpdate(id, [
		{
			updateSheetProperties: {
				properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
				fields: "gridProperties.frozenRowCount",
			},
		},
		{
			repeatCell: {
				range: {
					sheetId,
					startRowIndex: 0,
					endRowIndex: 1,
					startColumnIndex: 0,
					endColumnIndex: columns.length,
				},
				cell: { userEnteredFormat: { textFormat: { bold: true } } },
				fields: "userEnteredFormat.textFormat.bold",
			},
		},
		...ledgerFormatRequests(sheetId),
		{
			// 분류 열: 분류표 탭 목록에서 고르는 드롭다운. strict=false라 목록에 없는 값은 경고만
			setDataValidation: {
				range: col(4),
				rule: {
					condition: {
						type: "ONE_OF_RANGE",
						values: [
							{ userEnteredValue: `=${quote(categoryTab)}!${categoryColumn}2:${categoryColumn}` },
						],
					},
					strict: false,
					showCustomUi: true,
				},
			},
		},
	]);
}

const headerMatches = (row: string[] | undefined, columns: readonly string[] = LEDGER_COLUMNS) =>
	columns.every((name, i) => (row?.[i] ?? "").trim() === name);

const isBlank = (rows: string[][]) => !rows.some((row) => row.some((cell) => String(cell).trim()));

/**
 * 가계부에 필요한 탭을 준비합니다. 기존 탭은 수정·삭제하지 않습니다.
 * - `분류표` 탭이 없으면 기본 분류로 만듭니다 (A열 지출 분류, C열 수입 분류).
 * - `지출내역` 탭이 없으면 만들고, 비어 있으면 헤더를 씁니다.
 * - `지출내역` 탭에 다른 내용이 있으면 `같이장부` 탭을 따로 만들어 씁니다.
 */
export async function ensureTemplate(
	api: SheetsApi,
	id: string,
	categories: readonly string[] = DEFAULT_CATEGORIES,
): Promise<TemplateResult> {
	const tabs = new Map((await api.listSheets(id)).map((s) => [s.title, s.sheetId]));
	const result: TemplateResult = {
		ledgerTab: LEDGER_TAB,
		createdTabs: [],
		existingTabs: [...tabs.keys()],
	};

	if (!tabs.has(CATEGORY_TAB)) {
		const sheetId = await addSheet(api, id, CATEGORY_TAB, 100, 4);
		await api.updateValues(id, `${quote(CATEGORY_TAB)}!A1`, [
			[CATEGORY_HEADER],
			...categories.map((c) => [c]),
		]);
		await api.updateValues(id, `${quote(CATEGORY_TAB)}!C1`, [
			[INCOME_CATEGORY_HEADER],
			...DEFAULT_INCOME_CATEGORIES.map((c) => [c]),
		]);
		await api.batchUpdate(id, [
			{
				updateSheetProperties: {
					properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
					fields: "gridProperties.frozenRowCount",
				},
			},
		]);
		result.createdTabs.push(CATEGORY_TAB);
	}

	for (const title of [LEDGER_TAB, ALT_LEDGER_TAB]) {
		const sheetId = tabs.get(title);
		if (sheetId === undefined) {
			const created = await addSheet(api, id, title, 1000, LEDGER_COLUMNS.length);
			await setupLedger(api, id, title, created, CATEGORY_TAB);
			result.createdTabs.push(title);
			result.ledgerTab = title;
			return result;
		}
		const top = await api.getValues(id, `${quote(title)}!A1:Z5`);
		if (headerMatches(top[0])) {
			// 같이장부가 만든 탭: 날짜·금액 표시 형식을 다시 적용 (새 줄에 형식이 빠진 경우를 바로잡음)
			await api.batchUpdate(id, ledgerFormatRequests(sheetId));
			result.ledgerTab = title;
			return result;
		}
		if (isBlank(top)) {
			await setupLedger(api, id, title, sheetId, CATEGORY_TAB); // 이름만 있는 빈 탭이면 그 탭에 양식을 씁니다
			result.ledgerTab = title;
			return result;
		}
	}
	throw new SheetTemplateConflict(
		`'${LEDGER_TAB}'과 '${ALT_LEDGER_TAB}' 탭에 이미 다른 내용이 있어서 기록할 곳을 정할 수 없어요. 두 탭 중 하나의 이름을 바꿔 주세요`,
	);
}

/**
 * `수입내역` 탭을 준비합니다 (E1). 처음 수입을 기록할 때 부릅니다.
 * - 없으면 새로 만들고, 이름만 있는 빈 탭이면 양식을 씁니다.
 * - 같이장부가 만든 탭이면 표시 형식만 다시 적용합니다.
 * - 다른 내용이 있는 탭이면 건드리지 않고 SheetTemplateConflict (FR-04).
 * 기존 `분류표`는 고치지 않습니다. C열이 비어 있으면 기본 수입 분류를 씁니다.
 */
export async function ensureIncomeTab(api: SheetsApi, id: string): Promise<string> {
	const sheetId = (await api.listSheets(id)).find((s) => s.title === INCOME_TAB)?.sheetId;
	if (sheetId === undefined) {
		const created = await addSheet(api, id, INCOME_TAB, 1000, INCOME_COLUMNS.length);
		await setupLedger(api, id, INCOME_TAB, created, CATEGORY_TAB, INCOME_LAYOUT);
		return INCOME_TAB;
	}
	const top = await api.getValues(id, `${quote(INCOME_TAB)}!A1:Z5`);
	if (headerMatches(top[0], INCOME_COLUMNS)) {
		await api.batchUpdate(id, ledgerFormatRequests(sheetId));
		return INCOME_TAB;
	}
	if (isBlank(top)) {
		await setupLedger(api, id, INCOME_TAB, sheetId, CATEGORY_TAB, INCOME_LAYOUT);
		return INCOME_TAB;
	}
	throw new SheetTemplateConflict(
		`'${INCOME_TAB}' 탭에 이미 다른 내용이 있어서 수입을 기록할 수 없어요. 탭 이름을 바꿔 주세요`,
	);
}

// ── 읽기·쓰기 ────────────────────────────────────────────────────
/** 사용자 입력 글자가 수식으로 실행되지 않게 앞에 '를 붙입니다. */
export function safeText(value: string | number): string | number {
	return typeof value === "string" && /^[=+\-@]/.test(value) ? `'${value}` : value;
}

/** 구글 시트 날짜 일련번호(1899-12-30부터 센 날수, 예: 46362 = 2026-12-06) → 날짜 */
function serialToDate(serial: number): string {
	return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000)
		.toISOString()
		.slice(0, 10);
}

export function parseDateCell(text: string): string | null {
	// 날짜 칸에 표시 형식이 없으면 일련번호(숫자)로 읽힘 → 날짜로 바꿈 (약 1954~2119년 범위만)
	if (/^\d{5}(\.\d+)?$/.test((text ?? "").trim())) {
		const serial = Number(text);
		if (serial >= 20000 && serial <= 80000) return serialToDate(serial);
	}
	const digits = (text ?? "").match(/\d+/g) ?? [];
	if (digits.length >= 3 && digits[0]?.length === 4) {
		const [y, m, d] = digits.slice(0, 3).map(Number);
		const date = new Date(Date.UTC(y, m - 1, d));
		if (date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d) {
			return date.toISOString().slice(0, 10);
		}
	}
	return null;
}

export function parseAmountCell(text: string): number | null {
	const cleaned = (text ?? "").replace(/[^\d-]/g, "");
	if (!cleaned || cleaned === "-" || !/^-?\d+$/.test(cleaned)) return null;
	return Number(cleaned);
}

/** 읽어 둔 기록으로 한 달(YYYY-MM) 합계와 사람별 합계를 계산 (E1, 이번 달 수입). */
export function monthTotalOf(records: LedgerRecord[], month: string): DailyTotal {
	return periodTotal(records, month, (r) => r.date.startsWith(`${month}-`));
}

function periodTotal(
	records: LedgerRecord[],
	day: string,
	inPeriod: (r: LedgerRecord) => boolean,
): DailyTotal {
	const picked = records.filter(inPeriod);
	const byPayer: Record<string, number> = {};
	for (const r of picked) byPayer[r.payer] = (byPayer[r.payer] ?? 0) + r.amount;
	return {
		day,
		total: picked.reduce((sum, r) => sum + r.amount, 0),
		byPayer,
		count: picked.length,
	};
}

/** 읽어 둔 기록으로 그날의 총지출과 결제자별 합계를 계산 (FR-15). 시트를 다시 읽지 않음 */
export function dailyTotalOf(records: LedgerRecord[], day: string): DailyTotal {
	return periodTotal(records, day, (r) => r.date === day);
}

/** 기록 탭에서 읽은 칸들 → 기록. 날짜·금액을 읽을 수 없는 줄(부부가 직접 쓴 메모 등)은 건너뜁니다. */
export function parseRecords(rows: string[][]): LedgerRecord[] {
	const records: LedgerRecord[] = [];
	rows.slice(1).forEach((raw, i) => {
		const row = [...raw, ...Array(LEDGER_COLUMNS.length).fill("")]
			.slice(0, LEDGER_COLUMNS.length)
			.map(String);
		const date = parseDateCell(row[0]);
		const amount = parseAmountCell(row[5]);
		if (date == null || amount == null) return;
		records.push({
			rowNumber: i + 2,
			date,
			payer: row[1],
			paymentMethod: row[2],
			merchantItems: row[3],
			category: row[4],
			amount,
			evidence: row[6],
			enteredAt: row[7],
			enteredBy: row[8],
		});
	});
	return records;
}

/** 두 열(분류 → 가계부 분류)의 대응표. 첫 줄은 머리글 */
export function parseCategoryMap(values: string[][]): Record<string, string> {
	const map: Record<string, string> = {};
	for (const [a = "", b = ""] of values.slice(1)) {
		if (a.trim() && b.trim()) map[a.trim()] = b.trim();
	}
	return map;
}

export class LedgerSheet {
	constructor(
		private readonly api: SheetsApi,
		readonly spreadsheetId: string,
		readonly ledgerTab: string = LEDGER_TAB,
	) {}

	/** `분류표` 탭의 분류 목록 (비어 있거나 없으면 기본 분류표, FR-09). */
	async categories(): Promise<string[]> {
		return this.readCategories("A", CATEGORY_HEADER, DEFAULT_CATEGORIES);
	}

	/** `분류표` C열의 수입 분류 목록 (비어 있거나 없으면 기본 수입 분류, E1). */
	async incomeCategories(): Promise<string[]> {
		return this.readCategories("C", INCOME_CATEGORY_HEADER, DEFAULT_INCOME_CATEGORIES);
	}

	/** 지출·수입 분류를 한 번에 읽음 (분류표 A:C, E2). 메시지마다 시트 읽기를 한 번으로 */
	async categorySets(): Promise<{ expense: string[]; income: string[] }> {
		let values: string[][];
		try {
			values = await this.api.getValues(this.spreadsheetId, `${quote(CATEGORY_TAB)}!A:C`);
		} catch (error) {
			if (error instanceof SheetError)
				return { expense: [...DEFAULT_CATEGORIES], income: [...DEFAULT_INCOME_CATEGORIES] };
			throw error;
		}
		const column = (index: number, header: string) => {
			const cells = values.map((row) => row[index] ?? "");
			return cells[0]?.trim() === header ? cells.slice(1) : cells;
		};
		return {
			expense: resolveCategories(column(0, CATEGORY_HEADER), DEFAULT_CATEGORIES),
			income: resolveCategories(column(2, INCOME_CATEGORY_HEADER), DEFAULT_INCOME_CATEGORIES),
		};
	}

	/** `분류표` B열(가계부 분류) 대응표: 같이장부 분류 → 출력 가계부 분류 (D1). 없으면 빈 표 */
	async categoryMap(): Promise<Record<string, string>> {
		return this.readCategoryMap("A", "B");
	}

	/** `분류표` D열 대응표: 수입 분류 → 출력 가계부 분류 (E1). 없으면 빈 표 */
	async incomeCategoryMap(): Promise<Record<string, string>> {
		return this.readCategoryMap("C", "D");
	}

	private async readCategories(
		column: string,
		header: string,
		defaults: readonly string[],
	): Promise<string[]> {
		let values: string[][];
		try {
			values = await this.api.getValues(
				this.spreadsheetId,
				`${quote(CATEGORY_TAB)}!${column}:${column}`,
			);
		} catch (error) {
			if (error instanceof SheetError) return [...defaults];
			throw error;
		}
		let cells = values.map((row) => row[0] ?? "");
		if (cells[0]?.trim() === header) cells = cells.slice(1);
		return resolveCategories(cells, defaults);
	}

	private async readCategoryMap(from: string, to: string): Promise<Record<string, string>> {
		let values: string[][];
		try {
			values = await this.api.getValues(this.spreadsheetId, `${quote(CATEGORY_TAB)}!${from}:${to}`);
		} catch (error) {
			if (error instanceof SheetError) return {};
			throw error;
		}
		return parseCategoryMap(values);
	}

	/** 한 줄을 추가하고 추가된 줄 번호를 돌려줍니다 (FR-14). */
	async append(row: LedgerRow): Promise<number> {
		const values = ledgerRowValues(row).map(safeText);
		const updated = await this.api.appendValues(
			this.spreadsheetId,
			`${quote(this.ledgerTab)}!A:I`,
			[values],
		);
		const m = /!A(\d+)/.exec(updated);
		return m ? Number(m[1]) : -1;
	}

	/** 여러 줄을 요청 한 번으로 추가합니다 (B3, 일부만 들어가는 일이 없게). */
	async appendAll(rows: LedgerRow[]): Promise<void> {
		await this.api.appendValues(
			this.spreadsheetId,
			`${quote(this.ledgerTab)}!A:I`,
			rows.map((row) => ledgerRowValues(row).map(safeText)),
		);
	}

	/** 기록 탭의 모든 줄. 날짜·금액을 읽을 수 없는 줄(부부가 직접 쓴 메모 등)은 건너뜁니다. */
	async records(): Promise<LedgerRecord[]> {
		return parseRecords(await this.api.getValues(this.spreadsheetId, this.range));
	}

	/** 기록 탭 전체 범위 (여러 범위를 한 번에 읽을 때, G3-2) */
	get range(): string {
		return `${quote(this.ledgerTab)}!A:I`;
	}

	/** 그날의 총지출과 결제자별 합계 (FR-15). 취소(음수)도 반영됩니다. */
	async dailyTotal(day: string): Promise<DailyTotal> {
		return dailyTotalOf(await this.records(), day);
	}

	/** 같은 날짜·같은 금액의 기존 기록 (EX-06). 중복인지는 사용자가 정합니다. */
	async similar(day: string, amount: number): Promise<LedgerRecord[]> {
		return (await this.records()).filter((r) => r.date === day && r.amount === amount);
	}

	/**
	 * 기록 한 줄을 지웁니다 (EX-05 원래 내역 삭제, F1 기록 삭제).
	 * 읽은 뒤 줄 번호가 밀렸을 수 있으므로(다른 줄을 먼저 지움, 부부가 시트를 고침) 지우기 직전에
	 * 같은 내용의 줄을 다시 찾습니다. 원래 줄 번호에 있으면 그 줄, 아니면 같은 내용의 첫 줄.
	 * 같은 내용이 없으면 지우지 않습니다.
	 */
	async delete(record: LedgerRecord): Promise<void> {
		const { rowNumber: _row, ...content } = record;
		const same = (r: LedgerRecord) => {
			const { rowNumber: _r, ...other } = r;
			return JSON.stringify(other) === JSON.stringify(content);
		};
		const records = await this.records();
		const current =
			records.find((r) => r.rowNumber === record.rowNumber && same(r)) ?? records.find(same);
		if (!current) {
			throw new SheetError("시트 내용이 바뀌어서 지우지 않았어요. 시트에서 직접 확인해 주세요");
		}
		const sheet = (await this.api.listSheets(this.spreadsheetId)).find(
			(s) => s.title === this.ledgerTab,
		);
		if (!sheet)
			throw new SheetError(`시트에 '${this.ledgerTab}' 탭이 없어요. /sheet 로 다시 연결해 주세요`);
		await this.api.batchUpdate(this.spreadsheetId, [
			{
				deleteDimension: {
					range: {
						sheetId: sheet.sheetId,
						dimension: "ROWS",
						startIndex: current.rowNumber - 1,
						endIndex: current.rowNumber,
					},
				},
			},
		]);
	}
}
