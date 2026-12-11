/** 비용 보호 (G3): 가구별·전체 하루 한도, 비상 스위치, 연결 전·멤버 아님이면 AI 안 부름 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { D1QuotaStore } from "../src/chat/quota.ts";
import { isPaused, parseLimit } from "../src/config.ts";
import * as fmt from "../src/core/formatter.ts";
import type { Limits } from "../src/core/quota.ts";
import { MemoryQuotaStore, takeQuota } from "../src/core/quota.ts";
import { buildReport } from "../src/core/usage.ts";
import type { FakeLLM } from "./fakeLlm.ts";
import { CHAT, Harness, photo, sample, STRANGER } from "./harness.ts";

const MINSU = "telegram:333";

/** 연결된 가구 + 한도·비상 스위치 */
async function guarded(guard: { limits?: Partial<Limits>; paused?: boolean }) {
	const h = await Harness.create();
	await h.link();
	h.agent = h.makeAgent(h.llm, undefined, guard);
	return h;
}
const aiCalls = (h: Harness) => (h.llm as FakeLLM).requests.length;

describe("가구별 하루 한도", () => {
	it("글은 한도까지 처리하고, 넘으면 AI를 부르지 않고 안내", async () => {
		const h = await guarded({ limits: { text: 2 } });
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toContain("맥도날드");
		expect((await h.say(sample("card_coupang.txt"))).text).not.toContain("오늘은 더");
		const before = aiCalls(h);
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toBe(fmt.dailyLimitText("text", 2));
		expect(aiCalls(h)).toBe(before);
		expect(h.usage.events.at(-1)?.outcome).toBe("limited");
	});

	it("사진과 글은 따로 셈", async () => {
		const h = await guarded({ limits: { photo: 1 } });
		await h.say({ image: photo("receipt_happy_mart.png") });
		expect((await h.say({ image: photo("receipt_happy_mart.png") })).text).toBe(
			fmt.dailyLimitText("photo", 1),
		);
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toContain("맥도날드");
	});

	it("다음 날이면 다시 처리", async () => {
		const h = await guarded({ limits: { text: 1 } });
		await h.say(sample("card_mcdonalds.txt"));
		expect((await h.say(sample("card_coupang.txt"))).text).toContain("오늘은 더");
		h.at = new Date(h.at.getTime() + 86_400_000);
		expect((await h.say(sample("card_coupang.txt"))).text).not.toContain("오늘은 더");
	});

	it("한도에 걸려도 확인 카드 버튼과 수정 대기는 그대로", async () => {
		const h = await guarded({ limits: { text: 1 } });
		const card = await h.say(sample("card_mcdonalds.txt"));
		await h.press(card, "✏️");
		const blocked = await h.say("분류는 육아야");
		expect(blocked.text).toBe(fmt.dailyLimitText("text", 1));
		expect(h.data.awaitingCorrection).toBe("d1"); // 내일 다시 고칠 수 있게 남겨 둠
		expect((await h.press(card, "✅")).text).toContain("기록했어요");
		expect(h.ledgerRows()).toHaveLength(1);
	});

	it("가구마다 따로 셈 (다른 가구는 막히지 않음)", async () => {
		const quota = new MemoryQuotaStore();
		const limits = { photo: 30, text: 1, total: 0 };
		expect(await takeQuota(quota, limits, "a", "2025-11-30", "text")).toEqual({ ok: true });
		expect(await takeQuota(quota, limits, "a", "2025-11-30", "text")).toEqual({
			ok: false,
			reason: "household",
		});
		expect(await takeQuota(quota, limits, "b", "2025-11-30", "text")).toEqual({ ok: true });
	});
});

describe("전체 하루 한도", () => {
	it("모든 가구 합계가 넘으면 '오늘은 바빠요' 안내", async () => {
		const h = await guarded({ limits: { total: 1 } });
		await h.say(sample("card_mcdonalds.txt"));
		expect((await h.say(sample("card_coupang.txt"))).text).toBe(fmt.SERVICE_BUSY);
	});

	it("가구 한도에 걸린 건은 전체 수에 넣지 않음", async () => {
		const quota = new MemoryQuotaStore();
		const limits = { photo: 30, text: 1, total: 2 };
		await takeQuota(quota, limits, "a", "d", "text");
		await takeQuota(quota, limits, "a", "d", "text"); // 가구 한도
		expect(await takeQuota(quota, limits, "b", "d", "text")).toEqual({ ok: true });
	});
});

