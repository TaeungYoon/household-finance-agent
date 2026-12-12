/** 운영자에게 보내기 (G5-1): 가린 형식, [잘못 읽었어요], /feedback, /inbox, 운영자 알림 */
import { describe, expect, it } from "vite-plus/test";
import { looksLikeMessage, maskFormat, MemoryInboxStore } from "../src/core/feedback.ts";
import { CHEOLSU, Harness, photo, sample, YEONGHUI } from "./harness.ts";

describe("가린 형식", () => {
	it("숫자는 0, 형식 낱말만 남기고 이름·가게는 ○", () => {
		expect(maskFormat(sample("card_mcdonalds.txt"))).toBe(
			"[Web발신]\n삼성0000승인 ○○○\n00,000원 일시불\n00/00 00:00 ○○○○\n누적000,000원\n",
		);
		expect(maskFormat(sample("kakao_shinhan_kidsmall.txt"))).toContain("○*○님 신한(0000)");
		const deposit = maskFormat(sample("deposit_shinhan_transfer.txt"));
		expect(deposit).toContain("입금");
		expect(deposit).toContain("잔액");
		expect(deposit).not.toMatch(/[1-9]/);
	});
	it("이름 첫 글자가 남지 않음, 카드사·통화 표기는 남음", () => {
		expect(maskFormat("원할머니보쌈 12,000원")).toBe("○○○○○○ 00,000원");
		expect(maskFormat("홍길동님 KB국민체크(1234) 승인")).toBe("○○○님 KB국민체크(0000) 승인");
		expect(maskFormat("해외승인 USD 12.50 AMAZON")).toBe("해외승인 USD 00.00 ○○○○○○");
	});
	it("숫자가 있는 글만 문자로 봄", () => {
		expect(looksLikeMessage("오늘 저녁 뭐 먹지?")).toBe(false);
		expect(looksLikeMessage("택배 3시 도착")).toBe(true);
		expect(looksLikeMessage(undefined)).toBe(false);
	});
});

/** 운영자 알림을 받는 하네스 (운영자 = 철수) */
async function setup() {
	const h = await Harness.create();
	const inbox = new MemoryInboxStore();
	const notices: [string, string][] = [];
	h.agent = h.makeAgent(h.llm, undefined, {}, undefined, {
		inbox,
		notify: async (user, text) => {
			notices.push([user, text]);
		},
	});
	await h.link();
	return { h, inbox, notices };
}

const WRONG = "🙋 잘못 읽었어요";
const STRANGE = "[Web발신]\n홍길동님 택배가 3시에 도착합니다";

