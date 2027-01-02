/**
 * 명세서에만 있는 결제를 시트의 임시 탭에서 한꺼번에 보고, 체크한 것만 가계부에 추가 (B3).
 * 1. createReviewTab: `명세서 확인` 탭을 만들어 빠진 결제를 적음 (체크는 모두 꺼 둠)
 * 2. 사용자가 시트에서 체크하고 분류 등을 고침
 * 3. applyReview: 체크한 줄을 기록 탭에 추가 → 들어갔는지 확인 → 임시 탭 삭제
 * 분류는 AI 없이 지난 기록에서 추천합니다. 지우는 탭은 이 파일이 만든 임시 탭뿐입니다.
 */
import { addDays } from "../dates.ts";
import { SheetError, type SheetsApi } from "../google.ts";
import type { LedgerRecord } from "../ledger.ts";
import type { LedgerRow } from "../models.ts";
import { quote } from "../sheetRange.ts";
import {
	addSheet,
	CATEGORY_TAB,
	type LedgerSheet,
	parseAmountCell,
	parseDateCell,
	safeText,
} from "../sheets.ts";
import { type Comparison, type Pair, similarMerchant } from "./compare.ts";
import type { StatementLine } from "./parse.ts";

export const REVIEW_TAB = "명세서 확인";
export const REVIEW_COLUMNS = [
	"넣기",
	"날짜",
	"결제자",
	"결제수단",
	"가맹점/품목",
	"분류",
	"금액",
	"참고",
	"확인번호",
];
const GUIDE =
	"가계부에 넣을 줄만 '넣기'에 체크하고 분류를 확인해 주세요 (여러 칸을 선택하고 스페이스바를 누르면 한꺼번에 체크). 다 되면 PC에서 npm run statement:apply 를 실행하세요. 반영 뒤 이 탭은 지워집니다.";
/** 기록의 `원문` 칸: "카드 명세서 비교로 추가 S202701021200-3" */
export const FROM_STATEMENT = "카드 명세서 비교로 추가";

