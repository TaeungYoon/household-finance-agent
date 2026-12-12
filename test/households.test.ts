/** 가구 (G2-1): 시트·멤버를 가구에 저장, 예전 채팅방 옮기기, 시트 하나 = 가구 하나 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { D1HouseholdStore } from "../src/chat/households.ts";
import { emptyChat } from "../src/core/agent.ts";
import { uniqueName } from "../src/core/households.ts";
import type { Reply } from "../src/core/types.ts";
import { CHAT, CHEOLSU, Harness, SHEET_ID, SHEET_URL, sample, YEONGHUI } from "./harness.ts";

const DM = "telegram:111"; // 철수의 1:1 대화 (채팅방 키 = 사용자 ID)
const LINK = {
	sheetId: SHEET_ID,
	ledgerTab: "지출내역",
	linkedBy: "철수",
	linkedAt: "2025-11-01 10:00",
};

/** 다른 채팅방에서 보내기 (Harness.send는 CHAT 고정) */
const sendIn = (
	h: Harness,
	chatKey: string,
	data: ReturnType<typeof emptyChat>,
	msg: object,
	user = CHEOLSU,
) => h.agent.handle({ chatKey, userKey: user, ...msg }, data);

const record = async (h: Harness): Promise<Reply> => {
	const card = await h.say(sample("card_mcdonalds.txt"));
	return h.press(card, "✅");
};

describe("가구 (G2-1)", () => {
	it("처음 시트를 연결하면 가구가 생기고, 연결한 사람이 owner, 허용 사용자가 멤버", async () => {
		const h = await Harness.create();
		await h.link();
		const household = await h.households.byChat(CHAT);
		expect(household?.owner).toBe(CHEOLSU);
		expect(household?.members).toEqual({ [CHEOLSU]: "철수", [YEONGHUI]: "영희" });
		expect(household?.link?.sheetId).toBe(SHEET_ID);
		expect((await record(h)).text).toContain("(철수 ");
	});

	it("예전 채팅방(시트만 연결된 상태)은 처리할 때 가구로 옮기고, 같은 시트의 다른 채팅방은 같은 가구로 합침", async () => {
		const h = await Harness.create();
		h.data.link = { ...LINK, linkedBy: "영희" };
		const reply = await h.say({ command: "sheet" });
		expect(reply.text).toContain(SHEET_ID);
		const household = await h.households.byChat(CHAT);
		expect(household?.owner).toBe(YEONGHUI); // 연결한 사람의 이름으로 owner를 찾음
		expect(household?.members).toEqual({ [CHEOLSU]: "철수", [YEONGHUI]: "영희" });

		const dm = { ...emptyChat(), link: { ...LINK } };
		await sendIn(h, DM, dm, { command: "sheet" });
		expect((await h.households.byChat(DM))?.id).toBe(household?.id);
		expect(h.households.households.size).toBe(1);
	});

	it("가구의 시트가 바뀌면 채팅방 상태의 연결도 따라감 (원본은 가구)", async () => {
		const h = await Harness.create();
		await h.link();
		const household = (await h.households.byChat(CHAT))!;
		await h.households.setLink(household.id, { ...LINK, sheetId: "other-sheet-id-000000000000" });
		await h.say({ command: "sheet" });
		expect(h.data.link?.sheetId).toBe("other-sheet-id-000000000000");
	});

	it("같은 가구 멤버가 새 채팅방에서 같은 시트를 연결하면 새 가구 없이 그 가구에 합침", async () => {
		const h = await Harness.create();
		await h.link();
		const dm = emptyChat();
		const [start] = await sendIn(h, DM, dm, { command: "start" });
		const have = start.choices!.find((c) => c.label.startsWith("📄"))!;
		await sendIn(h, DM, dm, { action: have.action });
		const [done] = await sendIn(h, DM, dm, { text: SHEET_URL });
		expect(done.text).toContain("준비 완료");
		expect(h.households.households.size).toBe(1);
		expect((await h.households.byChat(DM))?.id).toBe((await h.households.byChat(CHAT))?.id);
	});

	it("다른 가구가 쓰는 시트는 연결할 수 없음 (시트 하나 = 가구 하나)", async () => {
		const h = await Harness.create();
		await h.households.create({
			owner: "telegram:777",
			members: { "telegram:777": "민수" },
			link: { ...LINK, linkedBy: "민수" },
		});
		await h.press(await h.say({ command: "start" }), "📄");
		const reply = await h.say(SHEET_URL);
		expect(reply.text).toContain("이미 다른 가계부에서 쓰고 있어요");
		expect(h.data.link).toBeNull();
		expect(h.data.awaitingSheetUrl).toBe(true); // 다른 주소를 계속 기다림
		expect(await h.households.byChat(CHAT)).toBeNull();
	});

	it("/weekly: 예전 채팅방도 가구로 옮겨 보고서를 만듦", async () => {
		const h = await Harness.create();
		await h.link();
		// 가구가 생기기 전(G2 전)에 저장된 채팅방처럼: 가구 기록만 없앰
		h.households.households.clear();
		h.households.chats.clear();
		delete h.data.inHousehold; // G6-1 표시도 G2 전에는 없었음 (있으면 "지워진 가구"로 봄)
		const report = await h.agent.weeklyReport(CHAT, h.data);
		expect(report?.reply.text).toContain("지난주에는 기록된 지출이 없어요");
		expect(await h.households.byChat(CHAT)).not.toBeNull();
	});
});