describe("[🙋 잘못 읽었어요]", () => {
	it("못 알아들은 문자 → 가린 내용을 보여 주고 [보내기]를 눌러야 저장·알림", async () => {
		const { h, inbox, notices } = await setup();
		const reply = await h.say(STRANGE);
		expect(reply.text).toContain("지출 내역이 아닌 것 같아요");
		const ask = await h.press(reply, WRONG);
		expect(ask.text).toContain("[Web발신]\n○○○님 ○○○ 0○○ ○○○○○");
		expect(inbox.items).toEqual([]); // 아직 안 보냄
		expect((await h.press(ask, "📨 보내기")).text).toContain("보냈어요");
		expect(inbox.items).toEqual([
			{ at: "2025-11-30 18:05", kind: "format", note: "못 알아들음", text: maskFormat(STRANGE) },
		]);
		expect(notices).toHaveLength(1);
		expect(notices[0][0]).toBe(CHEOLSU);
		expect(notices[0][1]).toContain("잘못 읽은 문자 형식 (못 알아들음)");
		expect(JSON.stringify(h.data)).not.toContain("홍길동"); // 원문은 채팅방 상태에도 없음
		expect((await h.press(ask, "📨 보내기")).text).toContain("만료된 요청"); // 두 번 안 보냄
	});
	it("그만두면 저장하지 않음, 숫자 없는 잡담에는 버튼 없음", async () => {
		const { h, inbox } = await setup();
		const ask = await h.press(await h.say(STRANGE), WRONG);
		expect((await h.press(ask, "그만두기")).text).toBe("보내지 않았어요.");
		expect(inbox.items).toEqual([]);
		expect((await h.say("오늘 저녁 뭐 먹지?")).choices ?? []).toEqual([]);
	});
	it("값을 고쳐서 기록했을 때만, 확인 카드를 취소했을 때", async () => {
		const { h, inbox } = await setup();
		// 그대로 기록 → 버튼 없음
		const plain = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(plain.choices!.map((c) => c.label)).not.toContain(WRONG);
		// 분류를 고쳐서 기록 → 버튼
		await h.press(await h.say(sample("kakao_shinhan_kidsmall.txt")), "✏️");
		const done = await h.press(await h.say("분류는 육아야"), "✅");
		expect(done.choices!.map((c) => c.label)).toContain(WRONG);
		await h.press(await h.press(done, WRONG), "📨 보내기");
		expect(inbox.items.at(-1)!.note).toMatch(/^고친 값: .*\(카드 문자\)$/);
		// 취소 → 버튼
		const cancelled = await h.press(await h.say(sample("card_mcdonalds.txt")), "❌");
		expect(cancelled.choices!.map((c) => c.label)).toEqual([WRONG]);
	});
	it("영수증 사진에는 버튼 없음 (사진은 받지 않음)", async () => {
		const { h } = await setup();
		const cancelled = await h.press(await h.say({ image: photo("receipt_happy_mart.png") }), "❌");
		expect(cancelled.choices ?? []).toEqual([]);
	});
	it("운영자 알림이 실패해도 저장은 됨", async () => {
		const h = await Harness.create();
		const inbox = new MemoryInboxStore();
		h.agent = h.makeAgent(h.llm, undefined, {}, undefined, {
			inbox,
			notify: async () => {
				throw new Error("403 봇과 대화한 적 없음");
			},
		});
		await h.link();
		const ask = await h.press(await h.say(STRANGE), WRONG);
		expect((await h.press(ask, "📨 보내기")).text).toContain("보냈어요");
		expect(inbox.items).toHaveLength(1);
	});
});

describe("/feedback, /inbox", () => {
	it("/feedback 내용 → 바로 보냄 (보낸 사람 이름만)", async () => {
		const { h, inbox, notices } = await setup();
		await h.say({ command: "feedback", args: "분류에 '반려동물'도 있으면 좋겠어요" }, YEONGHUI);
		expect(inbox.items).toEqual([
			{
				at: "2025-11-30 18:05",
				kind: "opinion",
				note: "영희",
				text: "분류에 '반려동물'도 있으면 좋겠어요",
			},
		]);
		expect(notices[0][1]).toContain("새 의견 (영희)");
	});
	it("/feedback만 보내면 다음 메시지를 의견으로, 다른 명령을 보내면 그만둠", async () => {
		const { h, inbox } = await setup();
		expect((await h.say({ command: "feedback" })).text).toContain("다음 메시지로");
		expect((await h.say("버튼이 너무 많아요")).text).toContain("보냈어요");
		expect(inbox.items.map((i) => i.text)).toEqual(["버튼이 너무 많아요"]);
		// 다음 결제 문자는 평소처럼
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toContain("이렇게 기록할까요");

		await h.say({ command: "feedback" });
		await h.say({ command: "weekly" });
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toContain("이렇게 기록할까요");
		const ask = await h.say({ command: "feedback" });
		expect((await h.press(ask, "그만두기")).text).toBe("보내지 않았어요.");
		expect((await h.say(sample("card_mcdonalds.txt"))).text).toContain("이렇게 기록할까요");
		expect(inbox.items).toHaveLength(1);
	});
	it("/inbox는 운영자만, 최근 것부터", async () => {
		const { h } = await setup();
		await h.say({ command: "feedback", args: "첫 의견" });
		await h.say({ command: "feedback", args: "둘째 의견" });
		expect((await h.say({ command: "inbox" }, YEONGHUI)).text).toBe("운영자만 볼 수 있어요.");
		const list = (await h.say({ command: "inbox" })).text;
		expect(list).toContain("최근 2건 / 모두 2건");
		expect(list.indexOf("둘째 의견")).toBeLessThan(list.indexOf("첫 의견"));
	});
	it("받은 편지함이 없으면 버튼도 없고 /feedback은 안내", async () => {
		const h = await Harness.create();
		await h.link();
		expect((await h.say(STRANGE)).choices ?? []).toEqual([]);
		expect((await h.say({ command: "feedback", args: "의견" })).text).toContain("받을 수 없어요");
	});
});
