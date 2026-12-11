/** 가구 멤버 (G2-2): 단톡방 승인, 초대 링크, 다른 채팅방에서 같이 쓰기, 이름, 운영자 명령, 베타 명단 */
import { describe, expect, it } from "vite-plus/test";
import { type ChatData, emptyChat } from "../src/core/agent.ts";
import type { IncomingMessage, Reply } from "../src/core/types.ts";
import { CHAT, CHEOLSU, Harness, sample, SHEET_URL, STRANGER, YEONGHUI } from "./harness.ts";

const MINSU = "telegram:333";

/** 1:1 대화 (채팅방 키 = 사용자 ID) */
class Dm {
	data: ChatData = emptyChat();
	constructor(
		private readonly h: Harness,
		readonly user: string,
		private readonly userName: string,
	) {}
	async say(msg: Partial<IncomingMessage>): Promise<Reply[]> {
		this.data = JSON.parse(JSON.stringify(this.data));
		return this.h.agent.handle(
			{ chatKey: this.user, userKey: this.user, userName: this.userName, ...msg },
			this.data,
		);
	}
}

const linked = async () => {
	const h = await Harness.create();
	await h.link(); // 철수가 연결(owner), 영희 승인
	return h;
};

const inviteCode = (reply: Reply) => /join_([a-z0-9]+)/.exec(reply.text)![1];

describe("단톡방 새 멤버 승인", () => {
	it("멤버가 아닌 사람이 말하면 owner에게 한 번만 묻고, 승인 전에는 처리하지 않음", async () => {
		const h = await linked();
		const ask = await h.say({ text: sample("card_mcdonalds.txt"), userName: "민수" }, MINSU);
		expect(ask.text).toContain("민수님이 이 가계부를 같이 쓰고 싶어 해요");
		expect(ask.text).toContain("철수님");
		expect(await h.send({ text: "또 보냄" }, MINSU)).toEqual([]); // 다시 묻지 않음
		expect(h.usage.events).toEqual([]); // AI 안 부름
		expect(await h.send({ action: "confirm:d1" }, MINSU)).toEqual([]); // 남의 버튼은 무시
	});

	it("owner가 아닌 멤버가 누르면 안내와 함께 카드를 다시 보여 줌, owner가 누르면 멤버", async () => {
		const h = await linked();
		const ask = await h.say({ text: "안녕", userName: "민수" }, MINSU);
		const notOwner = await h.press(ask, "✅", YEONGHUI);
		expect(notOwner.text).toContain("가계부를 만든 분만");
		expect(notOwner.choices?.map((c) => c.action)).toEqual([`joinok:${MINSU}`, `joinno:${MINSU}`]);
		expect((await h.press(notOwner, "✅", CHEOLSU)).text).toContain(
			"민수님이 가계부 멤버가 됐어요",
		);
		expect((await h.households.byChat(CHAT))?.members[MINSU]).toBe("민수");

		// 이제 기록할 수 있고, 결제자 합계에 민수가 나옴
		const card = await h.say(sample("card_mcdonalds.txt"), MINSU);
		expect((await h.press(card, "✅", MINSU)).text).toMatch(/민수 [\d,]+/);
	});

	it("이름이 겹치면 숫자를 붙여 추가", async () => {
		const h = await linked();
		const ask = await h.say({ text: "안녕", userName: "영희" }, MINSU);
		expect((await h.press(ask, "✅", CHEOLSU)).text).toContain("영희2님이");
	});

	it("거절하면 그 뒤로는 묻지도 답하지도 않음", async () => {
		const h = await linked();
		const ask = await h.say({ text: "안녕", userName: "민수" }, MINSU);
		expect((await h.press(ask, "❌", CHEOLSU)).text).toContain("민수님은 추가하지 않았어요");
		expect(await h.send({ text: "안녕" }, MINSU)).toEqual([]);
		expect((await h.households.byChat(CHAT))?.members[MINSU]).toBeUndefined();
	});
});

