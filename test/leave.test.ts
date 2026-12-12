/** 그만 쓰기 (G6-1, /leave): 만든 사람은 가구 전체를 지우고, 멤버는 나만 나감 */
import { describe, expect, it } from "vite-plus/test";
import { type ChatData, emptyChat } from "../src/core/agent.ts";
import { FORGOTTEN_CHAT } from "../src/core/usage.ts";
import type { IncomingMessage, Reply } from "../src/core/types.ts";
import { CHAT, CHEOLSU, Harness, sample, SHEET_ID, YEONGHUI } from "./harness.ts";

/** 1:1 대화 (채팅방 키 = 사용자 ID) */
class Dm {
	data: ChatData = emptyChat();
	constructor(
		private readonly h: Harness,
		readonly user: string,
	) {}
	async say(msg: Partial<IncomingMessage>): Promise<Reply> {
		this.data = JSON.parse(JSON.stringify(this.data));
		const replies = await this.h.agent.handle(
			{ chatKey: this.user, userKey: this.user, ...msg },
			this.data,
		);
		return replies[0];
	}
}

/** 부부 가구 + 철수가 단톡방에서 한 건 기록 + 영희의 1:1 대화도 같은 가구 */
const setup = async () => {
	const h = await Harness.create();
	const forgotten: string[][] = [];
	h.agent = h.makeAgent(h.llm, undefined, {}, undefined, {
		forgetChats: async (keys) => {
			forgotten.push(keys);
		},
	});
	await h.link();
	await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
	const dm = new Dm(h, YEONGHUI);
	const [use] = (await dm.say({ command: "start" })).choices ?? [];
	await dm.say({ action: use.action });
	expect((await h.households.byChat(YEONGHUI))?.id).toBe((await h.households.byChat(CHAT))?.id);
	return { h, dm, forgotten };
};

describe("/leave: 가계부를 만든 사람", () => {
	it("한 번 더 묻고, [그만두기]면 그대로", async () => {
		const { h } = await setup();
		const ask = await h.say({ command: "leave" });
		expect(ask.text).toContain("이 가계부를 지울까요");
		expect(ask.text).toContain("영희님도");
		expect(ask.text).toContain("구글 시트와 그 안의 기록은 지우지 않아요");
		expect(ask.choices?.map((c) => c.label)).toEqual(["🗑 가계부 지우기", "그만두기"]);
		expect((await h.press(ask, "그만두기")).text).toContain("그대로 둘게요");
		expect(await h.households.byChat(CHAT)).not.toBeNull();
	});

	it("[🗑 가계부 지우기]: 가구·채팅방 연결을 지우고, 사용 기록은 숫자만, 다른 채팅방도 비움", async () => {
		const { h, dm, forgotten } = await setup();
		const ask = await h.say({ command: "leave" });
		const done = await h.press(ask, "🗑");
		expect(done.text).toContain("가계부를 지웠어요");
		expect(done.text).toContain("bot@example.iam.gserviceaccount.com"); // 공유를 직접 끊도록

		expect(await h.households.byChat(CHAT)).toBeNull();
		expect(await h.households.byChat(YEONGHUI)).toBeNull();
		expect(await h.households.bySheet(SHEET_ID)).toBeNull();
		expect(h.households.households.size).toBe(0);
		// 이 채팅방 상태는 처음처럼 (시트 연결·멤버 없음)
		expect(h.data.link).toBeNull();
		expect(h.data.members).toBeUndefined();
		expect(h.data.removals).toEqual({});
		// 사용 기록: 채팅방을 알 수 없게, 숫자는 남김
		expect(h.usage.events.length).toBeGreaterThan(0);
		expect(h.usage.events.every((e) => e.chat === FORGOTTEN_CHAT)).toBe(true);
		// 다른 채팅방(영희 1:1)은 플랫폼에 비우라고 알림
		expect(forgotten).toEqual([[YEONGHUI]]);

		// 비우기가 늦은 채팅방에 시트 연결이 남아 있어도 가구를 다시 만들지 않음
		expect(dm.data.link?.sheetId).toBe(SHEET_ID);
		const again = await dm.say({ text: "안녕" });
		expect(dm.data.link).toBeNull();
		expect(again.text).not.toContain("이렇게 기록할까요");
		expect(h.households.households.size).toBe(0);
	});

	it("지운 뒤 예전 버튼은 만료, /leave는 연결된 가계부가 없다고 안내, /start로 다시 시작", async () => {
		const { h } = await setup();
		const ask = await h.say({ command: "leave" });
		await h.press(ask, "🗑");
		expect((await h.press(ask, "🗑")).text).toContain("만료된 요청");
		expect((await h.say({ command: "leave" })).text).toContain("연결된 가계부가 없어요");
		expect((await h.say({ command: "start" })).text).toContain("새로 만들까요");
	});

	it("다른 채팅방 비우기가 실패해도 지우기는 끝남 (기록만 남김)", async () => {
		const h = await Harness.create();
		const logs: string[] = [];
		h.agent = h.makeAgent(h.llm, undefined, {}, undefined, {
			forgetChats: () => Promise.reject(new Error("rpc")),
			log: (m) => logs.push(m),
		});
		await h.link();
		await new Dm(h, CHEOLSU).say({ command: "start" }).then(async (r) => {
			await new Dm(h, CHEOLSU).say({ action: r.choices![0].action });
		});
		const done = await h.press(await h.say({ command: "leave" }), "🗑");
		expect(done.text).toContain("가계부를 지웠어요");
		expect(logs.some((m) => m.includes("다른 채팅방 상태 비우기 실패"))).toBe(true);
	});
});

