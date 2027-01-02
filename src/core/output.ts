/**
 * 출력 변환 (D1단계): `지출내역`(입력 데이터) → 부부가 보는 가계부 탭(예: `일일 가계부`).
 *
 * - 변환 규칙은 코드가 아니라 시트의 `출력설정` 탭에 둡니다. 출력 형식이 바뀌면 그 탭만 고치면 됩니다.
 * - `출력설정` 탭이 없으면 아무것도 하지 않습니다 (지출내역에만 기록).
 * - 출력 탭에서는 같이장부가 쓴 줄(표시 열이 표시 글자로 시작)만 지출내역 기준으로 다시 씁니다.
 *   부부가 직접 쓴 줄(수입 등)은 한 칸도 쓰지 않습니다.
 * - 분류는 `분류표` B열(가계부 분류) 대응표로 바꿉니다.
 * - 월별 탭 (D2): `출력 탭`에 `{연}`·`{월}`이 있으면(예: `{연}-{월}` → `2027-01`) 기록을 결제한 날짜의
 *   달 탭에 씁니다. 그 달 탭이 없으면 `양식 탭`을 복사해 만들고, `시작 달`보다 이전 기록은 출력하지 않습니다.
 *   `{연}`·`{월}`이 없으면 예전처럼 탭 하나에 모든 기록을 씁니다.
 * - 수입 (E3): [열 대응]에 `{구분}`이 있으면 `수입내역` 기록도 함께 씁니다(구분: 수입, 분류는 `분류표` D열).
 *   `{구분}`이 없으면 수입은 출력하지 않습니다 (고정값 "지출"로 잘못 찍히지 않게).
 */
