/**
 * 카드 명세서와 가계부(`지출내역`) 대조 (B1). 가계부가 기준이고 명세서는 점검용입니다.
 * AI 없이 금액·날짜·가게 이름만으로 맞춰 보고, 애매한 것은 정하지 않고 사람에게 보여 줍니다.
 */
import { addDays } from "../dates.ts";
import type { LedgerRecord } from "../ledger.ts";
import type { Statement, StatementLine } from "./parse.ts";

export interface Pair {
	line: StatementLine;
	record: LedgerRecord;
}

export interface Comparison {
	/** 비교한 기간 (명세서의 결제 날짜) */
	from: string;
	to: string;
	ledgerStart: string;
	matched: Pair[];
	/** 금액·날짜는 같은데 가게 이름이 많이 다름. 같은 결제로 보되 눈으로 확인 */
	nameDiffers: Pair[];
	/** 가게·날짜는 비슷한데 금액이 다름 */
	amountDiffers: Pair[];
	/** 명세서에서는 취소됐는데 가계부에 결제로 남아 있음 */
	cancelledInStatement: Pair[];
	/** 가계부에 같은 결제가 하나 더 있음 (두 번 적었을 수 있음) */
	maybeDuplicate: LedgerRecord[];
	/** 명세서에만 있음 = 가계부에 빠뜨린 결제 */
	statementOnly: StatementLine[];
	/** 가계부에만 있음 (이 카드로 적은 기록만) */
	ledgerOnly: LedgerRecord[];
	/** 어느 카드인지 안 적힌 기록 중 못 맞춘 것. 다른 카드일 수 있어 따로 둠 */
	unknownCard: LedgerRecord[];
	/** 가계부를 쓰기 시작하기 전의 결제 (예전 할부 포함) */
	beforeLedger: StatementLine[];
	fees: StatementLine[];
	/** 원래 결제를 명세서와 가계부 어디에서도 못 찾은 취소 (지난달 결제 등) */
	cancelOnly: StatementLine[];
}

const DAY = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;

