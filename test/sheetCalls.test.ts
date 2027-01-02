/**
 * 구글 시트 요청 수 (G3-2). 서비스 계정 하나가 모든 가구의 시트를 다루므로 구글 한도
 * (분당 읽기 60·쓰기 60)를 서비스 전체가 같이 씀. 흐름마다 요청 수를 고정해 늘어나지 않게 함.
 */
import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_OUTPUT_CONFIG_ROWS, OUTPUT_CONFIG_TAB } from "../src/core/output.ts";
import { BUDGET_TAB, CATEGORY_TAB } from "../src/core/sheets.ts";
import { Harness, sample } from "./harness.ts";

const OUT = "일일 가계부";
const HEAD = ["", "날짜", "구분", "사용자", "카테고리", "내역", "결제수단", "금액", "메모"];

const linked = async (withOutput: boolean) => {
	const h = await Harness.create();
	await h.link();
	if (withOutput) {
		h.api.tab(OUT).grid = [["", "🏡 가계부"], ["", "카테고리"], HEAD];
		h.api.tabs.push({
			title: OUTPUT_CONFIG_TAB,
			sheetId: 900,
			grid: DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		});
		h.api.tab(CATEGORY_TAB).grid = [
			["분류", "가계부 분류"],
			["외식", "외식/카페"],
		];
	}
	h.api.calls = [];
	return h;
};

/** 이 흐름 동안의 요청 수 */
async function count(h: Harness, run: () => Promise<unknown>) {
	h.api.calls = [];
	h.api.reads = [];
	await run();
	return { reads: h.api.readCalls, writes: h.api.writeCalls, calls: [...h.api.calls] };
}

describe("기록 한 건의 시트 요청 수", () => {
	it("카드 문자 → 확인 카드: 분류표 한 번", async () => {
		const h = await linked(true);
		expect((await count(h, () => h.say(sample("card_mcdonalds.txt")))).reads).toBe(1);
	});
	it("기록 (출력설정 없음)", async () => {
		const h = await linked(false);
		const card = await h.say(sample("card_mcdonalds.txt"));
		const n = await count(h, () => h.press(card, "✅"));
		expect(n).toMatchObject({ reads: 3, writes: 1 }); // 지출내역 · 탭 목록 · 지출내역
	});
	it("기록 (출력 탭 반영)", async () => {
		const h = await linked(true);
		const card = await h.say(sample("card_mcdonalds.txt"));
		const n = await count(h, () => h.press(card, "✅"));
		// 지출내역(중복 확인) · 탭 목록 · [지출내역+출력설정+분류표] 한 번 · 출력 탭 (G3-2 전에는 6)
		expect(n).toMatchObject({ reads: 4, writes: 3 });
		expect(n.calls.filter((c) => c === "batchGetValues")).toHaveLength(1);
	});
	it("방금 기록 취소 (출력 탭 반영)", async () => {
		const h = await linked(true);
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const ask = await h.press(done, "↩️");
		const n = await count(h, () => h.press(ask, "🗑"));
		expect(n).toMatchObject({ reads: 5, writes: 3 }); // G3-2 전에는 7
	});
	it("/sync", async () => {
		const h = await linked(true);
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const n = await count(h, () => h.say({ command: "sync" }));
		expect(n).toMatchObject({ reads: 3, writes: 2 }); // G3-2 전에는 5
	});
	it("수입 기록 (출력 탭 반영): 수입내역·지출내역도 같은 요청으로", async () => {
		const h = await linked(true);
		const card = await h.say(sample("deposit_kb_salary.txt"));
		await h.press(card, "✅"); // 수입내역 탭 만들기 (처음 한 번)
		const again = await h.say(sample("deposit_kb_salary.txt"));
		const dup = await h.press(again, "✅");
		const n = await count(h, () => h.press(dup, "다른 입금"));
		expect(n.calls.filter((c) => c === "batchGetValues")).toHaveLength(1);
		expect(h.api.reads).toEqual(
			expect.arrayContaining(["'수입내역'!A:I", "'지출내역'!A:I", "'분류표'!A:D"]),
		);
	});
	it("예산 알림(B4)이 있어도 기록할 때 요청 수는 그대로", async () => {
		const h = await linked(true);
		h.api.tabs.push({
			title: BUDGET_TAB,
			sheetId: 901,
			grid: [
				["", "지출 카테고리", "월간 목표 예산"],
				["", "외식/카페", "1,000"],
			],
		});
		const card = await h.say(sample("card_mcdonalds.txt"));
		let text = "";
		const n = await count(h, async () => {
			text = (await h.press(card, "✅")).text;
		});
		expect(text).toContain("🔴 외식/카페 이번 달 예산을");
		expect(n).toMatchObject({ reads: 4, writes: 3 });
	});
	it("/weekly: 탭 목록 · [지출내역+예산] 한 번 (B4)", async () => {
		const h = await linked(true);
		expect(await count(h, () => h.say({ command: "weekly" }))).toMatchObject({
			reads: 2,
			writes: 0,
		});
	});
});
