/** 운영 도구 (G6-2): 오류 알림, /announce 공지, 공개 지표 */
import { describe, expect, it } from "vite-plus/test";
import { parseAdmins } from "../src/config.ts";
import { MAX_TEXT } from "../src/core/agent.ts";
import { ChatProcessor, type Channel, type KeyValue } from "../src/chat/processor.ts";
import { ALERT_WINDOW_MS, alertDetail, Alerts, MemoryAlertStore } from "../src/core/alerts.ts";
import { LLMError, type LLMClient } from "../src/core/llm/base.ts";
import { funnelReport, MemoryFunnelStore } from "../src/core/metrics.ts";
import type { Reply } from "../src/core/types.ts";
import { CHAT, CHEOLSU, Harness, sample, YEONGHUI } from "./harness.ts";

describe("오류 알림 (G6-2)", () => {
	const setup = () => {
		const sent: [string, string][] = [];
		let now = 1_000_000;
		const store = new MemoryAlertStore();
		const alerts = new Alerts({
			store,
			admins: ["telegram:1", "telegram:2"],
			notify: async (user, text) => {
				sent.push([user, text]);
			},
			now: () => now,
		});
		return { sent, alerts, store, advance: (ms: number) => (now += ms) };
	};

	it("운영자 모두에게 바로, 같은 종류는 1시간에 한 번이고 그사이 횟수를 다음 알림에 붙임", async () => {
		const { sent, alerts, advance } = setup();
		await alerts.raise("AI 읽기 실패", "timeout");
		expect(sent.map(([u]) => u)).toEqual(["telegram:1", "telegram:2"]);
		expect(sent[0][1]).toContain("🚨 공동가계부 오류: AI 읽기 실패");
		expect(sent[0][1]).toContain("timeout");

		await alerts.raise("AI 읽기 실패");
		await alerts.raise("AI 읽기 실패");
		await alerts.raise("구글 시트 오류 (500)"); // 다른 종류는 따로
		expect(sent).toHaveLength(4);

		advance(ALERT_WINDOW_MS);
		await alerts.raise("AI 읽기 실패");
		expect(sent).toHaveLength(6);
		expect(sent[4][1]).toContain("같은 오류가 2번 더");
	});

	it("자세한 내용은 숫자를 0으로, 짧게 (금액·카드번호가 남지 않게)", () => {
		expect(alertDetail("amount 12,500 card 1234\nline")).toBe("amount 00,000 card 0000 line");
		expect(alertDetail("x".repeat(500))).toHaveLength(150);
	});

	it("알림이 실패하거나 알릴 곳이 없어도 던지지 않음", async () => {
		const broken = new Alerts({
			store: new MemoryAlertStore(),
			admins: ["telegram:1"],
			notify: () => Promise.reject(new Error("blocked")),
		});
		await expect(broken.raise("x")).resolves.toBeUndefined();
		const quiet = new Alerts({ store: new MemoryAlertStore(), admins: [] });
		await expect(quiet.raise("x")).resolves.toBeUndefined();
	});

	it("AI가 실패하면 알림 (사용자에게는 지금처럼 안내)", async () => {
		const h = await Harness.create();
		const kinds: string[] = [];
		const failing: LLMClient = {
			model: "broken",
			complete: () => Promise.reject(new LLMError("연결 실패")),
		} as unknown as LLMClient;
		h.agent = h.makeAgent(failing, undefined, {}, undefined, {
			alert: async (kind) => {
				kinds.push(kind);
			},
		});
		await h.link();
		const reply = await h.say("어제 친구랑 밥 먹었어 2만원");
		expect(reply.text).toContain("처리하지 못했어요");
		expect(kinds).toEqual(["AI 읽기 실패"]);
	});

	it("처리 중 예상 못 한 오류: 사용자에게 안내하고 운영자에게 알림", async () => {
		const h = await Harness.create();
		await h.link();
		const kinds: string[] = [];
		const sent: Reply[] = [];
		const channel: Channel = {
			send: async (_chat, reply) => {
				sent.push(reply);
				return "1";
			},
			edit: async () => true,
			loadImage: () => Promise.reject(new Error("no")),
		};
		const kv = memoryKv();
		await kv.put("chat", h.data);
		h.agent.handle = () => Promise.reject(new TypeError("bug"));
		const processor = new ChatProcessor(h.agent, channel, kv, {
			alert: async (kind) => {
				kinds.push(kind);
			},
		});
		await processor.receive({ chatKey: CHAT, userKey: CHEOLSU, text: "안녕" });
		await processor.drain();
		expect(sent.at(-1)?.text).toContain("문제가 생겼어요");
		expect(kinds).toEqual(["처리 중 오류 (TypeError)"]);
	});
});