describe("uniqueName", () => {
	it("겹치지 않으면 그대로, 겹치면 2부터", () => {
		expect(uniqueName({ a: "철수" }, "b", "영희")).toBe("영희");
		expect(uniqueName({ a: "철수" }, "b", "철수")).toBe("철수2");
		expect(uniqueName({ a: "철수", c: "철수2" }, "b", "철수")).toBe("철수3");
		expect(uniqueName({ a: "철수" }, "a", "철수")).toBe("철수"); // 자기 이름은 겹침이 아님
	});
});

describe("D1 가구 저장소", () => {
	const db = () => (env as unknown as { USAGE_DB: D1Database }).USAGE_DB;

	it("만들기·채팅방 연결·멤버·시트 바꾸기", async () => {
		const store = new D1HouseholdStore(db());
		const h = await store.create({
			owner: "telegram:1",
			members: { "telegram:1": "철수" },
			link: { ...LINK, sheetId: "d1-sheet-a" },
		});
		await store.attachChat(h.id, "telegram:-1");
		await store.attachChat(h.id, "telegram:1");
		await store.addMember(h.id, "telegram:2", "영희");
		await store.addMember(h.id, "telegram:2", "영희씨"); // 이미 있으면 이름만 바꿈
		const found = await store.byChat("telegram:-1");
		expect(found).toEqual({
			id: h.id,
			owner: "telegram:1",
			members: { "telegram:1": "철수", "telegram:2": "영희씨" },
			link: { ...LINK, sheetId: "d1-sheet-a" },
		});
		expect((await store.bySheet("d1-sheet-a"))?.id).toBe(h.id);
		await store.setLink(h.id, { ...LINK, sheetId: "d1-sheet-b" });
		expect(await store.bySheet("d1-sheet-a")).toBeNull();
		expect((await store.byChat("telegram:1"))?.link?.sheetId).toBe("d1-sheet-b");
		expect(await store.byChat("telegram:-404")).toBeNull();
	});

	it("채팅방을 다른 가구에 연결하면 옮겨짐, 같은 시트로 두 가구는 만들 수 없음", async () => {
		const store = new D1HouseholdStore(db());
		const a = await store.create({
			owner: "x",
			members: {},
			link: { ...LINK, sheetId: "d1-sheet-c" },
		});
		const b = await store.create({ owner: "y", members: {}, link: null });
		await store.attachChat(a.id, "telegram:-2");
		await store.attachChat(b.id, "telegram:-2");
		expect((await store.byChat("telegram:-2"))?.id).toBe(b.id);
		await expect(
			store.create({ owner: "z", members: {}, link: { ...LINK, sheetId: "d1-sheet-c" } }),
		).rejects.toThrow();
	});

	it("주간 보고서 채팅방: 단톡방 먼저, 없으면 먼저 연결한 채팅방 (G3-2b)", async () => {
		let t = Date.parse("2025-12-01T00:00:00Z");
		const store = new D1HouseholdStore(db(), () => new Date((t += 1000)));
		const h = await store.create({ owner: "telegram:5", members: {}, link: null });
		expect(await store.reportChat(h.id)).toBeNull();
		await store.attachChat(h.id, "telegram:5");
		await store.attachChat(h.id, "telegram:6");
		expect(await store.reportChat(h.id)).toBe("telegram:5");
		await store.attachChat(h.id, "telegram:-55");
		await store.markGroup("telegram:-55");
		await store.markGroup("telegram:-55"); // 두 번 기록해도 됨
		expect(await store.reportChat(h.id)).toBe("telegram:-55");
		const other = await store.create({ owner: "x", members: {}, link: null });
		await store.attachChat(other.id, "telegram:-55"); // 단톡방이 다른 가구로 옮겨감
		expect(await store.reportChat(h.id)).toBe("telegram:5");
	});
});