/** @param ledgerStart 가계부를 쓰기 시작한 날. 없으면 가장 이른 기록의 날짜 */
export function compareStatement(
	statement: Statement,
	records: LedgerRecord[],
	ledgerStart?: string,
): Comparison {
	const charges = statement.lines.filter((l) => l.kind !== "fee");
	const dates = charges.filter((l) => !l.laterInstallment).map((l) => l.date);
	const from = dates.reduce((a, b) => (a < b ? a : b), dates[0] ?? "");
	const to = dates.reduce((a, b) => (a > b ? a : b), dates[0] ?? "");
	const start = ledgerStart ?? records.reduce((a, r) => (r.date < a ? r.date : a), "9999-12-31");

	const cardOf = cardMatcher(statement);
	const mine = records.filter((r) => cardOf(r) !== "other");

	// 1. 결제와 그 취소를 양쪽에서 각각 먼저 지움 (가계부에서 원래 줄을 지웠어도 "빠짐"으로 세지 않게)
	const statementNet = settle(charges, (l) => l.merchant);
	const ledgerNet = settle(mine, (r) => r.merchantItems);

	// 2. 금액이 같고 하루 이내면 같은 결제. 기간 끝에서 하루 어긋난 기록도 후보에 넣음
	const near = ledgerNet.rest.filter(
		(r) =>
			dates.length > 0 &&
			((r.date >= addDays(from, -1) && r.date <= addDays(to, 1)) ||
				statementNet.rest.some((l) => l.laterInstallment && daysApart(l.date, r.date) <= 1)),
	);
	const pairs = pairUp(statementNet.rest, near, (r) => cardOf(r) === "same");
	const usedLines = new Set(pairs.map((p) => p.line));
	const usedRecords = new Set(pairs.map((p) => p.record));
	let lines = statementNet.rest.filter((l) => !usedLines.has(l));
	const take = (p: Pair) => {
		usedRecords.add(p.record);
		lines = lines.filter((l) => l !== p.line);
		return p;
	};

	// 3. 취소된 결제가 가계부에 남아 있는지. 원래 결제가 지난달일 수 있어 기록 전체에서 찾음
	const cancelledInStatement: Pair[] = [];
	const loneCancels = lines.filter((l) => l.kind === "cancel");
	for (const line of [...statementNet.settled, ...loneCancels]) {
		const record = ledgerNet.rest
			.filter(
				(r) =>
					!usedRecords.has(r) &&
					r.amount === Math.abs(line.amount) &&
					r.date <= addDays(line.date, 1) &&
					daysApart(r.date, line.date) <= 60 &&
					similarMerchant(line.merchant, r.merchantItems),
			)
			.sort((a, b) => (a.date < b.date ? 1 : -1))[0];
		if (record) cancelledInStatement.push(take({ line, record }));
	}
	const cancelOnly = lines.filter((l) => l.kind === "cancel");
	lines = lines.filter((l) => l.kind !== "cancel");

	// 4. 금액을 잘못 적은 기록
	const amountDiffers: Pair[] = [];
	for (const line of lines) {
		const record = near.find(
			(r) =>
				!usedRecords.has(r) &&
				r.amount > 0 &&
				daysApart(r.date, line.date) <= 1 &&
				similarMerchant(line.merchant, r.merchantItems),
		);
		if (record) amountDiffers.push(take({ line, record }));
	}

	const left = near.filter((r) => !usedRecords.has(r) && r.date >= from && r.date <= to);
	const maybeDuplicate = left.filter((r) =>
		pairs.some(
			(p) =>
				p.record.amount === r.amount &&
				daysApart(p.record.date, r.date) <= 1 &&
				similarMerchant(p.record.merchantItems, r.merchantItems),
		),
	);
	const rest = left.filter((r) => !maybeDuplicate.includes(r));
	const sameName = (p: Pair) => similarMerchant(p.line.merchant, p.record.merchantItems);
	return {
		from,
		to,
		ledgerStart: start,
		matched: pairs.filter(sameName),
		nameDiffers: pairs.filter((p) => !sameName(p)),
		amountDiffers,
		cancelledInStatement,
		maybeDuplicate,
		statementOnly: lines.filter((l) => l.date >= start),
		ledgerOnly: rest.filter((r) => cardOf(r) === "same"),
		unknownCard: rest.filter((r) => cardOf(r) === "unknown"),
		beforeLedger: lines.filter((l) => l.date < start),
		cancelOnly,
		fees: statement.lines.filter((l) => l.kind === "fee"),
	};
}

/** 기록의 결제수단 `카드(삼성1234)`가 이 명세서의 카드인지 */
function cardMatcher(statement: Statement) {
	const tails = [...new Set(statement.lines.map((l) => l.cardTail).filter((x) => x !== null))];
	return (r: LedgerRecord): "same" | "other" | "unknown" => {
		const method = r.paymentMethod.trim();
		if (method === "" || method === "모름" || method === "카드") return "unknown";
		const m = /^카드\((\D*)(\d{4})?\)$/.exec(method);
		if (!m) return "other"; // 현금, 입금 등
		const [, issuer, last4] = m;
		if (issuer && statement.issuer && issuer !== statement.issuer) return "other";
		if (last4 && tails.length) return tails.some((t) => last4.endsWith(t)) ? "same" : "other";
		return issuer && issuer === statement.issuer ? "same" : "unknown";
	};
}

/** 취소(음수)를 그 전에 있던 같은 금액·비슷한 가게의 가장 가까운 결제와 짝지어 지움 */
function settle<T extends { date: string; amount: number }>(items: T[], name: (item: T) => string) {
	const gone = new Set<T>();
	const settled: T[] = []; // 취소된 원래 결제
	for (const cancel of items.filter((i) => i.amount < 0)) {
		const original = items
			.filter(
				(i) =>
					!gone.has(i) &&
					i.amount === -cancel.amount &&
					i.date <= cancel.date &&
					similarMerchant(name(i), name(cancel)),
			)
			.sort((a, b) => (a.date < b.date ? 1 : -1))[0];
		if (!original) continue;
		gone.add(cancel).add(original);
		settled.push(original);
	}
	return { rest: items.filter((i) => !gone.has(i)), settled };
}

