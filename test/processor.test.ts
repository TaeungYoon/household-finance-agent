/** 채팅방 처리기: 줄 세우기, 처리 중 안내, 진행 메시지 교체, 상태 저장 (FR-16, FR-21, NFR-07) */
import { describe, expect, it } from "vite-plus/test";
import {
	type Channel,
	ChatProcessor,
	type KeyValue,
	type QueuedMessage,
} from "../src/chat/processor.ts";
import type { LLMImage } from "../src/core/llm/base.ts";
import { FakeLLM, loadSampleExpectations } from "./fakeLlm.ts";
import type { Reply } from "../src/core/types.ts";
import { YEONGHUI, CHAT, Harness, photo, sample, CHEOLSU } from "./harness.ts";

class FakeChannel implements Channel {
	sent: { ref: string; text: string; choices?: string[] }[] = [];
	edits: { ref: string; text: string }[] = [];
	private n = 0;
	async send(_chat: string, reply: Reply) {
		const ref = `m${++this.n}`;
		this.sent.push({ ref, text: reply.text, choices: reply.choices?.map((c) => c.label) });
		return ref;
	}
	async edit(_chat: string, ref: string, reply: Reply) {
		this.edits.push({ ref, text: reply.text });
		const msg = this.sent.find((m) => m.ref === ref);
		if (msg) msg.text = reply.text;
		return Boolean(msg);
	}
	async loadImage(ref: string): Promise<LLMImage> {
		return photo(ref);
	}
}

class MemoryKV implements KeyValue {
	map = new Map<string, unknown>();
	async get<T>(key: string) {
		return structuredClone(this.map.get(key)) as T | undefined;
	}
	async put<T>(key: string, value: T) {
		this.map.set(key, structuredClone(value));
	}
}

async function setup(delayMs = 0) {
	const h = await Harness.create(new FakeLLM(await loadSampleExpectations(), delayMs));
	const channel = new FakeChannel();
	const kv = new MemoryKV();
	const processor = new ChatProcessor(h.agent, channel, kv, { progressEveryMs: 40 });
	const run = async (item: Omit<QueuedMessage, "chatKey" | "userKey">, user = CHEOLSU) => {
		await processor.receive({ chatKey: CHAT, userKey: user, group: true, ...item });
		await processor.drain();
	};
	// 시트 연결
	await run({ command: "start" });
	await run({ action: "onboard:new" });
	await run({
		text: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit",
	});
	// 영희를 멤버로 승인 (G2-2)
	await run({ text: "안녕", userName: "영희" }, YEONGHUI);
	await run({ action: `joinok:${YEONGHUI}` });
	channel.sent = [];
	return { h, channel, kv, processor, run };
}

