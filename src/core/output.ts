/**
 * 출력 변환 (D1단계): `지출내역`(입력 데이터) → 부부가 보는 가계부 탭(예: `일일 가계부`).
 *
 * - 변환 규칙은 코드가 아니라 시트의 `출력설정` 탭에 둡니다. 출력 형식이 바뀌면 그 탭만 고치면 됩니다.
 * - `출력설정` 탭이 없으면 아무것도 하지 않습니다 (지출내역에만 기록).
 * - 출력 탭에서는 같이장부가 쓴 줄(표시 열이 표시 글자로 시작)만 지출내역 기준으로 다시 씁니다.
 *   부부가 직접 쓴 줄(수입 등)은 한 칸도 쓰지 않습니다.
 * - 분류는 `분류표` B열(가계부 분류) 대응표로 바꿉니다.
 */
import { SheetError, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { type LedgerSheet, safeText } from "./sheets.ts";

export const OUTPUT_CONFIG_TAB = "출력설정";

export class OutputConfigError extends SheetError {}

export interface OutputConfig {
	tab: string;
	markColumn: string;
	markText: string;
	fallbackCategory: string;
	columns: { header: string; template: string }[];
	payerMap: Record<string, string>;
	paymentRules: { contains: string; payer: string; value: string }[];
}

/** 운영 시트에 처음 만들 `출력설정` 기본값 (지금의 `일일 가계부` 형식 기준) */
export const DEFAULT_OUTPUT_CONFIG_ROWS: string[][] = [
	["[기본]"],
	["출력 탭", "일일 가계부"],
	["표시 열", "메모"],
	["표시 글자", "같이장부"],
	["대응 없는 분류", "기타 지출"],
	[],
	["[열 대응]"],
	["출력 머리글", "넣을 값"],
	["날짜", "{날짜}"],
	["구분", "지출"],
	["사용자", "{결제자}"],
	["카테고리", "{분류}"],
	["내역", "{가맹점/품목}"],
	["결제수단", "{결제수단}"],
	["금액", "{금액}"],
	["메모", "같이장부"],
	[],
	["[사용자 대응]"],
	["결제자", "출력 값"],
	["웅이", "남편"],
	["별이", "아내"],
	[],
	["[결제수단 대응]"],
	["포함 글자", "결제자", "출력 값"],
	["현금", "", "현금"],
	["카드", "웅이", "남편카드"],
	["카드", "별이", "아내카드"],
];

const SECTION_HEADERS = new Set(["출력 머리글", "결제자", "포함 글자"]);

/** `출력설정` 탭의 값 → 설정. 빠진 항목이 있으면 OutputConfigError */
export function parseOutputConfig(values: string[][]): OutputConfig {
	const config: OutputConfig = {
		tab: "",
		markColumn: "",
		markText: "",
		fallbackCategory: "",
		columns: [],
		payerMap: {},
		paymentRules: [],
	};
	let section = "";
	for (const raw of values) {
		const [a = "", b = "", c = ""] = raw.map((v) => String(v ?? "").trim());
		const m = /^\[(.+)\]$/.exec(a);
		if (m) {
			section = m[1].trim();
			continue;
		}
		if (!a || SECTION_HEADERS.has(a)) continue;
		if (section === "기본") {
			if (a === "출력 탭") config.tab = b;
			else if (a === "표시 열") config.markColumn = b;
			else if (a === "표시 글자") config.markText = b;
			else if (a === "대응 없는 분류") config.fallbackCategory = b;
		} else if (section === "열 대응") config.columns.push({ header: a, template: b });
		else if (section === "사용자 대응") {
			if (b) config.payerMap[a] = b;
		} else if (section === "결제수단 대응") {
			if (c) config.paymentRules.push({ contains: a, payer: b, value: c });
		}
	}
	const where = `'${OUTPUT_CONFIG_TAB}' 탭`;
	if (!config.tab) throw new OutputConfigError(`${where}에 '출력 탭'이 비어 있어요`);
	if (!config.columns.length) throw new OutputConfigError(`${where}의 [열 대응]이 비어 있어요`);
	if (!config.markColumn || !config.markText)
		throw new OutputConfigError(`${where}에 '표시 열'과 '표시 글자'를 적어 주세요`);
	const marker = config.columns.find((c) => c.header === config.markColumn);
	if (!marker?.template.startsWith(config.markText))
		throw new OutputConfigError(
			`${where}: [열 대응]의 '${config.markColumn}' 값이 '${config.markText}'로 시작해야 같이장부 줄을 알아볼 수 있어요`,
		);
	return config;
}

/** 지출내역 기록 한 줄 → 출력 칸 값들 ([열 대응] 순서) */
export function toOutputRow(
	record: LedgerRecord,
	config: OutputConfig,
	categoryMap: Record<string, string>,
): (string | number)[] {
	const rule = config.paymentRules.find(
		(r) => record.paymentMethod.includes(r.contains) && (!r.payer || r.payer === record.payer),
	);
	const fields: Record<string, string | number> = {
		날짜: record.date,
		결제자: config.payerMap[record.payer] ?? record.payer,
		결제수단: rule ? rule.value : record.paymentMethod,
		"가맹점/품목": record.merchantItems,
		분류: categoryMap[record.category] || config.fallbackCategory || record.category,
		금액: record.amount,
		원문: record.evidence,
		입력시각: record.enteredAt,
		입력자: record.enteredBy,
	};
	return config.columns.map(({ template }) => {
		const whole = /^\{([^}]+)\}$/.exec(template);
		if (whole && whole[1] in fields) return safeText(fields[whole[1]]); // 금액은 숫자 그대로
		return safeText(
			template.replace(/\{([^}]+)\}/g, (all, name: string) =>
				name in fields ? String(fields[name]) : all,
			),
		);
	});
}

