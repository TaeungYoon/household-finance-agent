/**
 * 이번 달 예산 (B2·B4, FR-34·35): `설정` 탭의 월간 목표 예산과 지출내역을 비교합니다.
 * `/budget` 명령, 기록 답장의 예산 알림, 주간 보고서의 예산 진행률.
 *
 * - 예산 금액은 시트에서만 정합니다(대시보드와 같은 값). 봇은 읽기만 하고 AI는 쓰지 않습니다.
 * - 지출내역의 분류는 월별 탭과 같은 규칙(분류표 B열 → 출력설정의 `대응 없는 분류`)으로 예산 분류에 맞춥니다.
 * - 부부 합계만 보여 줍니다(결제자별로 나누지 않음).
 */
import { parts } from "./dates.ts";
import * as fmt from "./formatter.ts";
import { SheetError, sheetFailure, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { OUTPUT_CONFIG_TAB, parseOutputConfig } from "./output.ts";
import { quote } from "./sheetRange.ts";
import {
	BUDGET_TAB,
	CATEGORY_TAB,
	type LedgerSheet,
	parseAmountCell,
	parseCategoryMap,
	parseRecords,
} from "./sheets.ts";
import type { Reply } from "./types.ts";

const NAME_HEADER = "지출 카테고리";
const AMOUNT_HEADER = "월간 목표 예산";

/** 매달 한두 번에 내는 분류. 쓰는 속도로 월말을 예상하면 크게 틀려서, 예산만큼 쓴다고 봄 */
const FIXED = /주거|관리비|통신|구독|교육|학원|보험/;
/** 며칠 안 쓴 월초에는 월말 예상이 들쭉날쭉해서 이날부터 보여 줌 */
const FORECAST_FROM_DAY = 7;
/** 이 비율부터 주의 (시트 대시보드와 같음) */
export const WARN_RATIO = 0.8;

export interface BudgetLine {
	name: string;
	budget: number;
	spent: number;
}

export interface BudgetSummary {
	today: string;
	/** 시트에 적힌 순서. 예산에 없는 분류로 쓴 돈은 맨 뒤에 예산 0으로 */
	lines: BudgetLine[];
	budget: number;
	spent: number;
	/** 오늘을 포함해 이번 달에 남은 날 */
	daysLeft: number;
	/** 남은 예산에서 아직 안 낸 고정지출을 뺀, 생활비로 쓸 수 있는 돈 */
	free: number;
	/** 이대로 쓰면 월말에 쓰게 될 돈. 월초에는 null */
	forecast: number | null;
}

/** `설정` 탭에서 분류별 월간 목표 예산을 읽음. 표를 못 찾으면 null. 합계 줄에서 멈춤 */
export function parseBudgets(values: string[][]): { name: string; budget: number }[] | null {
	for (let i = 0; i < values.length; i++) {
		const cells = values[i].map((c) => c.trim());
		const nameAt = cells.indexOf(NAME_HEADER);
		const amountAt = cells.indexOf(AMOUNT_HEADER);
		if (nameAt < 0 || amountAt < 0) continue;
		const budgets: { name: string; budget: number }[] = [];
		for (const row of values.slice(i + 1)) {
			const name = (row[nameAt] ?? "").trim();
			if (/^(월간\s*)?총|합계/.test(name)) break;
			if (name) budgets.push({ name, budget: parseAmountCell(row[amountAt] ?? "") ?? 0 });
		}
		return budgets.some((b) => b.budget > 0) ? budgets : null;
	}
	return null;
}

/** 지출 기록 + 예산 → 이번 달 요약 (순수 함수). budgetName: 지출내역 분류 → 예산 분류 */
export function summarizeBudget(
	budgets: { name: string; budget: number }[],
	records: LedgerRecord[],
	today: string,
	budgetName: (category: string) => string,
	until = `${today.slice(0, 8)}31`,
): BudgetSummary {
	const lines: BudgetLine[] = budgets.map((b) => ({ ...b, spent: 0 }));
	for (const r of records) {
		if (!r.date.startsWith(today.slice(0, 8)) || r.date > until) continue;
		const name = budgetName(r.category);
		let line = lines.find((l) => l.name === name);
		if (!line) lines.push((line = { name, budget: 0, spent: 0 }));
		line.spent += r.amount;
	}
	const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
	const { year, month, day } = parts(today);
	const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
	const budget = sum(lines.map((l) => l.budget));
	const spent = sum(lines.map((l) => l.spent));
	const fixed = lines.filter((l) => FIXED.test(l.name));
	const fixedLeft = sum(fixed.map((l) => Math.max(l.budget - l.spent, 0)));
	const living = spent - sum(fixed.map((l) => l.spent));
	return {
		today,
		lines: lines.filter((l) => l.budget || l.spent),
		budget,
		spent,
		daysLeft: days - day + 1,
		free: budget - spent - fixedLeft,
		forecast:
			day < FORECAST_FROM_DAY
				? null
				: Math.round(spent + fixedLeft + (living / day) * (days - day)),
	};
}

/** 예산을 보는 데 필요한 탭의 값. 없는 탭은 빈 배열 */
export interface BudgetValues {
	settings: string[][];
	categories: string[][];
	config: string[][];
}

/** 지출내역의 분류 → 예산 분류 (월별 탭과 같은 규칙) */
function budgetNameOf(values: BudgetValues): (category: string) => string {
	const map = parseCategoryMap(values.categories);
	const fallback = fallbackCategory(values.config);
	return (category) => map[category] || fallback || category;
}

/** 지출내역과 예산을 함께 읽음 (읽기 2번: 탭 목록, 필요한 탭 한꺼번에). 예산이 없으면 summarize가 null */
export async function readBudget(
	api: SheetsApi,
	ledger: LedgerSheet,
): Promise<{
	records: LedgerRecord[];
	summarize: (today: string, until?: string) => BudgetSummary | null;
}> {
	const id = ledger.spreadsheetId;
	const titles = (await api.listSheets(id)).map((s) => s.title);
	const tabs = titles.includes(BUDGET_TAB)
		? [BUDGET_TAB, CATEGORY_TAB, OUTPUT_CONFIG_TAB].filter((t) => titles.includes(t))
		: [];
	const [rows, ...rest] = await api.batchGetValues(id, [
		ledger.range,
		...tabs.map((t) => `${quote(t)}!A:F`),
	]);
	const valuesOf = (tab: string) => rest[tabs.indexOf(tab)] ?? [];
	const values: BudgetValues = {
		settings: valuesOf(BUDGET_TAB),
		categories: valuesOf(CATEGORY_TAB),
		config: valuesOf(OUTPUT_CONFIG_TAB),
	};
	const records = parseRecords(rows);
	const budgets = parseBudgets(values.settings);
	return {
		records,
		summarize: (today, until) =>
			budgets && summarizeBudget(budgets, records, today, budgetNameOf(values), until),
	};
}

/** /budget: 시트를 읽어 이번 달 예산을 답함 */
export async function budgetCommand(
	api: SheetsApi,
	ledger: LedgerSheet,
	today: string,
): Promise<Reply> {
	try {
		const summary = (await readBudget(api, ledger)).summarize(today);
		return { text: summary ? fmt.budgetText(summary) : fmt.NO_BUDGET };
	} catch (error) {
		return { text: `예산을 확인하지 못했어요. ${sheetFailure(error).message}` };
	}
}

/**
 * 예산 알림 (B4): 방금 기록한 지출 때문에 그 분류가 80%나 예산을 **넘어선 순간**에만 그 분류를 돌려줍니다.
 * 이미 넘어 있었으면 null이라 기록할 때마다 되풀이되지 않습니다. 이번 달 결제만 봅니다.
 * 한 번에 내는 고정지출은 내자마자 100%가 되는 것이 정상이라 예산을 초과할 때만 알립니다.
 */
export function budgetCrossed(
	values: BudgetValues,
	records: LedgerRecord[],
	recorded: LedgerRecord,
	today: string,
): BudgetLine | null {
	if (!recorded.date.startsWith(today.slice(0, 8))) return null;
	const budgets = parseBudgets(values.settings);
	if (!budgets) return null;
	const budgetName = budgetNameOf(values);
	const name = budgetName(recorded.category);
	const line = summarizeBudget(budgets, records, today, budgetName).lines.find(
		(l) => l.name === name,
	);
	if (!line?.budget) return null;
	const level = (spent: number) =>
		spent > line.budget ? 2 : spent >= line.budget * WARN_RATIO && !FIXED.test(name) ? 1 : 0;
	return level(line.spent) > level(line.spent - recorded.amount) ? line : null;
}

/** 출력설정의 `대응 없는 분류`. 출력설정이 없거나 잘못 적혀 있어도 예산은 볼 수 있게 빈 값으로 */
function fallbackCategory(config: string[][]): string {
	if (!config.length) return "";
	try {
		return parseOutputConfig(config).fallbackCategory;
	} catch (error) {
		if (error instanceof SheetError) return "";
		throw error;
	}
}
