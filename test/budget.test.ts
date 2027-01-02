/** 이번 달 예산 (B2, FR-34): 설정 탭 읽기, 요약 계산, /budget 대화 */
import { describe, expect, it } from "vite-plus/test";
import { budgetCrossed, parseBudgets, summarizeBudget } from "../src/core/budget.ts";
import * as fmt from "../src/core/formatter.ts";
import type { LedgerRecord } from "../src/core/ledger.ts";
import { DEFAULT_OUTPUT_CONFIG_ROWS, OUTPUT_CONFIG_TAB } from "../src/core/output.ts";
import { BUDGET_TAB, CATEGORY_TAB, LEDGER_TAB } from "../src/core/sheets.ts";
import { Harness, sample } from "./harness.ts";

let row = 1;
const rec = (date: string, category: string, amount: number): LedgerRecord => ({
	rowNumber: ++row,
	date,
	payer: "철수",
	paymentMethod: "카드",
	merchantItems: "가게",
	category,
	amount,
	evidence: "",
	enteredAt: `${date} 12:00`,
	enteredBy: "철수",
});
const same = (category: string) => category;

/** 템플릿의 설정 탭 모양: A열은 비어 있고 머리글은 4번째 줄, 합계는 맨 아래 */
const settings = (...budgets: [string, string][]) => [
	[],
	["", "⚙️ 가계부 기준 정보 및 월간 예산 설정"],
	[],
	["", "지출 카테고리", "월간 목표 예산", "수입 카테고리"],
	...budgets.map(([name, amount]) => ["", name, amount, "급여"]),
	["", "", "", ""],
	["", "월간 총 목표 예산", "₩9,999,999"],
];

describe("설정 탭의 예산 읽기", () => {
	it("합계 줄은 빼고, 빈 금액은 0", () => {
		expect(parseBudgets(settings(["식비", "₩800,000"], ["보험", ""]))).toEqual([
			{ name: "식비", budget: 800_000 },
			{ name: "보험", budget: 0 },
		]);
	});
	it("예산 표가 없거나 금액이 모두 비어 있으면 null", () => {
		expect(parseBudgets([["", "메모"]])).toBeNull();
		expect(parseBudgets(settings(["식비", ""]))).toBeNull();
	});
});

describe("요약", () => {
	const budgets = [
		{ name: "식비", budget: 600_000 },
		{ name: "자녀교육", budget: 1_000_000 },
		{ name: "보험", budget: 300_000 },
	];

	it("이번 달 기록만, 취소는 빼고, 예산에 없는 분류도 합계에 넣음", () => {
		const s = summarizeBudget(
			budgets,
			[
				rec("2026-12-31", "식비", 99_000), // 지난달
				rec("2027-01-02", "식비", 110_000),
				rec("2027-01-03", "식비", -10_000),
				rec("2027-01-03", "여행", 50_000),
			],
			"2027-01-05",
			same,
		);
		expect([s.budget, s.spent]).toEqual([1_900_000, 150_000]);
		expect(s.lines.at(-1)).toEqual({ name: "여행", budget: 0, spent: 50_000 });
		expect(s.daysLeft).toBe(27); // 5일 ~ 31일
		// 남은 175만 − 아직 안 낸 고정지출 130만
		expect(s.free).toBe(450_000);
		expect(s.forecast).toBeNull(); // 월초
	});

	it("월말 예상: 한 번에 내는 고정지출은 속도로 늘리지 않음", () => {
		const records = [rec("2027-01-02", "자녀교육", 1_000_000), rec("2027-01-05", "식비", 200_000)];
		const s = summarizeBudget(budgets, records, "2027-01-10", same);
		// 쓴 돈 120만 + 안 낸 보험 30만 + 생활비 하루 2만 × 21일
		expect(s.forecast).toBe(1_920_000);
		// 고정지출이 예산을 넘으면 넘은 만큼 생활비에서 줄어듦
		const over = summarizeBudget(
			budgets,
			[...records, rec("2027-01-06", "자녀교육", 100_000)],
			"2027-01-10",
			same,
		);
		expect(s.free - over.free).toBe(100_000);
	});

	it("2월과 말일", () => {
		expect(summarizeBudget(budgets, [], "2028-02-01", same).daysLeft).toBe(29);
		const last = summarizeBudget(budgets, [rec("2027-01-31", "식비", 1000)], "2027-01-31", same);
		expect([last.daysLeft, last.forecast]).toEqual([1, 1_301_000]);
	});
});

