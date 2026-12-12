/** 사용 기록: D1 저장(PC에서 흉내 낸 D1)과 보고서 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { buildReport, D1UsageLog, FORGOTTEN_CHAT, type UsageEvent } from "../src/core/usage.ts";

const event = (at: string, o: Partial<UsageEvent> = {}): UsageEvent => ({
	at,
	chat: "telegram:-100",
	outcome: "recorded",
	source: "card_text",
	model: "m",
	extractSeconds: 3,
	asked: [],
	touched: [],
	duplicateAsked: false,
	...o,
});

describe("D1 사용 기록", () => {
	it("쓰고 읽기, 날짜로 거르기", async () => {
		const log = new D1UsageLog((env as unknown as { USAGE_DB: D1Database }).USAGE_DB);
		await log.write(
			event("2026-12-01T10:00", {
				touched: ["category"],
				asked: ["category"],
				inputTokens: 100,
				outputTokens: 20,
			}),
		);
		await log.write(event("2026-12-05T10:00", { outcome: "not_expense", source: "text" }));
		const all = await log.read();
		expect(all.map((e) => [e.at, e.outcome, e.touched, e.inputTokens])).toEqual([
			["2026-12-01T10:00", "recorded", ["category"], 100],
			["2026-12-05T10:00", "not_expense", [], undefined],
		]);
		expect((await log.read("2026-12-03")).map((e) => e.outcome)).toEqual(["not_expense"]);
	});

	it("가구를 지우면 채팅방 ID만 지우고 숫자는 남김 (G6-1)", async () => {
		const log = new D1UsageLog((env as unknown as { USAGE_DB: D1Database }).USAGE_DB);
		await log.write(event("2027-01-01T10:00", { chat: "telegram:-501" }));
		await log.write(event("2027-01-01T11:00", { chat: "telegram:-502" }));
		await log.forget(["telegram:-501"]);
		await log.forget([]); // 아무 일도 없음
		expect((await log.read("2027-01-01")).map((e) => [e.chat, e.outcome])).toEqual([
			[FORGOTTEN_CHAT, "recorded"],
			["telegram:-502", "recorded"],
		]);
	});
});

describe("보고서", () => {
	it("통과 판정, 고친 값, 사용한 날", () => {
		const events = [
			...Array.from({ length: 9 }, (_, i) =>
				event(`2026-12-${String(i + 1).padStart(2, "0")}T12:00`),
			),
			event("2026-12-10T12:00", { touched: ["category"] }),
		];
		const report = buildReport(events, "2026-12-10");
		expect(report).toContain("기록 10건 중 그대로 9건 → 90% ✅ 통과");
		expect(report).toContain("분류 1건");
		expect(report).toContain("10일 중 10일 사용");
		expect(report).toContain("4일 남음");
	});
	it("미달, 느린 영수증, 판단 보류, 빈 기록", () => {
		const events = [
			...Array.from({ length: 5 }, () => event("2026-12-01T10:00", { touched: ["amount"] })),
			...Array.from({ length: 5 }, () => event("2026-12-01T11:00")),
			event("2026-12-01T12:00", { source: "receipt", extractSeconds: 45 }),
		];
		const report = buildReport(events, "2026-12-01");
		expect(report).toContain("기록 11건 중 그대로 6건 → 55% ❌ 미달");
		expect(report).toContain("⚠️ 영수증 사진: 평균 45.0초");
		expect(buildReport(events.slice(0, 3), "2026-12-01")).toContain("판단 보류");
		expect(buildReport([], "2026-12-01")).toContain("아직 사용 기록이 없어요");
	});
	it("오늘 Workers AI 사용량", () => {
		const report = buildReport(
			[event("2026-12-01T10:00", { inputTokens: 1_000_000, outputTokens: 0 })],
			"2026-12-01",
		);
		expect(report).toContain("약 24545 neurons");
	});
});
