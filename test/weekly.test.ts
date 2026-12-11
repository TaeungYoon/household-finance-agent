/** 주간 보고서 (F2): 기간 계산, 요약, 문구, AI 한마디 */
import { describe, expect, it } from "vite-plus/test";
import * as fmt from "../src/core/formatter.ts";
import type { LedgerRecord } from "../src/core/ledger.ts";
import { type LLMClient, type LLMResult, LLMUnavailable } from "../src/core/llm/base.ts";
import { lastWeek, summarizeWeek, weeklyComment } from "../src/core/weekly.ts";
import { sendWeeklyReports } from "../src/chat/registry.ts";

let row = 1;
const rec = (date: string, category: string, amount: number, payer = "철수"): LedgerRecord => ({
	rowNumber: ++row,
	date,
	payer,
	paymentMethod: "카드",
	merchantItems: "가게",
	category,
	amount,
	evidence: "",
	enteredAt: `${date} 12:00`,
	enteredBy: payer,
});

const RANGE = { start: "2026-12-06", end: "2026-12-12" };
const RECORDS = [
	rec("2026-12-06", "장보기", 50_000),
	rec("2026-12-08", "외식", 30_000, "영희"),
	rec("2026-12-12", "외식", 20_000),
	rec("2026-12-10", "외식", -5_000), // 취소
	rec("2026-12-13", "외식", 99_000), // 이번 주 아님 (일요일)
	rec("2026-12-01", "장보기", 40_000), // 지난주
	rec("2026-12-02", "육아", 10_000, "영희"), // 지난주
];

describe("기간 (지난 일~토)", () => {
	it.each([
		["2026-12-13", "2026-12-06", "2026-12-12"], // 일요일 → 어제까지
		["2026-12-14", "2026-12-06", "2026-12-12"], // 월요일
		["2026-12-12", "2026-11-29", "2026-12-05"], // 토요일 → 오늘은 아직 안 끝남
		["2027-01-03", "2026-12-27", "2027-01-02"], // 해 바뀜
	])("%s → %s ~ %s", (today, start, end) => {
		expect(lastWeek(today)).toEqual({ start, end });
	});
});

describe("요약", () => {
	it("합계·건수, 지난주, 분류별(취소 반영)·지난주 대비", () => {
		const s = summarizeWeek(RECORDS, RANGE);
		expect([s.total, s.count, s.previousTotal, s.previousCount]).toEqual([95_000, 4, 50_000, 2]);
		expect(s.categories).toEqual([
			{ name: "장보기", amount: 50_000, diff: 10_000 },
			{ name: "외식", amount: 45_000, diff: 45_000 },
		]);
	});
	it("분류는 상위 5개만", () => {
		const many = ["a", "b", "c", "d", "e", "f"].map((c, i) => rec("2026-12-07", c, (i + 1) * 1000));
		expect(summarizeWeek(many, RANGE).categories.map((c) => c.name)).toEqual([
			"f",
			"e",
			"d",
			"c",
			"b",
		]);
	});
});

describe("문구", () => {
	const TODAY = "2026-12-13";
	it("부부 합계만, 결제자 이름 없음", () => {
		const text = fmt.weeklyReportText(summarizeWeek(RECORDS, RANGE), TODAY, "외식이 늘었어요.");
		expect(text).toBe(
			[
				"📊 주간 가계부 (12/6 일 ~ 12/12 토)",
				"총지출 95,000원 (4건) · 지난주보다 45,000원 늘었어요 (+90%)",
				"🏷 분류별 (지난주 대비)",
				"• 장보기 50,000원 (+10,000)",
				"• 외식 45,000원 (+45,000)",
				"💬 외식이 늘었어요.",
			].join("\n"),
		);
		expect(text).not.toMatch(/철수|영희|남편|아내/);
	});
	it("줄었을 때, 지난주 기록이 없을 때, 이번 주 기록이 없을 때", () => {
		const less = summarizeWeek(
			[rec("2026-12-07", "외식", 10_000), rec("2026-11-30", "외식", 40_000)],
			RANGE,
		);
		expect(fmt.weeklyReportText(less, TODAY, null)).toContain(
			"지난주보다 30,000원 줄었어요 (−75%)",
		);
		const first = summarizeWeek([rec("2026-12-07", "외식", 10_000)], RANGE);
		expect(fmt.weeklyReportText(first, TODAY, null)).toContain("· 지난주 기록 없음");
		expect(fmt.weeklyReportText(summarizeWeek([], RANGE), TODAY, null)).toBe(
			"📊 주간 가계부 (12/6 일 ~ 12/12 토)\n지난주에는 기록된 지출이 없어요.",
		);
	});
	it("해가 바뀐 주는 연도를 붙임", () => {
		const range = lastWeek("2027-01-03");
		expect(fmt.weeklyReportText(summarizeWeek([], range), "2027-01-03", null)).toContain(
			"(2026-12-27 일 ~ 1/2 토)",
		);
	});
});

class OneAnswer implements LLMClient {
	readonly name = "one";
	requests: unknown[] = [];
	constructor(private answer: unknown) {}
	async generateStructured(request: unknown): Promise<LLMResult> {
		this.requests.push(request);
		if (this.answer instanceof Error) throw this.answer;
		return { data: this.answer, model: this.name, elapsedSeconds: 0 };
	}
}

describe("AI 한마디", () => {
	const summary = summarizeWeek(RECORDS, RANGE);
	it("숫자만 주고 결제자·가맹점은 주지 않음", async () => {
		const llm = new OneAnswer({ comment: " 외식이 늘었어요. " });
		expect(await weeklyComment(llm, summary)).toBe("외식이 늘었어요.");
		const sent = JSON.stringify(llm.requests);
		expect(sent).not.toMatch(/철수|영희|가게/);
		expect(sent).toContain("weekly_comment");
	});
	it("실패하거나 답이 이상하면 한마디 없음", async () => {
		expect(await weeklyComment(new OneAnswer(new LLMUnavailable("꺼짐")), summary)).toBeNull();
		expect(await weeklyComment(new OneAnswer({ comment: "" }), summary)).toBeNull();
		expect(await weeklyComment(new OneAnswer("문장"), summary)).toBeNull();
	});
});

describe("예약 실행", () => {
	it("등록된 채팅방마다 보내고, 하나가 실패해도 계속", async () => {
		const logs: string[] = [];
		const sentTo: string[] = [];
		const sent = await sendWeeklyReports(
			{ add: async () => {}, list: async () => ["telegram:-1", "telegram:-2", "telegram:-3"] },
			async (chat) => {
				if (chat === "telegram:-2") throw new Error("시트 오류");
				sentTo.push(chat);
			},
			(m) => logs.push(m),
		);
		expect([sent, sentTo]).toEqual([2, ["telegram:-1", "telegram:-3"]]);
		expect(logs[0]).toContain("주간 보고서 실패");
	});
});
