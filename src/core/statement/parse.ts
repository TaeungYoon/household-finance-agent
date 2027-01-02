/**
 * 카드 명세서 표 → 결제 줄 (B1). 카드사마다 열 이름과 위치가 달라서 머리글 이름으로 열을 찾습니다.
 * 추측해서 채우지 않습니다: 날짜가 있는데 금액·가맹점을 못 읽은 줄은 unread에 줄 번호를 남깁니다.
 */
import { inferYear, ISSUERS } from "../cardParser.ts";
import { makeDate } from "../dates.ts";
import { parseDateCell } from "../sheets.ts";
import { type SheetRows, StatementError } from "./xlsx.ts";

export interface StatementLine {
	sheet: string;
	/** 엑셀 줄 번호 (1부터) */
	row: number;
	date: string;
	merchant: string;
	/** 원래 결제 금액. 취소는 음수. 할부도 나누기 전 금액 */
	amount: number;
	/** 이번에 청구된 금액 (청구 열이 있을 때) */
	billed: number | null;
	/** cancel: 승인취소, fee: 연회비·이자처럼 결제가 아닌 줄 */
	kind: "purchase" | "cancel" | "fee";
	/** 카드번호 끝 3~4자리 (카드사에 따라 3자리만 보여 줌) */
	cardTail: string | null;
	/** 할부 2회차부터: 예전에 산 것이라 비교 기간을 정할 때 뺌 */
	laterInstallment: boolean;
}

/** 명세서의 탭 하나를 읽은 결과 (제대로 읽었는지 확인용) */
export interface StatementPart {
	sheet: string;
	/** 찾은 열: 항목 → 머리글 */
	columns: Partial<Record<Field, string>>;
	count: number;
	/** 앞 탭에 이미 나온 결제라 뺀 줄 수 */
	repeated: number;
	/** 읽은 줄의 청구액 합 (뺀 줄 포함) */
	sum: number;
	/** 탭에 적힌 합계 (합계 줄이 여러 개면 가장 큰 값). 없으면 null */
	statedTotal: number | null;
	/** 날짜는 있는데 금액이나 가맹점을 못 읽은 줄 번호 */
	unread: number[];
}

export interface Statement {
	/** 파일에 적힌 카드사가 하나일 때만 */
	issuer: string | null;
	lines: StatementLine[];
	parts: StatementPart[];
}

// 앞쪽 이름이 우선. 공백·괄호 안 글자를 뺀 머리글과 비교
const HEADERS = {
	date: "이용일자 이용일시 이용일 거래일자 거래일시 거래일 승인일자 승인일시 승인일 사용일자 사용일 매출일자 매출일",
	merchant:
		"이용가맹점명 이용가맹점 가맹점명 가맹점 이용하신곳 이용하신가맹점 이용처 사용처 이용내용 이용내역 적요",
	amount:
		"이용금액 이용총액 승인금액 거래금액 매출금액 사용금액 국내이용금액 이용하신금액 이용원금 금액",
	billed:
		"청구금액 이번달청구금액 이번달결제금액 이번달내실금액 이달내실금액 결제금액 결제원금 청구원금 원금",
	card: "카드번호 이용카드 카드명 카드구분 카드",
	/** 삼성카드는 여기에 "본 인 123"처럼 카드 끝자리를 적음 */
	user: "이용구분 이용자 이용자구분",
	installment: "할부개월 개월 할부개월수 할부기간 할부 개월수 이용구분 결제방법 결제구분",
	round: "할부회차 청구회차 결제회차 이용회차 회차",
	status: "취소여부 취소구분 승인구분 승인상태 거래구분 매출구분 처리상태 상태 비고",
} as const;
export type Field = keyof typeof HEADERS;
const FIELDS = Object.entries(HEADERS).map(([f, names]) => [f as Field, names.split(" ")] as const);

const FEE = /연회비|할부수수료|이자$|연체료|^수수료/;
const TOTAL = /^(총|합)?합?계(금액)?$|총(이용|청구|결제)?금액|합계/;

/** 탭마다 표를 읽어 합칩니다 (일시불·할부처럼 나뉜 명세서). */
export function parseStatement(sheets: SheetRows[], today: string): Statement {
	const lines: StatementLine[] = [];
	const parts: StatementPart[] = [];
	const issuerTexts: string[] = [];
	for (const sheet of sheets) {
		const table = parseSheet(sheet, today);
		issuerTexts.push(sheet.name, ...(table?.otherTexts ?? sheet.rows.flat()));
		if (!table) continue;
		// 해외 이용처럼 상세 탭에 한 번 더 나온 결제는 뺌. 같은 탭 안의 같은 줄은 진짜 두 번 결제한 것
		const earlier = [...lines];
		const fresh = table.lines.filter((line) => {
			const same = earlier.findIndex(
				(l) => l.date === line.date && l.merchant === line.merchant && l.amount === line.amount,
			);
			if (same < 0) return true;
			earlier.splice(same, 1);
			return false;
		});
		lines.push(...fresh);
		parts.push({
			sheet: sheet.name,
			columns: table.columns,
			count: table.lines.length,
			repeated: table.lines.length - fresh.length,
			sum: table.lines.reduce((s, l) => s + (l.billed ?? l.amount), 0),
			statedTotal: table.statedTotal,
			unread: table.unread,
		});
	}
	if (!parts.length)
		throw new StatementError(
			"명세서에서 이용일·가맹점·금액 열을 찾지 못했어요. 카드 이용 내역이 든 파일인지 확인해 주세요",
		);
	return { issuer: findIssuer(issuerTexts), lines, parts };
}