/** 목록에서 가장 많이 나온 값. 같으면 먼저 나온 것 */
function mostCommon(values: string[]): string | null {
	const counts = new Map<string, number>();
	for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** 같은 가게의 지난 기록에서 가장 많이 쓴 분류. 지금 분류표에 없으면 추천하지 않음 */
function suggestCategory(line: StatementLine, records: LedgerRecord[], categories: string[]) {
	return mostCommon(
		records
			.filter((r) => categories.includes(r.category))
			.filter((r) => similarMerchant(line.merchant, r.merchantItems))
			.map((r) => r.category),
	);
}

/** 일치한 기록에서 이 카드의 결제자·결제수단을 가져옴. 결제자를 모르면 빈칸 */
function cardOwner(line: StatementLine, matched: Pair[], issuer: string | null) {
	const all = matched.map((p) => p.record);
	const sameCard = matched.filter((p) => p.line.cardTail === line.cardTail).map((p) => p.record);
	const label = `${issuer ?? ""}${line.cardTail?.length === 4 ? line.cardTail : ""}`;
	return {
		payer: mostCommon((sameCard.length ? sameCard : all).map((r) => r.payer)) ?? "",
		paymentMethod:
			mostCommon(sameCard.map((r) => r.paymentMethod)) ?? (label ? `카드(${label})` : "카드"),
	};
}

/** 금액이 같고 하루 이내이고 가게 이름이 비슷한 기록 */
const looksSame = (
	a: { date: string; amount: number; merchant: string },
	r: LedgerRecord,
): boolean =>
	r.amount === a.amount &&
	r.date >= addDays(a.date, -1) &&
	r.date <= addDays(a.date, 1) &&
	similarMerchant(a.merchant, r.merchantItems);

/** 빠진 결제를 적은 임시 탭을 만듦. 이미 있으면 확인하던 내용일 수 있어 덮어쓰지 않음 */
export async function createReviewTab(
	api: SheetsApi,
	ledger: LedgerSheet,
	comparison: Comparison,
	records: LedgerRecord[],
	opts: { issuer: string | null; stamp: string },
): Promise<void> {
	const id = ledger.spreadsheetId;
	const tabs = await api.listSheets(id);
	if (tabs.some((s) => s.title === REVIEW_TAB))
		throw new SheetError(
			`시트에 '${REVIEW_TAB}' 탭이 이미 있어요. 확인을 마치고 반영하거나, 필요 없으면 시트에서 그 탭을 지운 뒤 다시 실행해 주세요`,
		);
	const categories = await ledger.categories();
	const batch = `S${opts.stamp.replace(/\D/g, "")}`;
	const lines = [...comparison.statementOnly].sort((a, b) => a.date.localeCompare(b.date));
	const rows = lines.map((line, i) => {
		const { payer, paymentMethod } = cardOwner(line, comparison.matched, opts.issuer);
		const similar = records.find((r) => looksSame(line, r));
		return [
			"FALSE",
			line.date,
			payer,
			paymentMethod,
			line.merchant,
			suggestCategory(line, records, categories) ?? "",
			line.amount,
			similar
				? `⚠️ 비슷한 기록 있음: ${similar.date} ${similar.payer} ${similar.paymentMethod} (${similar.rowNumber}번째 줄)`
				: "",
			`${batch}-${i + 1}`,
		].map(safeText);
	});

	const sheetId = await addSheet(api, id, REVIEW_TAB, rows.length + 2, REVIEW_COLUMNS.length);
	await api.updateValues(id, `${quote(REVIEW_TAB)}!A1`, [[GUIDE], REVIEW_COLUMNS, ...rows]);
	const column = (index: number) => ({
		sheetId,
		startRowIndex: 2,
		startColumnIndex: index,
		endColumnIndex: index + 1,
	});
	const format = (index: number, type: string, pattern: string) => ({
		repeatCell: {
			range: column(index),
			cell: { userEnteredFormat: { numberFormat: { type, pattern } } },
			fields: "userEnteredFormat.numberFormat",
		},
	});
	const validate = (index: number, condition: Record<string, unknown>) => ({
		setDataValidation: {
			range: column(index),
			rule: { condition, strict: false, showCustomUi: true },
		},
	});
	await api.batchUpdate(id, [
		{
			updateSheetProperties: {
				properties: { sheetId, gridProperties: { frozenRowCount: 2 } },
				fields: "gridProperties.frozenRowCount",
			},
		},
		{
			repeatCell: {
				range: { sheetId, startRowIndex: 0, endRowIndex: 2 },
				cell: { userEnteredFormat: { textFormat: { bold: true } } },
				fields: "userEnteredFormat.textFormat.bold",
			},
		},
		format(1, "DATE", "yyyy-mm-dd"),
		format(6, "NUMBER", "#,##0"),
		validate(0, { type: "BOOLEAN" }),
		...(tabs.some((s) => s.title === CATEGORY_TAB)
			? [
					validate(5, {
						type: "ONE_OF_RANGE",
						values: [{ userEnteredValue: `=${quote(CATEGORY_TAB)}!A2:A` }],
					}),
				]
			: []),
		{
			autoResizeDimensions: {
				dimensions: {
					sheetId,
					dimension: "COLUMNS",
					startIndex: 1,
					endIndex: REVIEW_COLUMNS.length,
				},
			},
		},
	]);
}

export interface Review {
	sheetId: number;
	/** 체크한 줄 */
	rows: LedgerRow[];
	/** 체크하지 않은 줄 수 */
	unchecked: number;
}

/** 임시 탭에서 체크한 줄을 읽음. 빠진 값이 있으면 어느 줄인지 알려 주고 멈춤 */
export async function readReview(api: SheetsApi, spreadsheetId: string): Promise<Review> {
	const sheet = (await api.listSheets(spreadsheetId)).find((s) => s.title === REVIEW_TAB);
	if (!sheet)
		throw new SheetError(
			`시트에 '${REVIEW_TAB}' 탭이 없어요. 먼저 npm run statement 를 실행해 주세요`,
		);
	const table = await api.getValues(spreadsheetId, `${quote(REVIEW_TAB)}!A1:I`);
	if (!REVIEW_COLUMNS.every((name, i) => table[1]?.[i]?.trim() === name))
		throw new SheetError(`'${REVIEW_TAB}' 탭의 2번째 줄 머리글이 바뀌어서 읽을 수 없어요`);

	const rows: LedgerRow[] = [];
	const problems: string[] = [];
	const seen = new Set<string>();
	let unchecked = 0;
	table.slice(2).forEach((raw, i) => {
		const cell = (index: number) => (raw[index] ?? "").trim();
		if (cell(0).toUpperCase() !== "TRUE") {
			if (raw.some((c, index) => index > 0 && c.trim())) unchecked++;
			return;
		}
		const date = parseDateCell(cell(1));
		const amount = parseAmountCell(cell(6));
		const key = cell(8);
		const missing = [
			!date && "날짜",
			!cell(2) && "결제자",
			!cell(4) && "가맹점/품목",
			!cell(5) && "분류",
			!amount && "금액",
			(!/^S\d+-\d+$/.test(key) || seen.has(key)) && "확인번호(지우거나 복사하면 안 돼요)",
		].filter(Boolean);
		seen.add(key);
		if (missing.length || !date || !amount) {
			problems.push(`${i + 3}번째 줄: ${missing.join(", ")}`);
			return;
		}
		rows.push({
			date,
			payer: cell(2),
			paymentMethod: cell(3),
			merchantItems: cell(4),
			category: cell(5),
			amount,
			evidence: `${FROM_STATEMENT} ${key}`,
			enteredAt: "",
			enteredBy: cell(2),
		});
	});
	if (problems.length)
		throw new SheetError(
			`'${REVIEW_TAB}' 탭에서 체크한 줄 중 고칠 것이 있어요. 아직 아무것도 넣지 않았어요\n   ${problems.join("\n   ")}`,
		);
	return { sheetId: sheet.sheetId, rows, unchecked };
}

export interface ApplyResult {
	added: LedgerRow[];
	/** 임시 탭을 만든 뒤 봇 등으로 이미 기록되어 뺀 줄 */
	recorded: LedgerRow[];
}

/** 체크한 줄을 기록 탭에 추가하고, 들어간 것을 확인한 뒤 임시 탭을 지움 */
export async function applyReview(
	api: SheetsApi,
	ledger: LedgerSheet,
	review: Review,
	stamp: string,
): Promise<ApplyResult> {
	const before = await ledger.records();
	const done = new Set(before.map((r) => r.evidence));
	const recorded: LedgerRow[] = [];
	const added: LedgerRow[] = [];
	const used = new Set<LedgerRecord>();
	for (const row of review.rows) {
		// 지난번에 추가한 뒤 탭을 못 지우고 끊긴 경우: 같은 확인번호는 다시 넣지 않음
		if (done.has(row.evidence)) continue;
		const madeAt = /S(\d+)-/.exec(row.evidence)![1];
		const later = before.find(
			(r) =>
				!used.has(r) &&
				!r.evidence.startsWith(FROM_STATEMENT) &&
				r.payer === row.payer &&
				r.enteredAt.replace(/\D/g, "") >= madeAt &&
				looksSame({ ...row, merchant: row.merchantItems }, r),
		);
		if (later) {
			used.add(later);
			recorded.push(row);
		} else added.push({ ...row, enteredAt: stamp });
	}
	if (added.length) {
		await ledger.appendAll(added);
		const after = new Set((await ledger.records()).map((r) => r.evidence));
		const lost = added.filter((r) => !after.has(r.evidence)).length;
		if (lost)
			throw new SheetError(
				`추가한 ${added.length}건 중 ${lost}건이 기록 탭에서 보이지 않아요. '${REVIEW_TAB}' 탭은 지우지 않았으니 시트를 확인해 주세요`,
			);
	}
	await api.batchUpdate(ledger.spreadsheetId, [{ deleteSheet: { sheetId: review.sheetId } }]);
	return { added, recorded };
}