describe("/leave: 멤버", () => {
	it("멤버는 [👋 나가기]: 나만 빠지고 가계부는 그대로, 다시 말하면 승인을 물음", async () => {
		const { h } = await setup();
		const ask = await h.say({ command: "leave" }, YEONGHUI);
		expect(ask.text).toContain("철수님의 가계부에서 나갈까요");
		expect(ask.choices?.map((c) => c.label)).toEqual(["👋 나가기", "그만두기"]);
		const done = await h.press(ask, "👋", YEONGHUI);
		expect(done.text).toContain("철수님의 가계부에서 나갔어요");

		const household = await h.households.byChat(CHAT);
		expect(household?.members).toEqual({ [CHEOLSU]: "철수" });
		expect(h.data.link?.sheetId).toBe(SHEET_ID); // 단톡방은 철수가 계속 씀
		expect(h.data.members).toEqual({ [CHEOLSU]: "철수" });
		const back = await h.say({ text: "안녕", userName: "영희" }, YEONGHUI);
		expect(back.text).toContain("영희님이 이 가계부를 같이 쓰고 싶어 해요");
	});

	it("나간 멤버의 1:1 대화는 다음 메시지 때 가구에서 떼고 처음 안내", async () => {
		const { h, dm } = await setup();
		await h.press(await h.say({ command: "leave" }, YEONGHUI), "👋", YEONGHUI);
		const reply = await dm.say({ text: sample("card_mcdonalds.txt") });
		expect(reply.text).not.toContain("이렇게 기록할까요");
		expect(await h.households.byChat(YEONGHUI)).toBeNull();
		expect(dm.data.link).toBeNull();
	});

	it("1:1 대화에서 나가면 그 대화도 바로 가구에서 뗌", async () => {
		const { h, dm } = await setup();
		const ask = await dm.say({ command: "leave" });
		const done = await dm.say({ action: ask.choices![0].action });
		expect(done.text).toContain("나갔어요");
		expect(await h.households.byChat(YEONGHUI)).toBeNull();
		expect(dm.data.link).toBeNull();
		expect((await h.households.byChat(CHAT))?.members[YEONGHUI]).toBeUndefined();
	});

	it("남의 버튼: 멤버가 [🗑 가계부 지우기]를 누르면 안 됨, 만든 사람이 [👋 나가기]를 누르면 만료", async () => {
		const { h } = await setup();
		const ownerAsk = await h.say({ command: "leave" });
		expect((await h.press(ownerAsk, "🗑", YEONGHUI)).text).toContain("가계부를 만든 분만");
		const memberAsk = await h.say({ command: "leave" }, YEONGHUI);
		expect((await h.press(memberAsk, "👋")).text).toContain("만료된 요청");
		expect((await h.households.byChat(CHAT))?.members).toEqual({
			[CHEOLSU]: "철수",
			[YEONGHUI]: "영희",
		});
	});
});