import { SheetError, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { colLetters, quote } from "./sheetRange.ts";
import {
	BUDGET_TAB,
	CATEGORY_TAB,
	INCOME_TAB,
	LedgerSheet,
	parseCategoryMap,
	parseRecords,
	safeText,
} from "./sheets.ts";

export const OUTPUT_CONFIG_TAB = "출력설정";

export class OutputConfigError extends SheetError {}

export interface OutputConfig {
	tab: string;
	markColumn: string;
	markText: string;
	fallbackCategory: string;
	/** 수입 분류가 `분류표` D열에 대응되어 있지 않을 때 쓸 값 (비면 수입 분류 그대로, E3) */
	fallbackIncomeCategory: string;
	/** 월별 탭일 때 새 달 탭을 만들 때 복사할 탭 (부부가 만든 빈 양식) */
	templateTab: string;
	/** 월별 탭일 때 이 달(YYYY-MM)보다 이전 기록은 출력하지 않음. 비어 있으면 모두 출력 */
	startMonth: string;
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
	["대응 없는 수입 분류", "기타 수입"],
	[],
	["[열 대응]"],
	["출력 머리글", "넣을 값"],
	["날짜", "{날짜}"],
	["구분", "{구분}"],
	["사용자", "{결제자}"],
	["카테고리", "{분류}"],
	["내역", "{가맹점/품목}"],
	["결제수단", "{결제수단}"],
	["금액", "{금액}"],
	["메모", "같이장부"],
	[],
	["[사용자 대응]"],
	["결제자", "출력 값"],
	["철수", "남편"],
	["영희", "아내"],
	[],
	["[결제수단 대응]"],
	["포함 글자", "결제자", "출력 값"],
	["현금", "", "현금"],
	["입금", "", "계좌이체"],
	["카드", "철수", "남편카드"],
	["카드", "영희", "아내카드"],
];

const SECTION_HEADERS = new Set(["출력 머리글", "결제자", "포함 글자"]);

/**
 * [사용자 대응]·[결제수단 대응]의 결제자 칸에 쓴 `{멤버1}`·`{멤버2}`… → 가구 멤버 이름 (G4).
 * 멤버 순서는 가계부를 만든 사람이 1, 그다음 들어온 순서. 템플릿 사본을 쓰는 가구가 이름을 몰라도
 * 대응이 되게 함. 없는 번호는 그대로 둠(아무 기록과도 맞지 않음).
 */
export function withMembers(config: OutputConfig, members: string[]): OutputConfig {
	const name = (key: string) => {
		const m = /^\{멤버(\d+)\}$/.exec(key.trim());
		return (m && members[Number(m[1]) - 1]) || key;
	};
	const payerMap: Record<string, string> = {};
	for (const [key, value] of Object.entries(config.payerMap)) {
		const resolved = name(key);
		if (resolved === key || !(resolved in config.payerMap)) payerMap[resolved] = value; // 실제 이름을 쓴 줄이 우선
	}
	return {
		...config,
		payerMap,
		paymentRules: config.paymentRules.map((r) => ({ ...r, payer: r.payer && name(r.payer) })),
	};
}

/** `출력설정` 탭의 값 → 설정. 빠진 항목이 있으면 OutputConfigError */
export function parseOutputConfig(values: string[][]): OutputConfig {
	const config: OutputConfig = {
		tab: "",
		markColumn: "",
		markText: "",
		fallbackCategory: "",
		fallbackIncomeCategory: "",
		templateTab: "",
		startMonth: "",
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
			else if (a === "대응 없는 수입 분류") config.fallbackIncomeCategory = b;
			else if (a === "양식 탭") config.templateTab = b;
			else if (a === "시작 달") config.startMonth = b;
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
	if (isMonthly(config)) {
		if (!config.tab.includes("{연}") || !config.tab.includes("{월}"))
			throw new OutputConfigError(
				`${where}의 '출력 탭'에는 {연}과 {월}이 둘 다 있어야 해요 (예: {연}-{월})`,
			);
		if (!config.templateTab)
			throw new OutputConfigError(`${where}에 새 달 탭을 만들 '양식 탭'을 적어 주세요`);
		if (config.startMonth) {
			const month = parseMonth(config.startMonth);
			if (!month) throw new OutputConfigError(`${where}의 '시작 달'은 2026-12처럼 적어 주세요`);
			config.startMonth = month;
		}
	}
	const marker = config.columns.find((c) => c.header === config.markColumn);
	if (!marker?.template.startsWith(config.markText))
		throw new OutputConfigError(
			`${where}: [열 대응]의 '${config.markColumn}' 값이 '${config.markText}'로 시작해야 같이장부 줄을 알아볼 수 있어요`,
		);
	return config;
}

/** [열 대응]에 `{구분}`이 있으면 수입도 출력 (E3) */
export function hasKind(config: OutputConfig): boolean {
	return config.columns.some((c) => c.template.includes("{구분}"));
}

/** `출력 탭`에 {연}이나 {월}이 있으면 월별 탭 */
export function isMonthly(config: OutputConfig): boolean {
	return /\{(연|월)\}/.test(config.tab);
}

/**
 * 셀에 적힌 달 → "YYYY-MM". 시트가 "2026-12"를 날짜로 바꿔 "2026. 12. 1"처럼 보여 줘도 읽습니다.
 * 읽을 수 없으면 null
 */
export function parseMonth(text: string): string | null {
	const m = /^(\d{4})\D+(\d{1,2})(?:\D|$)/.exec(text.trim());
	if (!m) return null;
	const month = Number(m[2]);
	if (month < 1 || month > 12) return null;
	return `${m[1]}-${String(month).padStart(2, "0")}`;
}

/** 달 탭 이름: ("{연}-{월}", "2027-01") → "2027-01" */
export function monthTabName(pattern: string, month: string): string {
	const [year, mm] = month.split("-");
	return pattern.replaceAll("{연}", year).replaceAll("{월}", mm);
}

/** 탭 이름이 달 탭 이름 규칙에 맞으면 그 달("YYYY-MM"), 아니면 null */
export function monthOfTab(pattern: string, title: string): string | null {
	const escaped = pattern.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
	const source = escaped.replace("{연}", "(?<y>\\d{4})").replace("{월}", "(?<m>\\d{2})");
	const groups = new RegExp(`^${source}$`).exec(title)?.groups;
	if (!groups?.y || !groups.m) return null;
	return `${groups.y}-${groups.m}`;
}

export type RecordKind = "expense" | "income";

/** 출력할 기록 하나: 지출내역 또는 수입내역의 한 줄 */
export interface OutputEntry {
	record: LedgerRecord;
	kind: RecordKind;
}

/** 지출내역·수입내역 기록 한 줄 → 출력 칸 값들 ([열 대응] 순서). categoryMap은 그 종류의 대응표 */
export function toOutputRow(
	record: LedgerRecord,
	config: OutputConfig,
	categoryMap: Record<string, string>,
	kind: RecordKind = "expense",
): (string | number)[] {
	const fallback = kind === "income" ? config.fallbackIncomeCategory : config.fallbackCategory;
	const rule = config.paymentRules.find(
		(r) => record.paymentMethod.includes(r.contains) && (!r.payer || r.payer === record.payer),
	);
	const fields: Record<string, string | number> = {
		날짜: record.date,
		결제자: config.payerMap[record.payer] ?? record.payer,
		결제수단: rule ? rule.value : record.paymentMethod,
		"가맹점/품목": record.merchantItems,
		구분: kind === "income" ? "수입" : "지출",
		분류: categoryMap[record.category] || fallback || record.category,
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
	written: number; // 지출·수입 합친 줄 수
	cleared: number;
	income: number; // written 중 수입 줄 수 (E3)
}

/** sync에 넘길 값. 방금 읽은 기록이 있으면 넘겨서 다시 읽지 않게 함 */
export interface SyncOptions {
	expense?: LedgerRecord[];
	income?: LedgerRecord[];
	/** 월별 탭일 때 다시 쓸 달("YYYY-MM"). 없으면 기록이 있는 달과 이미 있는 달 탭 모두 (/sync) */
	months?: string[];
}

type CategoryMaps = Record<RecordKind, Record<string, string>>;

type SheetInfo = { title: string; sheetId: number };

/** 한 번에 읽어 둔 값 (G3-2). 기록은 읽지 않았으면 undefined */
interface Loaded {
	config: string[][];
	categories: string[][];
	/** `설정` 탭 (예산 알림용, B4) */
	settings: string[][];
	expense?: LedgerRecord[];
	income?: LedgerRecord[];
}

export class OutputSheet {
	/** 마지막으로 다룬 출력 탭 이름 (안내 문구용, 설정을 읽기 전이면 null) */
	tab: string | null = null;
	/** `{구분}`이 없어서 출력하지 않은 수입 기록 수 (/sync 안내용, E3) */
	skippedIncome = 0;

	constructor(
		private readonly api: SheetsApi,
		private readonly spreadsheetId: string,
		private readonly ledger: LedgerSheet,
		/** 가구 멤버 이름 (만든 사람 먼저). 출력설정의 `{멤버1}`… 에 씀 (G4) */
		private readonly members: string[] = [],
	) {}

	/**
	 * 출력 탭을 지출내역(과 `{구분}`이 있으면 수입내역) 기준으로 다시 씁니다.
	 * `출력설정` 탭이 없으면 null (아무것도 안 함). 탭 목록 1번 + 필요한 탭 읽기 1번 (G3-2)
	 */
	async sync(options: SyncOptions = {}): Promise<SyncResult[] | null> {
		const sheets = await this.api.listSheets(this.spreadsheetId);
		if (!sheets.some((s) => s.title === OUTPUT_CONFIG_TAB)) return null;
		const loaded = await this.load(sheets, true, {
			expense: options.expense == null,
			income: options.income == null,
		});
		loaded.expense ??= options.expense ?? [];
		loaded.income ??= options.income ?? [];
		return this.write(sheets, loaded, options.months);
	}

	/**
	 * 기록·삭제 뒤 (G3-2): 바뀐 기록 탭을 다시 읽습니다(합계 안내용). `출력설정`이 있으면 출력에 필요한
	 * 탭(출력설정·분류표·다른 기록 탭)도 같은 요청으로 읽어 두고, 출력 반영 함수를 돌려줍니다.
	 * 읽기가 실패하면 예외. 출력설정 내용이 잘못된 것은 반영할 때 알려 줍니다.
	 */
	async readAfterChange(kind: RecordKind): Promise<{
		records: LedgerRecord[];
		sync: ((months: string[]) => Promise<SyncResult[]>) | null;
		/** 예산 알림에 쓸 값 (B4). 지출이고 `설정` 탭이 있을 때만 내용이 있음 */
		budget: Pick<Loaded, "settings" | "categories" | "config">;
	}> {
		const sheets = await this.api.listSheets(this.spreadsheetId);
		const withOutput = sheets.some((s) => s.title === OUTPUT_CONFIG_TAB);
		const loaded = await this.load(sheets, withOutput, {
			expense: withOutput || kind === "expense",
			income: withOutput || kind === "income",
			budget: kind === "expense",
		});
		const records = (kind === "income" ? loaded.income : loaded.expense) ?? [];
		return {
			records,
			sync: withOutput ? (months) => this.write(sheets, loaded, months) : null,
			budget: loaded,
		};
	}

	/**
	 * 필요한 탭을 요청 한 번으로 읽음 (G3-2). 없는 탭은 읽지 않음(하나라도 없으면 요청 전체가 실패하므로).
	 * 수입내역 탭은 수입을 한 번도 기록하지 않았으면 없음.
	 */
	private async load(
		sheets: SheetInfo[],
		withOutput: boolean,
		need: { expense: boolean; income: boolean; budget?: boolean },
	): Promise<Loaded> {
		const has = (title: string) => sheets.some((s) => s.title === title);
		const income = new LedgerSheet(this.api, this.spreadsheetId, INCOME_TAB);
		const ranges: string[] = [];
		const at = (wanted: boolean, range: string) => (wanted ? ranges.push(range) - 1 : -1);
		const config = at(withOutput, `${quote(OUTPUT_CONFIG_TAB)}!A1:C`);
		const withBudget = need.budget === true && has(BUDGET_TAB);
		const settings = at(withBudget, `${quote(BUDGET_TAB)}!A:F`);
		const categories = at(
			(withOutput || withBudget) && has(CATEGORY_TAB),
			`${quote(CATEGORY_TAB)}!A:D`,
		);
		const expense = at(need.expense, this.ledger.range);
		const earned = at(need.income && has(INCOME_TAB), income.range);
		const values = ranges.length ? await this.api.batchGetValues(this.spreadsheetId, ranges) : [];
		const read = (index: number) => (index < 0 ? undefined : values[index]);
		return {
			config: read(config) ?? [],
			categories: read(categories) ?? [],
			settings: read(settings) ?? [],
			expense: need.expense ? parseRecords(read(expense) ?? []) : undefined,
			income: need.income ? parseRecords(read(earned) ?? []) : undefined,
		};
	}

	/** 읽어 둔 값으로 출력 탭을 다시 씀. months: 월별 탭일 때 다시 쓸 달 (없으면 전부) */
	private async write(
		listed: SheetInfo[],
		loaded: Loaded,
		months: string[] | undefined,
	): Promise<SyncResult[]> {
		let sheets = listed; // 새 달 탭을 만들면 바뀜
		const config = withMembers(parseOutputConfig(loaded.config), this.members);
		this.tab = config.tab;
		const withIncome = hasKind(config) && sheets.some((s) => s.title === INCOME_TAB);
		const expense = loaded.expense ?? [];
		const income = loaded.income ?? [];
		const maps: CategoryMaps = {
			expense: parseCategoryMap(loaded.categories.map((row) => [row[0] ?? "", row[1] ?? ""])),
			income: withIncome
				? parseCategoryMap(loaded.categories.map((row) => [row[2] ?? "", row[3] ?? ""]))
				: {},
		};
		this.skippedIncome = withIncome ? 0 : income.length;
		const entries: OutputEntry[] = [
			...expense.map((record) => ({ record, kind: "expense" as const })),
			...(withIncome ? income.map((record) => ({ record, kind: "income" as const })) : []),
		];

		if (!isMonthly(config)) {
			const target = sheets.find((s) => s.title === config.tab);
			if (!target)
				throw new OutputConfigError(
					`시트에 '${config.tab}' 탭이 없어요 ('${OUTPUT_CONFIG_TAB}' 확인)`,
				);
			return [await this.syncTab(target, entries, config, maps)];
		}

		// 월별 탭: 기록을 결제한(받은) 날짜의 달로 묶음 (시작 달 이전은 출력 안 함)
		const byMonth = new Map<string, OutputEntry[]>();
		for (const e of entries) {
			const month = e.record.date.slice(0, 7);
			if (config.startMonth && month < config.startMonth) continue;
			byMonth.set(month, [...(byMonth.get(month) ?? []), e]);
		}
		const existing = sheets
			.map((s) => monthOfTab(config.tab, s.title))
			.filter((m): m is string => m != null);
		const targets = [...new Set(months ?? [...byMonth.keys(), ...existing])]
			.filter((m) => !config.startMonth || m >= config.startMonth)
			.sort();

		const results: SyncResult[] = [];
		for (const month of targets) {
			const title = monthTabName(config.tab, month);
			const monthRecords = byMonth.get(month) ?? [];
			this.tab = title;
			if (title === config.templateTab)
				throw new OutputConfigError(`달 탭 이름이 양식 탭('${title}')과 같아요`);
			let target = sheets.find((s) => s.title === title);
			if (!target) {
				if (!monthRecords.length) continue; // 기록이 없는 달은 탭을 만들지 않음
				sheets = await this.createMonthTab(sheets, config.templateTab, title);
				target = sheets.find((s) => s.title === title);
				if (!target) throw new OutputConfigError(`'${title}' 탭을 만들지 못했어요`);
			}
			results.push(await this.syncTab(target, monthRecords, config, maps));
		}
		return results;
	}

	/** 양식 탭을 복사해 새 달 탭을 만들고, 바뀐 탭 목록을 돌려줌 (양식 탭 자체는 고치지 않음) */
	private async createMonthTab(
		sheets: SheetInfo[],
		templateTab: string,
		title: string,
	): Promise<SheetInfo[]> {
		const template = sheets.find((s) => s.title === templateTab);
		if (!template)
			throw new OutputConfigError(
				`새 달 탭을 만들 '${templateTab}' 양식 탭이 없어요 ('${OUTPUT_CONFIG_TAB}' 확인)`,
			);
		await this.api.batchUpdate(this.spreadsheetId, [
			{ duplicateSheet: { sourceSheetId: template.sheetId, newSheetName: title } },
		]);
		return this.api.listSheets(this.spreadsheetId);
	}

	/** 탭 하나를 주어진 기록으로 다시 쓰고 날짜순 정렬 (같은 날은 수입 먼저) */
	private async syncTab(
		target: SheetInfo,
		entries: OutputEntry[],
		config: OutputConfig,
		maps: CategoryMaps,
	): Promise<SyncResult> {
		const table = await this.api.getValues(this.spreadsheetId, `${quote(target.title)}!A1:ZZ`);
		const kindOrder = (e: OutputEntry) => (e.kind === "income" ? 0 : 1);
		const ordered = [...entries].sort(
			(a, b) =>
				a.record.date.localeCompare(b.record.date) ||
				kindOrder(a) - kindOrder(b) ||
				a.record.rowNumber - b.record.rowNumber,
		);
		const plan = planSync(
			table,
			ordered.map((e) => toOutputRow(e.record, config, maps[e.kind], e.kind)),
			{ ...config, tab: target.title },
		);
		if (plan.writes.length) {
			await this.api.batchUpdateValues(this.spreadsheetId, toRanges(target.title, plan.writes));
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
		return {
			tab: target.title,
			written: plan.written,
			cleared: plan.cleared,
			income: entries.filter((e) => e.kind === "income").length,
		};
	}
}