describe("채팅방 처리기", () => {
	it("카드 문자: 확인 카드를 보내고 상태를 저장 (재시작 후에도 버튼 동작)", async () => {
		const { h, channel, kv, run } = await setup();
		await run({ text: sample("card_mcdonalds.txt") });
		expect(channel.sent.at(-1)!.text).toContain("이렇게 기록할까요");
		const stored = (await kv.get<{ drafts: Record<string, unknown> }>("chat"))!;
		expect(Object.keys(stored.drafts)).toEqual(["d1"]);

		// 처리기를 새로 만들어도(재시작) 저장된 초안으로 기록됨
		const fresh = new ChatProcessor(h.agent, channel, kv);
		await fresh.receive({ chatKey: CHAT, userKey: CHEOLSU, action: "confirm:d1" });
		await fresh.drain();
		expect(channel.sent.at(-1)!.text).toContain("기록했어요 ✅");
	});

	it("영수증: '읽는 중'을 먼저 보내고, 결과로 바꾸며, 오래 걸리면 갱신 (FR-16)", async () => {
		const { channel, run } = await setup(120);
		await run({ imageRef: "receipt_happy_mart.png" }, YEONGHUI);
		expect(channel.sent).toHaveLength(1); // 진행 메시지 하나가 결과로 바뀜
		expect(channel.edits.some((e) => e.text.includes("⏱ 아직 읽고 있어요"))).toBe(true);
		expect(channel.sent[0].text).toContain("이렇게 기록할까요");
		expect(channel.sent[0].text).toContain("행복마트");
	});

	it("처리 중에 들어온 입력은 순서 안내 후 차례대로 (FR-21)", async () => {
		const { channel, processor } = await setup(50);
		await processor.receive({
			chatKey: CHAT,
			userKey: CHEOLSU,
			imageRef: "receipt_happy_mart.png",
		});
		await processor.receive({
			chatKey: CHAT,
			userKey: YEONGHUI,
			text: sample("card_mcdonalds.txt"),
		});
		expect(channel.sent.map((m) => m.text)).toEqual([
			"🧾 영수증 읽는 중이에요… (10초쯤 걸려요)",
			"⏳ 앞의 내역을 읽고 있어요. 순서대로 처리할게요.",
		]);
		await processor.drain();
		expect(channel.sent[0].text).toContain("행복마트"); // 첫 번째 결과가 영수증
		expect(channel.sent[1].text).toContain("맥도날드"); // 두 번째 결과가 카드 문자
	});

	it("멤버가 아닌 사람: '읽는 중' 없이 승인 질문 한 번만, 그 뒤로는 답 없음 (G2-2)", async () => {
		const { channel, run } = await setup();
		await run({ text: sample("card_mcdonalds.txt"), userName: "민수" }, "telegram:999");
		expect(channel.sent.map((m) => m.text)).toEqual([
			expect.stringContaining("민수님이 이 가계부를 같이 쓰고 싶어 해요"),
		]);
		await run({ imageRef: "receipt_happy_mart.png" }, "telegram:999");
		expect(channel.sent).toHaveLength(1);
	});

	it("예상하지 못한 오류는 안내하고 다음 입력은 계속 처리", async () => {
		const { h, channel, kv } = await setup();
		const logs: string[] = [];
		const broken = new ChatProcessor(
			h.agent,
			{
				...channel,
				send: channel.send.bind(channel),
				edit: channel.edit.bind(channel),
				loadImage: async () => {
					throw new Error("사진 받기 실패");
				},
			},
			kv,
			{ log: (m) => logs.push(m) },
		);
		await broken.receive({ chatKey: CHAT, userKey: CHEOLSU, imageRef: "x" });
		await broken.receive({ chatKey: CHAT, userKey: CHEOLSU, text: sample("card_mcdonalds.txt") });
		await broken.drain();
		expect(channel.sent.map((m) => m.text).join("\n")).toContain("처리하다가 문제가 생겼어요");
		expect(channel.sent.at(-1)!.text).toContain("맥도날드");
		expect(logs[0]).toContain("사진 받기 실패");
		expect(await kv.get("queue")).toEqual([]);
	});

	it("처리 도중 재시작된 입력은 다시 처리하지 않고 확인을 부탁함 (중복 기록 방지, R3)", async () => {
		const { h, channel, kv, run } = await setup();
		await run({ text: sample("card_mcdonalds.txt") });
		// [기록] 버튼을 처리하던 중 객체가 멈춘 상황: 줄 맨 앞에 "시작함" 표시가 남아 있음
		await kv.put("queue", [
			{ chatKey: CHAT, userKey: CHEOLSU, action: "confirm:d1", started: true },
			{ chatKey: CHAT, userKey: CHEOLSU, text: "오늘 저녁 뭐 먹지?" },
		]);
		const logs: string[] = [];
		const restarted = new ChatProcessor(h.agent, channel, kv, { log: (m) => logs.push(m) });
		await restarted.drain();
		expect(channel.sent.at(-2)!.text).toContain("처리하다가 중단됐어요");
		expect(channel.sent.at(-1)!.text).toContain("지출 내역이 아닌 것 같아요"); // 다음 입력은 계속
		expect(h.ledgerRows()).toHaveLength(0); // 다시 기록하지 않음
		expect(logs[0]).toContain("건너뜀");
		expect(await kv.get("queue")).toEqual([]);
	});

	it("처리를 시작하면 줄 맨 앞 입력에 표시를 남김", async () => {
		const { h, channel, kv } = await setup();
		let seen: unknown;
		const spy = new ChatProcessor(
			h.agent,
			{
				...channel,
				send: async (chat, reply) => {
					seen ??= await kv.get("queue");
					return channel.send(chat, reply);
				},
				edit: channel.edit.bind(channel),
				loadImage: channel.loadImage.bind(channel),
			},
			kv,
		);
		await spy.receive({ chatKey: CHAT, userKey: CHEOLSU, text: sample("card_mcdonalds.txt") });
		await spy.drain();
		expect(seen).toEqual([
			{ chatKey: CHAT, userKey: CHEOLSU, text: sample("card_mcdonalds.txt"), started: true },
		]);
	});
});

