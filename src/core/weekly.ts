/**
 * 주간 보고서 (F2, FR-25): 지난 일요일~토요일 7일의 지출 요약.
 *
 * - 부부 합계만 보여 줍니다. 결제자(남편·아내)별로 나누지 않고, AI 한마디에도 결제자를 주지 않습니다.
 * - 지출내역만 씁니다(수입은 넣지 않음). 취소(음수)도 반영됩니다.
 * - AI 한마디에는 합계·분류별 숫자만 줍니다(가맹점·원문 없음). 실패하면 한마디 없이 보냅니다.
 */
import { addDays } from "./dates.ts";
import type { LedgerRecord } from "./ledger.ts";
import { type LLMClient, LLMError } from "./llm/base.ts";

export interface WeekRange {
	start: string; // 일요일 "YYYY-MM-DD"
	end: string; // 토요일 (포함)
}

/** 오늘(서울 날짜) 기준으로 가장 최근에 끝난 일~토 7일. 일요일이면 어제(토)까지 */
export function lastWeek(today: string): WeekRange {
	const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = 일요일
	const end = addDays(today, -(dow + 1));
	return { start: addDays(end, -6), end };
}

export interface CategoryLine {
	name: string;
	amount: number;
	diff: number; // 지난주보다 늘어난 금액 (줄면 음수)
}

export interface WeeklySummary {
	range: WeekRange;
	total: number;
	count: number;
	previousTotal: number;
	previousCount: number;
	/** 금액이 큰 순서로 상위 5개 */
	categories: CategoryLine[];
}

const TOP = 5;

function sumByCategory(records: LedgerRecord[]): Map<string, number> {
	const sums = new Map<string, number>();
	for (const r of records) sums.set(r.category, (sums.get(r.category) ?? 0) + r.amount);
	return sums;
}

/** 지출 기록 → 주간 요약 (순수 함수). 지난주는 range를 7일 앞당긴 기간 */
export function summarizeWeek(records: LedgerRecord[], range: WeekRange): WeeklySummary {
	const inRange = (r: LedgerRecord, from: string, to: string) => r.date >= from && r.date <= to;
	const thisWeek = records.filter((r) => inRange(r, range.start, range.end));
	const prevWeek = records.filter((r) =>
		inRange(r, addDays(range.start, -7), addDays(range.end, -7)),
	);
	const now = sumByCategory(thisWeek);
	const before = sumByCategory(prevWeek);
	const categories = [...now]
		.map(([name, amount]) => ({ name, amount, diff: amount - (before.get(name) ?? 0) }))
		.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
		.slice(0, TOP);
	const total = (rs: LedgerRecord[]) => rs.reduce((sum, r) => sum + r.amount, 0);
	return {
		range,
		total: total(thisWeek),
		count: thisWeek.length,
		previousTotal: total(prevWeek),
		previousCount: prevWeek.length,
		categories,
	};
}

export const WEEKLY_COMMENT_PROMPT = `너는 부부 공동 가계부의 주간 요약을 돕는다.
주어진 숫자만 보고 한국어 존댓말 1~2문장(80자 이내)으로 짧은 소감을 쓴다.
숫자를 지어내지 않고, 누가 썼는지는 말하지 않는다. 훈계하지 말고 담백하게 쓴다. JSON으로만 답한다.`;

/** AI 한마디. 숫자만 주고, 실패하거나 답이 이상하면 null */
export async function weeklyComment(
	llm: LLMClient,
	summary: WeeklySummary,
): Promise<string | null> {
	const facts = {
		이번주_총지출: summary.total,
		이번주_건수: summary.count,
		지난주_총지출: summary.previousTotal,
		분류별: summary.categories.map((c) => ({
			분류: c.name,
			금액: c.amount,
			지난주보다: c.diff,
		})),
	};
	try {
		const result = await llm.generateStructured({
			system: WEEKLY_COMMENT_PROMPT,
			userText: `이번 주 가계부 숫자:\n${JSON.stringify(facts)}`,
			jsonSchema: {
				type: "object",
				properties: { comment: { type: "string" } },
				required: ["comment"],
			},
			purpose: "weekly_comment",
		});
		const comment = (result.data as { comment?: unknown } | null)?.comment;
		if (typeof comment !== "string" || !comment.trim()) return null;
		return comment.trim().slice(0, 150);
	} catch (error) {
		if (error instanceof LLMError) return null;
		throw error;
	}
}
