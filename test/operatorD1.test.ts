/** 운영 도구 D1 저장소 (G6-2): 오류 알림 간격, 공개 지표, 공지 받을 곳 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";
import { D1AlertStore } from "../src/chat/alerts.ts";
import { D1HouseholdStore } from "../src/chat/households.ts";
import { D1FunnelStore } from "../src/chat/metrics.ts";

const db = () => (env as unknown as { USAGE_DB: D1Database }).USAGE_DB;

describe("D1 운영 도구 (G6-2)", () => {
	it("오류 알림: 보낸 시각과 그 뒤 못 보낸 횟수", async () => {
		const store = new D1AlertStore(db());
		expect(await store.get("d1-kind")).toBeNull();
		await store.skipped("d1-kind"); // 보낸 적 없으면 아무 일도 없음
		await store.sent("d1-kind", 1000);
		await store.skipped("d1-kind");
		await store.skipped("d1-kind");
		expect(await store.get("d1-kind")).toEqual({ sentAt: 1000, missed: 2 });
		await store.sent("d1-kind", 5000);
		expect(await store.get("d1-kind")).toEqual({ sentAt: 5000, missed: 0 });
	});

	it("공개 지표: 처음 한 번만, 7일 넘게 지난 뒤 기록하면 retained", async () => {
		const f = new D1FunnelStore(db());
		await f.mark("d1-a", "start", "2030-01-01");
		await f.mark("d1-a", "start", "2030-01-05");
		await f.mark("d1-h1", "linked", "2030-01-01");
		await f.recorded("d1-h1", "2030-01-01");
		await f.recorded("d1-h1", "2030-01-08"); // 7일째: 아직
		await f.recorded("d1-h2", "2030-01-09");
		await f.recorded("d1-h1", "2030-01-09");
		await f.recorded("d1-h1", "2030-01-10");
		const s = await f.summary("2030-01-09");
		// 1/1에 온 단계는 최근 7일(1/3~1/9)에 안 들어감. h1은 1/9에 7일 뒤 기록
		expect(s.total).toEqual({ start: 1, linked: 1, recorded: 2, retained: 1 });
		expect(s.recent).toEqual({ start: 0, linked: 0, recorded: 1, retained: 1 });
		expect(s.matured).toBe(1);
	});

	it("공지 받을 곳: 가구마다 한 곳, 단톡방 먼저", async () => {
		let t = Date.parse("2030-02-01T00:00:00Z");
		const store = new D1HouseholdStore(db(), () => new Date((t += 1000)));
		const a = await store.create({ owner: "telegram:901", members: {}, link: null });
		await store.attachChat(a.id, "telegram:901");
		await store.attachChat(a.id, "telegram:-901");
		await store.markGroup("telegram:-901");
		const b = await store.create({ owner: "telegram:902", members: {}, link: null });
		await store.attachChat(b.id, "telegram:902");
		await store.attachChat(b.id, "telegram:903");
		const chats = await store.allReportChats();
		expect(chats).toContain("telegram:-901");
		expect(chats).toContain("telegram:902");
		expect(chats).not.toContain("telegram:901");
		expect(chats).not.toContain("telegram:903");
	});
});