describe("주간 보고서 알람 (F2, G3-2b)", () => {
	/** 2025-11-30(일) 18:05 서울 → 다음 보고서는 12/7(일) 9:00~9:10 */
	const NEXT_SUNDAY_9 = Date.parse("2025-12-07T00:00:00Z");

	it("시트를 연결한 뒤에야 알람을 걸고, 다음 일요일 9:00~9:10 사이", async () => {
		const h = await Harness.create(new FakeLLM(await loadSampleExpectations()));
		const processor = new ChatProcessor(h.agent, new FakeChannel(), new MemoryKV());
		const run = async (item: Omit<QueuedMessage, "chatKey" | "userKey">) => {
			await processor.receive({ chatKey: CHAT, userKey: CHEOLSU, ...item });
			await processor.drain();
		};
		await run({ command: "start" }); // 아직 연결 전
		expect(await processor.weeklyTick(h.at.getTime())).toBeNull();

		const { processor: linked, h: h2 } = await setup();
		const at = (await linked.weeklyTick(h2.at.getTime()))!;
		expect(at).toBeGreaterThanOrEqual(NEXT_SUNDAY_9);
		expect(at).toBeLessThan(NEXT_SUNDAY_9 + 10 * 60_000);
		expect(await linked.weeklyTick(h2.at.getTime() + 60_000)).toBe(at); // 그 전에는 같은 시각
	});
	it("시각이 되면 보내고 다음 주 알람, 같은 주는 한 번만", async () => {
		const { h, channel, processor } = await setup();
		const at = (await processor.weeklyTick(h.at.getTime()))!;
		h.at = new Date(at);
		const next = await processor.weeklyTick(at);
		expect(channel.sent.at(-1)!.text).toContain("📊 주간 가계부 (11/30 일 ~ 12/6 토)");
		expect(next).toBe(at + 7 * 86_400_000);
		expect(await processor.sendWeekly(CHAT)).toBe(false); // 알람 재시도: 같은 주
		expect(channel.sent).toHaveLength(1);
	});
	it("보내다 실패해도 다음 주 알람은 걸림", async () => {
		const { h, channel, processor } = await setup();
		const at = (await processor.weeklyTick(h.at.getTime()))!;
		h.at = new Date(at);
		channel.send = async () => {
			throw new Error("텔레그램 오류");
		};
		expect(await processor.weeklyTick(at)).toBe(at + 7 * 86_400_000);
	});
	it("가구당 한 곳: 단톡방이 있으면 1:1 채팅방에는 안 보냄", async () => {
		const { h, processor } = await setup(); // 단톡방 CHAT
		const DM = CHEOLSU; // 철수의 1:1 채팅방 (같은 가구)
		const household = [...h.households.households.keys()][0];
		await h.households.attachChat(household, DM); // 나중에 연결한 1:1 (다른 채팅방에서 쓰기)
		const dm = new ChatProcessor(h.agent, new FakeChannel(), new MemoryKV());
		expect(await h.households.reportChat(household)).toBe(CHAT);
		expect(await dm.sendWeekly(DM)).toBe(false);
		expect(await processor.sendWeekly(CHAT)).toBe(true);
	});
});

describe("채팅방 상태 비우기 (G6-1)", () => {
	it("forget(): 시트 연결·확인 대기 카드를 비우고 주간 보고서 알람을 멈춤", async () => {
		const { h, kv, processor, run } = await setup();
		await run({ text: "[Web발신]\n삼성1234승인 홍길동\n10,000원 일시불\n11/30 18:00 맥도날드" });
		expect(Object.keys((await processor.loadChat()).drafts)).not.toHaveLength(0);
		expect(await processor.weeklyTick(h.at.getTime())).not.toBeNull();

		await processor.forget();
		const chat = await processor.loadChat();
		expect(chat.link).toBeNull();
		expect(chat.drafts).toEqual({});
		expect(await kv.get("chatKey")).toBe("");
		expect(await processor.weeklyTick(h.at.getTime())).toBeNull();
	});
});
