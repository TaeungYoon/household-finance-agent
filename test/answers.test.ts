import { describe, expect, it } from "vite-plus/test";
import {
	amountMatchesEvidence,
	koreanAmounts,
	parseAmountAnswer,
	parseDateAnswer,
} from "../src/core/answers.ts";
import { addDays, isValidDate, makeDate, normalizeTime, nowIn } from "../src/core/dates.ts";

const TODAY = "2025-11-30";

describe("금액 답", () => {
	it.each([
		["12,000", 12000],
		["12000원", 12000],
		[" 3,500 원", 3500],
		["₩8,000", 8000],
		["1만2천원", 12000],
		["5천원", 5000],
		["만원", null],
		["0", null],
		["모르겠어", null],
		["", null],
	])("%j → %j", (text, expected) => {
		expect(parseAmountAnswer(text)).toBe(expected);
	});
});

describe("날짜 답", () => {
	it.each([
		["오늘", "2025-11-30"],
		["어제", "2025-11-29"],
		["그저께", "2025-11-28"],
		["11/29", "2025-11-29"],
		["11월 29일", "2025-11-29"],
		["29일", "2025-11-29"],
		["2025-11-01", "2025-11-01"],
		["12/25", "2024-12-25"],
		["2025-12-25", null],
		["31일", "2025-10-31"],
		["모레", null],
		["13/40", null],
	])("%j → %j", (text, expected) => {
		expect(parseDateAnswer(text, TODAY)).toBe(expected);
	});
});

describe("금액과 근거", () => {
	it("대조", () => {
		expect(amountMatchesEvidence(7800, "합계 7,800")).toBe(true);
		expect(amountMatchesEvidence(6000, "합계 8,500")).toBe(false);
		expect(amountMatchesEvidence(5000, "딸기 1팩")).toBe(true);
		expect(amountMatchesEvidence(null, "합계 8,500")).toBe(true);
		expect(amountMatchesEvidence(3_800_000, "380만원")).toBe(true);
		expect(amountMatchesEvidence(380, "380만원")).toBe(false);
	});
	it("글 속의 만 단위 금액 (E2)", () => {
		expect(koreanAmounts("월급 380만원 들어왔어")).toEqual([
			{ value: 3_800_000, phrase: "380만원" },
		]);
		expect(koreanAmounts("상여 1,200만 원").map((k) => k.value)).toEqual([12_000_000]);
		expect(koreanAmounts("용돈 1만2천원").map((k) => k.value)).toEqual([12_000]);
		expect(koreanAmounts("3시에 10,000원")).toEqual([]);
	});
});

describe("날짜 도우미", () => {
	it("있는 날짜만", () => {
		expect(makeDate(2025, 2, 29)).toBeNull();
		expect(makeDate(2024, 2, 29)).toBe("2024-02-29");
		expect(isValidDate("2025-11-31")).toBe(false);
		expect(addDays("2025-01-01", -1)).toBe("2024-12-31");
	});
	it("시각 정리", () => {
		expect(normalizeTime("18:00:00+00:00")).toBe("18:00");
		expect(normalizeTime("저녁")).toBeNull();
	});
	it("서울 시간", () => {
		expect(nowIn("Asia/Seoul", new Date("2025-11-30T15:30:00Z"))).toEqual({
			date: "2025-12-01",
			time: "00:30",
			stamp: "2025-12-01 00:30",
		});
	});
});