export interface CellWrite {
	row: number; // 0부터
	col: number; // 0부터
	value: string | number;
}

export interface SyncPlan {
	writes: CellWrite[];
	written: number;
	cleared: number;
	/** 정렬할 범위 (0부터, end는 포함 안 함) */
	sort: { startRow: number; endRow: number; startCol: number; endCol: number; dateCol: number };
}

/**
 * 출력 탭 값과 있어야 할 줄들 → 쓸 칸 목록 (순수 함수).
 * 같이장부 줄 자리와 빈 줄 자리에 위에서부터 채우고, 남는 같이장부 줄은 대응된 열만 비웁니다.
 */
export function planSync(
	table: string[][],
	desired: (string | number)[][],
	config: OutputConfig,
): SyncPlan {
	const headers = config.columns.map((c) => c.header);
	const headerRow = table.findIndex((row) =>
		headers.every((h) => row.some((cell) => String(cell ?? "").trim() === h)),
	);
	if (headerRow < 0)
		throw new OutputConfigError(
			`'${config.tab}' 탭에서 머리글(${headers.join(", ")})이 모두 있는 줄을 찾지 못했어요`,
		);
	const cols = headers.map((h) => table[headerRow].findIndex((c) => String(c ?? "").trim() === h));
	const markCol = cols[headers.indexOf(config.markColumn)];
	const dateCol = cols[headers.indexOf("날짜")] ?? cols[0];

	const cell = (r: number, c: number) => String(table[r]?.[c] ?? "").trim();
	const agentRows: number[] = [];
	const slots: number[] = [];
	for (let r = headerRow + 1; r < table.length; r++) {
		if (cell(r, markCol).startsWith(config.markText)) {
			agentRows.push(r);
			slots.push(r);
		} else if (cols.every((c) => cell(r, c) === "")) slots.push(r);
	}
	let next = Math.max(table.length, headerRow + 1);
	while (slots.length < desired.length) slots.push(next++);

	const writes: CellWrite[] = [];
	desired.forEach((values, i) => {
		cols.forEach((col, j) => writes.push({ row: slots[i], col, value: values[j] }));
	});
	const used = new Set(slots.slice(0, desired.length));
	const leftovers = agentRows.filter((r) => !used.has(r));
	for (const r of leftovers) for (const col of cols) writes.push({ row: r, col, value: "" });

	const lastRow = Math.max(table.length, ...writes.map((w) => w.row + 1));
	return {
		writes,
		written: desired.length,
		cleared: leftovers.length,
		sort: {
			startRow: headerRow + 1,
			endRow: lastRow,
			startCol: Math.min(...cols),
			endCol: Math.max(...cols) + 1,
			dateCol,
		},
	};
}

