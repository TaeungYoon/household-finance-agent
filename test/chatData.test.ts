import { describe, expect, it } from "vitest";
import { CHAT_VERSION, emptyChat, migrateChat } from "../src/core/chatData.ts";

describe("migrateChat (저장 형식 이전, G1)", () => {
	it("저장된 상태가 없으면 빈 상태 (지금 버전)", () => {
		expect(migrateChat(undefined)).toEqual(emptyChat());
		expect(migrateChat(undefined).version).toBe(CHAT_VERSION);
	});

	it("버전 없는 예전 상태: 연결·초안은 그대로, 빠진 칸은 기본값", () => {
		const old = {
			link: {
				sheetId: "abc",
				ledgerTab: "지출내역",
				linkedBy: "철수",
				linkedAt: "2026-12-01 10:00",
			},
			awaitingSheetUrl: false,
			awaitingCorrection: null,
			awaitingField: null,
			drafts: {},
			// removals 없음 (F1 전에 저장된 상태)
		};
		const data = migrateChat(old);
		expect(data.version).toBe(CHAT_VERSION);
		expect(data.link).toEqual(old.link);
		expect(data.removals).toEqual({});
	});

	it("이미 지금 형식이면 내용이 바뀌지 않음", () => {
		const current = { ...emptyChat(), awaitingSheetUrl: true };
		expect(migrateChat(structuredClone(current))).toEqual(current);
	});
});