describe("D1 가구 저장소: 그만 쓰기 (G6-1)", () => {
	const db = () => (env as unknown as { USAGE_DB: D1Database }).USAGE_DB;

	it("가구 지우기: 채팅방 키를 돌려주고 연결·멤버·초대·단톡방 표시를 모두 지움", async () => {
		const store = new D1HouseholdStore(db());
		const h = await store.create({
			owner: "telegram:7",
			members: { "telegram:7": "철수", "telegram:8": "영희" },
			link: { ...LINK, sheetId: "d1-sheet-leave" },
		});
		await store.attachChat(h.id, "telegram:-77");
		await store.attachChat(h.id, "telegram:7");
		await store.markGroup("telegram:-77");
		await store.createInvite(h.id, "telegram:7", "leavecode123", "2099-01-01T00:00:00Z");
		const other = await store.create({ owner: "x", members: {}, link: null });
		await store.attachChat(other.id, "telegram:-78");

		expect((await store.deleteHousehold(h.id)).sort()).toEqual(["telegram:-77", "telegram:7"]);
		expect(await store.get(h.id)).toBeNull();
		expect(await store.byChat("telegram:-77")).toBeNull();
		expect(await store.bySheet("d1-sheet-leave")).toBeNull();
		expect(await store.useInvite("leavecode123", "telegram:9", "2025-12-01T00:00:00Z")).toBeNull();
		expect((await store.byChat("telegram:-78"))?.id).toBe(other.id); // 다른 가구는 그대로
		// 같은 시트로 새 가구를 다시 만들 수 있음
		await expect(
			store.create({ owner: "y", members: {}, link: { ...LINK, sheetId: "d1-sheet-leave" } }),
		).resolves.toBeTruthy();
	});

	it("멤버 나가기·채팅방 떼기", async () => {
		const store = new D1HouseholdStore(db());
		const h = await store.create({
			owner: "telegram:10",
			members: { "telegram:10": "철수", "telegram:11": "영희" },
			link: null,
		});
		await store.attachChat(h.id, "telegram:11");
		await store.attachChat(h.id, "telegram:-110");
		await store.markGroup("telegram:-110");
		await store.removeMember(h.id, "telegram:11");
		await store.detachChat("telegram:11");
		await store.detachChat("telegram:-110");
		expect((await store.get(h.id))?.members).toEqual({ "telegram:10": "철수" });
		expect(await store.byChat("telegram:11")).toBeNull();
		expect(await store.reportChat(h.id)).toBeNull();
	});
});