describe("문구", () => {
	const budgets = [
		{ name: "식비", budget: 600_000 },
		{ name: "생활용품", budget: 100_000 },
		{ name: "교통", budget: 100_000 },
		{ name: "보험", budget: 300_000 },
	];
	const records = [
		rec("2027-01-02", "식비", 100_000),
		rec("2027-01-03", "생활용품", 130_000),
		rec("2027-01-03", "교통", 80_000),
	];

	it("합계, 하루 생활비, 월말 예상, 분류별 상태(80%부터 주의, 넘으면 초과)", () => {
		expect(fmt.budgetText(summarizeBudget(budgets, records, "2027-01-10", same))).toBe(
			[
				"💰 1월 예산 (1/10까지)",
				"쓴 돈 310,000원 / 1,100,000원 (28%)",
				"남은 예산 790,000원",
				"아직 안 낸 고정지출을 빼면 하루 22,272원씩 쓸 수 있어요 (22일 남음)",
				"📈 이대로면 월말에 약 1,260,000원 (예산보다 160,000원 많아요)",
				"",
				"🟢 식비 500,000원 남음 (17%)",
				"🔴 생활용품 30,000원 초과 (130%)",
				"🟡 교통 20,000원 남음 (80%)",
				"🟢 보험 300,000원 남음 (0%)",
			].join("\n"),
		);
	});

	it("생활비를 다 썼을 때, 예산을 넘었을 때, 예산에 없는 분류", () => {
		const used = fmt.budgetText(
			summarizeBudget(budgets, [rec("2027-01-02", "식비", 850_000)], "2027-01-03", same),
		);
		expect(used).toContain("남은 예산 250,000원");
		expect(used).toContain("생활비로 쓸 수 있는 돈은 50,000원 넘게 썼어요");
		const over = fmt.budgetText(
			summarizeBudget(budgets, [rec("2027-01-02", "여행", 1_200_000)], "2027-01-03", same),
		);
		expect(over).toContain("예산을 100,000원 넘었어요");
		expect(over).toContain("🔴 여행 1,200,000원 (예산 없음)");
	});
});

const linked = async () => {
	const h = await Harness.create();
	await h.link();
	return h;
};
const addTab = (h: Harness, title: string, grid: string[][]) =>
	h.api.tabs.push({ title, sheetId: 900 + h.api.tabs.length, grid });

describe("/budget", () => {
	const spend = (h: Harness, category: string, amount: string) =>
		h.api
			.tab(LEDGER_TAB)
			.grid.push(["2025-11-20", "철수", "카드", "가게", category, amount, "", "", "철수"]);

	it("분류표 B열로 예산 분류에 맞추고, 대응이 없으면 출력설정의 기본 분류로. 시트 읽기 2번, 쓰기 없음", async () => {
		const h = await linked();
		addTab(
			h,
			BUDGET_TAB,
			settings(["외식/카페", "₩500,000"], ["기타 지출", "₩100,000"], ["보험", "₩300,000"]),
		);
		addTab(
			h,
			OUTPUT_CONFIG_TAB,
			DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		);
		h.api.tab(CATEGORY_TAB).grid = [
			["분류", "가계부 분류"],
			["외식", "외식/카페"],
		];
		spend(h, "외식", "200,000");
		spend(h, "처음 보는 분류", "30,000");
		h.api.calls = [];
		const { text } = await h.say({ command: "budget" });
		expect(h.api.readCalls).toBe(2);
		expect(h.api.writeCalls).toBe(0);
		expect(text).toContain("💰 11월 예산 (11/30까지)");
		expect(text).toContain("🟢 외식/카페 300,000원 남음 (40%)");
		expect(text).toContain("🟢 기타 지출 70,000원 남음 (30%)");
	});

	it("출력설정이 없어도 됨", async () => {
		const h = await linked();
		addTab(h, BUDGET_TAB, settings(["외식", "100,000"]));
		spend(h, "외식", "90,000");
		expect((await h.say({ command: "budget" })).text).toContain("🟡 외식 10,000원 남음 (90%)");
	});

	it("설정 탭이나 예산 표가 없으면 넣는 법 안내, 시트 연결 전이면 연결 안내", async () => {
		const h = await linked();
		expect((await h.say({ command: "budget" })).text).toBe(fmt.NO_BUDGET);
		addTab(h, BUDGET_TAB, [["", "다른 내용"]]);
		expect((await h.say({ command: "budget" })).text).toBe(fmt.NO_BUDGET);
		const fresh = await Harness.create();
		expect((await fresh.say({ command: "budget" })).text).toContain("새로 만들까요");
	});
});