function memoryKv(): KeyValue & { map: Map<string, unknown> } {
	const map = new Map<string, unknown>();
	return {
		map,
		get: async <T>(key: string) => structuredClone(map.get(key)) as T | undefined,
		put: async <T>(key: string, value: T) => {
			map.set(key, structuredClone(value));
		},
	};
}

/** 가구 n개를 더 만들고, 각각 채팅방을 연결 */
async function moreHouseholds(h: Harness, n: number): Promise<string[]> {
	const chats: string[] = [];
	for (let i = 0; i < n; i++) {
		const made = await h.households.create({
			owner: `telegram:${500 + i}`,
			members: {},
			link: null,
		});
		await h.households.attachChat(made.id, `telegram:${500 + i}`);
		chats.push(`telegram:${500 + i}`);
	}
	return chats;
}

describe("/announce 공지 (G6-2)", () => {
	it("운영자만, 내용이 없으면 사용법", async () => {
		const h = await Harness.create();
		await h.link();
		expect((await h.say({ command: "announce", args: "점검" }, YEONGHUI)).text).toContain(
			"운영자만",
		);
		expect((await h.say({ command: "announce" })).text).toContain("공지할 내용을");
	});

	it("미리보기 → [보내기] → 가구마다 한 곳(단톡방 먼저)을 보낼 함에 넣음", async () => {
		const h = await Harness.create();
		await h.link();
		await h.households.attachChat((await h.households.byChat(CHAT))!.id, CHEOLSU); // 같은 가구의 1:1
		const others = await moreHouseholds(h, 2);
		const preview = await h.say({ command: "announce", args: "오늘 밤 10시 점검\n10분쯤" });
		expect(preview.text).toContain("3곳");
		expect(preview.text).toContain("📢 공동가계부 알림\n\n오늘 밤 10시 점검\n10분쯤");
		const started = await h.press(preview, "📢 3곳에 보내기");
		expect(started.text).toContain("3곳에 보내기 시작했어요");
		expect(h.data.outbox?.chats.sort()).toEqual([CHAT, ...others].sort());
		expect(h.data.outbox?.from).toBe(CHAT);
		expect((await h.press(preview, "📢")).text).toContain("만료된 요청");
		expect((await h.say({ command: "announce", args: "또" })).text).toContain("아직 보내고 있어요");
	});

	it("[그만두기]는 보내지 않음", async () => {
		const h = await Harness.create();
		await h.link();
		const preview = await h.say({ command: "announce", args: "공지" });
		expect((await h.press(preview, "그만두기")).text).toContain("보내지 않았어요");
		expect(h.data.outbox).toBeUndefined();
	});

	it("채팅방 알람이 몇 곳씩 보내고, 실패한 곳은 세고, 다 보내면 운영자에게 결과", async () => {
		const h = await Harness.create();
		await h.link();
		const others = await moreHouseholds(h, 4);
		await h.press(await h.say({ command: "announce", args: "공지" }), "📢");
		const sent: [string, string][] = [];
		const channel: Channel = {
			send: async (chat, reply) => {
				if (chat === others[1]) throw new Error("bot was blocked");
				sent.push([chat, reply.text]);
				return "1";
			},
			edit: async () => true,
			loadImage: () => Promise.reject(new Error("no")),
		};
		const kv = memoryKv();
		await kv.put("chat", h.data);
		const processor = new ChatProcessor(h.agent, channel, kv, { outboxBatch: 2 });
		expect(await processor.outboxTick()).toBe(true);
		expect(sent).toHaveLength(2);
		expect(await processor.outboxTick()).toBe(true);
		expect(await processor.outboxTick()).toBe(false); // 5곳 = 2 + 2 + 1, 그 뒤 결과
		expect(sent.filter(([, text]) => text.startsWith("📢 공동가계부 알림"))).toHaveLength(4);
		expect(sent.at(-1)).toEqual([CHAT, expect.stringContaining("4곳에 보냈어요")]);
		expect(sent.at(-1)![1]).toContain("보내지 못한 곳 1곳");
		expect((await processor.loadChat()).outbox).toBeUndefined();
		expect(await processor.outboxTick()).toBe(false);
	});
});