const colLetters = (index: number) => {
	let n = index + 1;
	let s = "";
	while (n > 0) {
		const r = (n - 1) % 26;
		s = String.fromCharCode(65 + r) + s;
		n = Math.floor((n - 1) / 26);
	}
	return s;
};
const quote = (title: string) => `'${title.replace(/'/g, "''")}'`;

/** 같은 줄에서 이어진 칸들을 한 범위로 묶음 */
function toRanges(tab: string, writes: CellWrite[]) {
	const sorted = [...writes].sort((a, b) => a.row - b.row || a.col - b.col);
	const data: { range: string; values: (string | number)[][] }[] = [];
	let run: CellWrite[] = [];
	const flush = () => {
		if (!run.length) return;
		const r = run[0].row + 1;
		data.push({
			range: `${quote(tab)}!${colLetters(run[0].col)}${r}:${colLetters(run.at(-1)!.col)}${r}`,
			values: [run.map((w) => w.value)],
		});
		run = [];
	};
	for (const w of sorted) {
		const last = run.at(-1);
		if (last && (last.row !== w.row || last.col + 1 !== w.col)) flush();
		run.push(w);
	}
	flush();
	return data;
}

export interface SyncResult {
	tab: string;
	written: number;
	cleared: number;
}

export class OutputSheet {
	constructor(
		private readonly api: SheetsApi,
		private readonly spreadsheetId: string,
		private readonly ledger: LedgerSheet,
	) {}

	/**
	 * 출력 탭을 지출내역 기준으로 다시 씁니다. `출력설정` 탭이 없으면 null (아무것도 안 함).
	 * records: 방금 읽은 지출내역 기록이 있으면 넘겨서 다시 읽지 않게 함
	 */
	async sync(records?: LedgerRecord[]): Promise<SyncResult | null> {
		const sheets = await this.api.listSheets(this.spreadsheetId);
		if (!sheets.some((s) => s.title === OUTPUT_CONFIG_TAB)) return null;
		const config = parseOutputConfig(
			await this.api.getValues(this.spreadsheetId, `${quote(OUTPUT_CONFIG_TAB)}!A1:C`),
		);
		const target = sheets.find((s) => s.title === config.tab);
		if (!target)
			throw new OutputConfigError(
				`시트에 '${config.tab}' 탭이 없어요 ('${OUTPUT_CONFIG_TAB}' 확인)`,
			);

		const [categoryMap, ledgerRecords, table] = await Promise.all([
			this.ledger.categoryMap(),
			records ?? this.ledger.records(),
			this.api.getValues(this.spreadsheetId, `${quote(config.tab)}!A1:ZZ`),
		]);
		const ordered = [...ledgerRecords].sort(
			(a, b) => a.date.localeCompare(b.date) || a.rowNumber - b.rowNumber,
		);
		const plan = planSync(
			table,
			ordered.map((r) => toOutputRow(r, config, categoryMap)),
			config,
		);
		if (plan.writes.length) {
			await this.api.batchUpdateValues(this.spreadsheetId, toRanges(config.tab, plan.writes));
			const { startRow, endRow, startCol, endCol, dateCol } = plan.sort;
			await this.api.batchUpdate(this.spreadsheetId, [
				{
					sortRange: {
						range: {
							sheetId: target.sheetId,
							startRowIndex: startRow,
							endRowIndex: endRow,
							startColumnIndex: startCol,
							endColumnIndex: endCol,
						},
						sortSpecs: [{ dimensionIndex: dateCol, sortOrder: "ASCENDING" }],
					},
				},
			]);
		}
		return { tab: config.tab, written: plan.written, cleared: plan.cleared };
	}
}