/**
 * 한 줄에 기록 하나씩 짝짓기. 가까운 후보부터 정하되, 남는 줄이 있으면 앞의 짝을 다른 후보로 옮겨서
 * 가능한 한 많이 맞춤 (날짜가 하루씩 밀린 같은 금액 결제가 이어질 때).
 */
function pairUp(
	lines: StatementLine[],
	records: LedgerRecord[],
	sureCard: (r: LedgerRecord) => boolean,
): Pair[] {
	const score = (l: StatementLine, r: LedgerRecord) =>
		(similarMerchant(l.merchant, r.merchantItems) ? 0 : 4) +
		daysApart(l.date, r.date) * 2 +
		(sureCard(r) ? 0 : 1);
	const candidates = new Map(
		lines.map((l) => [
			l,
			records
				.filter((r) => r.amount === l.amount && daysApart(l.date, r.date) <= 1)
				.sort((a, b) => score(l, a) - score(l, b)),
		]),
	);
	const owner = new Map<LedgerRecord, StatementLine>();
	const placed = new Set<StatementLine>();
	const all = lines.flatMap((line) => candidates.get(line)!.map((record) => ({ line, record })));
	all.sort((a, b) => score(a.line, a.record) - score(b.line, b.record));
	for (const { line, record } of all) {
		if (placed.has(line) || owner.has(record)) continue;
		owner.set(record, line);
		placed.add(line);
	}
	const assign = (line: StatementLine, seen: Set<LedgerRecord>): boolean => {
		for (const record of candidates.get(line)!) {
			if (seen.has(record)) continue;
			seen.add(record);
			const current = owner.get(record);
			if (current && !assign(current, seen)) continue;
			owner.set(record, line);
			return true;
		}
		return false;
	};
	for (const line of lines) if (!placed.has(line)) assign(line, new Set());
	return [...owner]
		.map(([record, line]) => ({ line, record }))
		.sort((a, b) => (a.line.date < b.line.date ? -1 : 1));
}

/** 비교용 가게 이름: 회사 표시·품목(괄호)·공백·기호를 뺌 */
export const cleanMerchant = (name: string): string =>
	name
		.toLowerCase()
		.replace(/주식회사|유한회사|\([^)]*\)|㈜/g, "")
		.replace(/[^\p{L}\p{N}]/gu, "");

/** 가게 이름 비교: 한쪽이 다른 쪽을 포함하거나 두 글자 조각이 많이 겹치면 비슷함 */
export function similarMerchant(a: string, b: string): boolean {
	const [x, y] = [cleanMerchant(a), cleanMerchant(b)];
	if (!x || !y) return false;
	if (x.includes(y) || y.includes(x)) return true;
	const grams = (s: string) =>
		new Set(Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
	const [p, q] = [grams(x), grams(y)];
	const common = [...p].filter((g) => q.has(g)).length;
	return (2 * common) / (p.size + q.size || 1) >= 0.4;
}

/**
 * 파일에 카드사가 없을 때: 일치한 결제 중 카드 끝자리까지 같은 기록의 `카드(삼성1234)`에서 카드사를 가져옴.
 * 카드사가 여러 개 나오면 정하지 않음
 */
export function issuerFromLedger(statement: Statement, records: LedgerRecord[]): string | null {
	const found = new Set<string>();
	for (const { line, record } of compareStatement(statement, records).matched) {
		const m = /^카드\((\D+)(\d{4})\)$/.exec(record.paymentMethod.trim());
		if (m && line.cardTail && m[2].endsWith(line.cardTail)) found.add(m[1]);
	}
	return found.size === 1 ? [...found][0] : null;
}