describe("공개 지표 (G6-2)", () => {
	it("단계마다 처음 한 번만, 7일 넘게 지난 뒤 기록하면 '7일 뒤에도 기록'", async () => {
		const f = new MemoryFunnelStore();
		await f.mark("a", "start", "2025-12-01");
		await f.mark("a", "start", "2025-12-05");
		await f.recorded("h1", "2025-12-01");
		await f.recorded("h1", "2025-12-08"); // 7일째: 아직
		await f.recorded("h2", "2025-12-09");
		let s = await f.summary("2025-12-09");
		expect(s.total).toEqual({ start: 1, linked: 0, recorded: 2, retained: 1 });
		expect(s.total.retained).toBe(1);
		expect(s.matured).toBe(1);
		expect(s.recent.recorded).toBe(1); // 12/3~12/9에 처음 기록한 가구
		await f.recorded("h1", "2025-12-09");
		s = await f.summary("2025-12-09");
		expect(s.total.retained).toBe(1);
	});

	it("/start·시트 연결·기록이 지표에 남고 /report에 보임 (사용자·채팅방 ID 없음)", async () => {
		const h = await Harness.create();
		const funnel = new MemoryFunnelStore();
		h.agent = h.makeAgent(h.llm, undefined, {}, undefined, { funnel });
		await h.link();
		await h.say({ command: "start" }); // 다시 /start해도 한 번만
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const s = await funnel.summary(h.data.link!.linkedAt.slice(0, 10));
		expect(s.total).toEqual({ start: 1, linked: 1, recorded: 1, retained: 0 });
		for (const key of funnel.marks.keys()) expect(key).not.toContain("telegram:");

		const report = await h.say({ command: "report" });
		expect(report.text).toContain("5. 공개 지표");
		expect(report.text).toContain("첫 기록한 가구: 1 · 1 (앞 단계의 100%)");
	});

	it("보고서 문구", () => {
		const text = funnelReport({
			total: { start: 10, linked: 4, recorded: 2, retained: 1 },
			recent: { start: 3, linked: 1, recorded: 0, retained: 0 },
			matured: 2,
		});
		expect(text).toContain("시작(/start한 채팅방): 10 · 3");
		expect(text).toContain("시트 연결한 가구: 4 · 1 (앞 단계의 40%)");
		expect(text).toContain("7일 뒤에도 기록한 가구: 1 · 0 (첫 기록 7일 지난 가구 2곳 중 50%)");
	});
});

describe("운영자 지정·입력 제한 (G6-3)", () => {
	it("운영자는 ADMIN_USERS만 (베타 명단으로 대신하지 않음)", () => {
		expect(parseAdmins("telegram:1, telegram:2=이름")).toEqual(["telegram:1", "telegram:2"]);
		expect(parseAdmins(undefined)).toEqual([]);
		expect(parseAdmins("철수")).toEqual([]); // 잘못된 항목은 빼고 씀 (test/config.test.ts)
	});

	it("1,000자 넘는 글은 AI에 보내지 않고 안내", async () => {
		const h = await Harness.create();
		await h.link();
		const before = h.usage.events.length;
		const reply = await h.say(`점심 ${"가".repeat(MAX_TEXT)} 12000원`);
		expect(reply.text).toContain("너무 길어요");
		expect(h.usage.events.length).toBe(before);
		expect([...h.quota.counts.keys()]).toEqual([]); // 하루 한도도 쓰지 않음
	});
});