describe("예산 알림 (B4)", () => {
	/** 카드 문자(맥도날드, 외식)를 기록. 전에 쓴 돈과 예산을 정해 둠 */
	const record = async (budget: string, before: string, name = "외식", date = "2025-11-20") => {
		const h = await linked();
		addTab(h, BUDGET_TAB, settings([name, budget]));
		h.api.tab(CATEGORY_TAB).grid = [
			["분류", "가계부 분류"],
			["외식", name],
		];
		h.api.tab(LEDGER_TAB).grid.push([date, "철수", "카드", "가게", "외식", before, "", "", "철수"]);
		const card = await h.say(sample("card_mcdonalds.txt"));
		const done = await h.press(card, "✅");
		const amount = Number(h.ledgerRows().at(-1)![5].replace(/,/g, ""));
		return { h, done, amount };
	};

	it("80%를 넘어선 순간과 예산을 넘어선 순간에만", async () => {
		const { amount } = await record("1,000,000", "0");
		const won = (n: number) => n.toLocaleString("en-US");
		const at80 = await record("100,000", won(80_000 - amount));
		expect(at80.done.text).toContain("\n🟡 외식 이번 달 예산의 80%를 썼어요 (20,000원 남음)");
		const over = await record("100,000", won(100_001 - amount));
		expect(over.done.text).toContain("\n🔴 외식 이번 달 예산을 1원 넘었어요 (100%)");
		// 덜 썼을 때, 이미 80%를 넘었을 때, 이미 초과했을 때는 조용히
		for (const before of [79_999 - amount, 80_000, 100_001])
			expect((await record("100,000", won(before))).done.text).not.toMatch(/예산/);
	});

	it("한 번에 내는 고정지출은 초과할 때만", async () => {
		const { amount } = await record("1,000,000", "0");
		const exact = await record("100,000", (100_000 - amount).toLocaleString("en-US"), "보험");
		expect(exact.done.text).not.toMatch(/예산/);
		const over = await record("100,000", "99,999", "보험");
		expect(over.done.text).toContain("🔴 보험 이번 달 예산을");
	});

	it("지난달에 쓴 돈은 세지 않고, 예산이 없으면 지금과 같음", async () => {
		expect((await record("100,000", "99,999", "외식", "2025-10-31")).done.text).not.toMatch(
			/예산을/,
		);
		const h = await linked();
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(done.text).not.toMatch(/예산/);
	});

	it("지난달 결제를 늦게 기록하면 알리지 않음", () => {
		const values = { settings: settings(["식비", "1,000"]), categories: [], config: [] };
		const late = rec("2026-12-31", "식비", 5000);
		expect(budgetCrossed(values, [late], late, "2027-01-02")).toBeNull();
		const now = rec("2027-01-02", "식비", 5000);
		expect(budgetCrossed(values, [late, now], now, "2027-01-02")?.spent).toBe(5000);
	});
});

describe("주간 보고서의 예산 (B4)", () => {
	const spend = (h: Harness, date: string, amount: string) =>
		h.api.tab(LEDGER_TAB).grid.push([date, "철수", "카드", "가게", "외식", amount, "", "", "철수"]);

	it("보고서와 같은 토요일까지의 그달 예산 한 줄", async () => {
		const h = await linked();
		addTab(h, BUDGET_TAB, settings(["외식", "100,000"]));
		spend(h, "2025-11-03", "20,000");
		spend(h, "2025-11-29", "30,000");
		spend(h, "2025-11-30", "40,000"); // 오늘(일요일)은 아직 안 셈
		const { text } = await h.say({ command: "weekly" });
		expect(text).toContain("\n💰 11월 예산 50,000원 / 100,000원 (50%, 11/29까지)\n💬");
	});

	it("일요일이 1일이면 지난달 결과, 지난주 기록이 없어도 보여 줌", async () => {
		const h = await linked();
		addTab(h, BUDGET_TAB, settings(["외식", "100,000"]));
		spend(h, "2026-01-05", "90,000");
		h.at = new Date("2026-02-01T00:05:00Z");
		expect((await h.say({ command: "weekly" })).text).toContain(
			"지난주에는 기록된 지출이 없어요.\n💰 1월 예산 90,000원 / 100,000원 (90%, 1/31까지)",
		);
	});
});