describe("비상 스위치 (SERVICE_PAUSED)", () => {
	it("켜면 새 내역은 AI 없이 안내만, 기다리던 카드 버튼과 명령은 그대로", async () => {
		const h = await Harness.create();
		await h.link();
		const card = await h.say(sample("card_mcdonalds.txt"));
		h.agent = h.makeAgent(h.llm, undefined, { paused: true });
		const before = aiCalls(h);
		expect((await h.say(sample("card_coupang.txt"))).text).toBe(fmt.PAUSED);
		expect((await h.say({ image: photo("receipt_happy_mart.png") })).text).toBe(fmt.PAUSED);
		expect(aiCalls(h)).toBe(before);
		expect((await h.press(card, "✅")).text).toContain("기록했어요");
		expect((await h.say({ command: "sheet" })).text).toContain("docs.google.com");
		expect(h.usage.events.filter((e) => e.outcome === "paused")).toHaveLength(2);
	});

	it("켜면 주간 보고서는 AI 한마디 없이", async () => {
		const h = await Harness.create();
		await h.link();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		h.at = new Date("2025-12-07T00:00:00Z"); // 다음 주 일요일 9시
		h.agent = h.makeAgent(h.llm, undefined, { paused: true });
		const before = aiCalls(h);
		const report = await h.agent.weeklyReport(CHAT, h.data);
		expect(report?.reply.text).toContain("지난주");
		expect(aiCalls(h)).toBe(before);
	});

	it("설정 값 읽기", () => {
		expect(isPaused("on")).toBe(true);
		expect(isPaused(" ON ")).toBe(true);
		expect(isPaused("")).toBe(false);
		expect(isPaused(undefined)).toBe(false);
		expect(isPaused("off")).toBe(false);
		expect(parseLimit("300", "X")).toBe(300);
		expect(parseLimit("", "X")).toBe(0);
		expect(parseLimit(undefined, "X")).toBe(0);
		expect(() => parseLimit("많이", "X")).toThrow("X");
		expect(() => parseLimit("-1", "X")).toThrow("X");
	});
});

describe("한도를 세지 않는 경우 (AI도 안 부름)", () => {
	it("시트 연결 전, 멤버가 아닌 사람, 베타 명단 밖의 사람", async () => {
		const h = await Harness.create();
		await h.say(sample("card_mcdonalds.txt")); // 연결 전
		await h.send({ text: sample("card_mcdonalds.txt") }, STRANGER); // 명단 밖 (가구 없는 방)
		await h.link();
		await h.send({ text: sample("card_mcdonalds.txt"), userName: "민수" }, MINSU); // 승인 전
		expect(aiCalls(h)).toBe(0);
		expect(h.quota.counts.size).toBe(0);
	});

	it("명령·버튼은 세지 않음", async () => {
		const h = await guarded({ limits: { text: 1 } });
		await h.say({ command: "sheet" });
		await h.say({ command: "delete" });
		expect(h.quota.counts.size).toBe(0);
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toContain("맥도날드");
	});
});

describe("사용 보고서", () => {
	it("한도·쉬는 중으로 막은 건을 따로 보여 줌", () => {
		const base = {
			chat: CHAT,
			source: "text",
			model: "",
			extractSeconds: 0,
			asked: [],
			touched: [],
			duplicateAsked: false,
		};
		const text = buildReport(
			[
				{ ...base, at: "2025-11-30T10:00", outcome: "limited" },
				{ ...base, at: "2025-11-30T10:01", outcome: "paused" },
			],
			"2025-11-30",
		);
		expect(text).toContain("하루 한도로 막음 1건");
		expect(text).toContain("쉬는 중이라 막음 1건");
		expect(text).not.toContain("그 밖의 문자: 평균"); // 처리 시간에 넣지 않음
	});
});

describe("D1 저장소", () => {
	const db = () => (env as unknown as { USAGE_DB: D1Database }).USAGE_DB;

	it("하루·칸마다 세고, 오래된 줄을 지움", async () => {
		const store = new D1QuotaStore(db());
		expect(await store.add("h1", "2025-11-20", "text")).toBe(1);
		expect(await store.add("h1", "2025-11-20", "text")).toBe(2);
		expect(await store.add("h1", "2025-11-20", "photo")).toBe(1);
		expect(await store.add("h1", "2025-11-30", "text")).toBe(1);
		await store.prune("2025-11-23");
		expect(await store.add("h1", "2025-11-20", "text")).toBe(1); // 지워져서 다시 1부터
		expect(await store.add("h1", "2025-11-30", "text")).toBe(2);
	});
});