type Columns = Partial<Record<Field, number>>;

/** 한 줄에서 머리글을 찾아 항목 → 열 번호 */
function findColumns(row: string[]): Columns {
	const cells = row.map((c) => c.replace(/\([^)]*\)|\s/g, ""));
	const found: Columns = {};
	for (const [field, names] of FIELDS) {
		for (const name of names) {
			const index = cells.indexOf(name);
			if (index < 0) continue;
			found[field] = index;
			break;
		}
	}
	return found;
}

function parseSheet(sheet: SheetRows, today: string) {
	const { rows } = sheet;
	for (let i = 0; i < rows.length; i++) {
		// 머리글이 두 줄로 나뉜 명세서: 윗줄에 없는 항목은 아랫줄에서 찾음
		const first = findColumns(rows[i]);
		if (first.date === undefined || first.merchant === undefined) continue;
		const next = rows[i + 1] ?? [];
		const second = parseStatementDate(next[first.date] ?? "", today) ? {} : findColumns(next);
		const at: Columns = { ...second, ...first };
		if (at.amount === undefined && at.billed === undefined) continue;

		const columns: StatementPart["columns"] = {};
		for (const [field] of FIELDS) {
			if (at[field] !== undefined)
				columns[field] = (first[field] !== undefined ? rows[i] : next)[at[field]];
		}
		return {
			columns,
			otherTexts: [
				...rows.slice(0, i).flat(),
				...(at.card === undefined ? [] : rows.slice(i + 1).map((r) => r[at.card!] ?? "")),
			],
			...parseLines(sheet, i + 1, at, today),
		};
	}
	return null;
}

function parseLines(sheet: SheetRows, from: number, at: Columns, today: string) {
	const { rows } = sheet;
	const lines: StatementLine[] = [];
	const unread: number[] = [];
	let statedTotal: number | null = null;
	for (let i = from; i < rows.length; i++) {
		const cell = (field: Field) => (at[field] === undefined ? "" : (rows[i][at[field]] ?? ""));
		const billed = parseAmount(cell("billed"));
		const total = parseAmount(cell("amount")) ?? billed;
		const date = parseStatementDate(cell("date"), today);
		if (!date) {
			if (rows[i].some((c) => TOTAL.test(c.replace(/\s/g, "")))) {
				const stated = at.billed === undefined ? total : billed;
				if (stated !== null) statedTotal = Math.max(statedTotal ?? stated, stated);
			}
			continue;
		}
		const merchant = cell("merchant").replace(/\s+/g, " ").trim();
		if (total === null || !merchant) {
			unread.push(i + 1);
			continue;
		}
		const cancelled = total < 0 || /취소/.test(cell("status") + cell("installment") + merchant);
		lines.push({
			sheet: sheet.name,
			row: i + 1,
			date,
			merchant,
			amount: cancelled ? -Math.abs(total) : total,
			billed: billed !== null && cancelled ? -Math.abs(billed) : billed,
			kind: FEE.test(merchant.replace(/\s/g, "")) ? "fee" : cancelled ? "cancel" : "purchase",
			cardTail: /(\d{3,4})\D*$/.exec(cell("card") || cell("user"))?.[1] ?? null,
			laterInstallment: installmentRound(cell("round"), cell("installment")) > 1,
		});
	}
	return { lines, unread, statedTotal };
}

/** 할부 회차. "3", "3회차", "3/6"(어느 열이든) → 3. 회차를 알 수 없으면 1 */
function installmentRound(round: string, installment: string): number {
	const m = /^\s*(\d+)/.exec(round) ?? /(\d+)\s*(?:\/|회차)/.exec(installment);
	return m ? Number(m[1]) : 1;
}

/** 금액 칸 → 원 단위 정수. 소수(외화)나 글자가 섞인 값은 null */
export function parseAmount(text: string): number | null {
	let s = text.replace(/[,\s원₩\\]/g, "");
	const negative = /^\(.+\)$/.test(s) || /^[-−△▲]/.test(s);
	s = s.replace(/^\(|\)$/g, "").replace(/^[-−△▲+]/, "");
	if (!/^\d+(\.0+)?$/.test(s)) return null;
	return negative ? -Number(s) : Number(s);
}

/** 명세서 날짜: 2026-12-05, 2026.12.05 12:30, 20261205, 26.12.05, 12/05, 엑셀 날짜 번호 */
export function parseStatementDate(text: string, today: string): string | null {
	const s = text.trim();
	const compact = /^(\d{4})(\d{2})(\d{2})(?:\d{6})?$/.exec(s);
	if (compact) return makeDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
	const short = /^(\d{2})[./-]\s*(\d{1,2})[./-]\s*(\d{1,2})(?!\d)/.exec(s);
	if (short) return makeDate(2000 + Number(short[1]), Number(short[2]), Number(short[3]));
	const monthDay = /^(\d{1,2})(?:[./-]|월)\s*(\d{1,2})(?:일|\.)?(?:\s|$)/.exec(s);
	if (monthDay) return inferYear(Number(monthDay[1]), Number(monthDay[2]), today);
	return /^\d{4}\D|^\d{5}(\.\d+)?$/.test(s) ? parseDateCell(s) : null;
}

/** 제목·요약·카드 열의 글자에서 카드사 찾기 (가맹점 이름은 안 봄). 여러 개가 나오면 정하지 않음 */
function findIssuer(texts: string[]): string | null {
	const found = new Set<string>();
	for (const text of texts) {
		const issuer = ISSUERS.find(([label]) => text.includes(label));
		if (issuer) found.add(issuer[1]);
	}
	return found.size === 1 ? [...found][0] : null;
}