describe("초대 링크", () => {
	it("owner의 /invite → 받은 사람이 1:1에서 링크로 들어오면 멤버, 그 대화에서 바로 기록", async () => {
		const h = await linked();
		const invite = await h.say({ command: "invite" });
		expect(invite.text).toContain("7일");
		const code = inviteCode(invite);

		const minsu = new Dm(h, MINSU, "민수");
		const [joined] = await minsu.say({ command: "start", args: `join_${code}` });
		expect(joined.text).toContain("민수님이 가계부 멤버가 됐어요");
		expect((await h.households.byChat(MINSU))?.id).toBe((await h.households.byChat(CHAT))?.id);
		const [card] = await minsu.say({ text: sample("card_mcdonalds.txt") });
		expect(card.text).toContain("이렇게 기록할까요");
		expect(card.text).toContain("민수");
	});

	it("한 번만 쓸 수 있고, 7일이 지나면 쓸 수 없음", async () => {
		const h = await linked();
		const code = inviteCode(await h.say({ command: "invite" }));
		await new Dm(h, MINSU, "민수").say({ command: "start", args: `join_${code}` });
		const [again] = await new Dm(h, STRANGER, "누구").say({
			command: "start",
			args: `join_${code}`,
		});
		expect(again.text).toContain("만료됐거나 이미 쓰인");

		const late = inviteCode(await h.say({ command: "invite" }));
		h.at = new Date(h.at.getTime() + 8 * 86_400_000);
		const [expired] = await new Dm(h, STRANGER, "누구").say({
			command: "start",
			args: `join_${late}`,
		});
		expect(expired.text).toContain("만료됐거나 이미 쓰인");
		expect((await h.households.byChat(CHAT))?.members[STRANGER]).toBeUndefined();
	});

	it("owner만 초대 링크를 만들 수 있음", async () => {
		const h = await linked();
		expect((await h.say({ command: "invite" }, YEONGHUI)).text).toContain("가계부를 만든 분만");
	});
});

describe("다른 채팅방에서 같은 가계부 쓰기", () => {
	it("멤버는 1:1 대화에서 [🏠 철수님의 가계부를 여기서 쓰기] 한 번으로 연결", async () => {
		const h = await linked();
		const yeonghui = new Dm(h, YEONGHUI, "영희");
		const [hello] = await yeonghui.say({ command: "start" });
		const use = hello.choices!.find((c) => c.label.startsWith("🏠"))!;
		expect(use.label).toBe("🏠 철수님의 가계부를 여기서 쓰기");
		const [done] = await yeonghui.say({ action: use.action });
		expect(done.text).toContain("철수님의 가계부를 같이 써요");
		expect((await h.households.byChat(YEONGHUI))?.id).toBe((await h.households.byChat(CHAT))?.id);
	});

	it("멤버가 아닌 가구의 버튼은 쓸 수 없음", async () => {
		const h = await linked();
		const id = (await h.households.byChat(CHAT))!.id;
		const [reply] = await new Dm(h, MINSU, "민수").say({ action: `use:${id}` });
		expect(reply.text).toContain("만료된");
		expect(await h.households.byChat(MINSU)).toBeNull();
	});

	it("이미 연결된 채팅방의 /start에는 지금 가구 버튼을 다시 보여 주지 않음", async () => {
		const h = await linked();
		const reply = await h.say({ command: "start" });
		expect(reply.choices?.some((c) => c.label.startsWith("🏠"))).toBe(false);
	});
});

describe("이름·운영자·시트 바꾸기", () => {
	it("/name: 지금 이름 안내, 바꾸기, 겹치면 숫자, 잘못된 이름", async () => {
		const h = await linked();
		expect((await h.say({ command: "name" }, YEONGHUI)).text).toContain("지금 이름은 '영희'");
		expect((await h.say({ command: "name", args: "별이" }, YEONGHUI)).text).toContain("'별이'");
		expect((await h.households.byChat(CHAT))?.members[YEONGHUI]).toBe("별이");
		expect((await h.say({ command: "name", args: "철수" }, YEONGHUI)).text).toContain("'철수2'");
		expect((await h.say({ command: "name", args: "가,나" }, YEONGHUI)).text).toContain("1~12자");
		const card = await h.say(sample("card_mcdonalds.txt"), YEONGHUI);
		expect(card.text).toContain("철수2");
	});

	it("/report는 운영자만", async () => {
		const h = await linked();
		expect((await h.say({ command: "report" }, YEONGHUI)).text).toContain("운영자만");
		expect((await h.say({ command: "report" }, CHEOLSU)).text).not.toContain("운영자만");
	});

	it("다른 시트로 바꾸기는 owner만", async () => {
		const h = await linked();
		expect((await h.send({ action: "onboard:relink" }, YEONGHUI))[0].text).toContain(
			"가계부를 만든 분만",
		);
		expect((await h.send({ action: "onboard:relink" }, CHEOLSU))[0].text).toContain("공유");
	});

	it("베타 명단이 비어 있으면 누구나 새 가계부를 만듦, 만든 사람의 텔레그램 이름이 결제자 이름", async () => {
		const h = await Harness.create();
		h.agent = h.makeAgent(h.llm, {});
		const minsu = new Dm(h, MINSU, "민수");
		const [hello] = await minsu.say({ command: "start" });
		await minsu.say({ action: hello.choices!.find((c) => c.label.startsWith("✨"))!.action });
		const [done] = await minsu.say({ text: SHEET_URL });
		expect(done.text).toContain("준비 완료");
		expect((await h.households.byChat(MINSU))?.members).toEqual({ [MINSU]: "민수" });
	});
});
