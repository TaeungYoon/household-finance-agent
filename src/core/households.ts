/**
 * 가구 (G2): 가계부 시트 하나와 그 시트를 같이 쓰는 멤버들.
 *
 * - 채팅방(텔레그램 1:1, 단톡방) 여러 개가 한 가구에 연결될 수 있습니다.
 * - 시트 하나는 한 가구에만 연결됩니다 (다른 가구가 남의 시트에 기록하지 못하게).
 * - 결제자 목록(오늘 총지출의 사람별 합계 등)은 가구 멤버의 이름입니다.
 *
 * 저장은 `HouseholdStore` 뒤에 숨깁니다. 배포본은 D1(`src/chat/households.ts`),
 * 테스트는 아래 `MemoryHouseholdStore`.
 */
import type { ChatLink } from "./chatData.ts";

export interface Household {
	id: string;
	/** 가계부를 처음 만든 사람 (userKey). 새 멤버 승인을 맡음 (G2-2) */
	owner: string;
	/** userKey → 이름 (결제자 이름) */
	members: Record<string, string>;
	link: ChatLink | null;
}

export interface HouseholdStore {
	get(householdId: string): Promise<Household | null>;
	/** 이 사람이 멤버인 가구들 (다른 채팅방에서 같은 가계부를 쓰게 할 때) */
	householdsOf(userKey: string): Promise<Household[]>;
	/** 초대 코드 만들기 (한 번만 쓸 수 있음, expiresAt까지) */
	createInvite(householdId: string, by: string, code: string, expiresAt: string): Promise<void>;
	/** 초대 코드 쓰기: 아직 안 썼고 기한 안이면 가구 ID (쓴 것으로 표시), 아니면 null */
	useInvite(code: string, by: string, now: string): Promise<string | null>;
	/** 이 채팅방이 연결된 가구 */
	byChat(chatKey: string): Promise<Household | null>;
	/** 이 시트를 쓰는 가구 */
	bySheet(sheetId: string): Promise<Household | null>;
	/** 새 가구 (아직 채팅방 연결 없음) */
	create(init: Omit<Household, "id">): Promise<Household>;
	/** 채팅방을 가구에 연결 (이미 다른 가구에 연결되어 있었으면 옮김) */
	attachChat(householdId: string, chatKey: string): Promise<void>;
	/** 시트 연결 바꾸기 */
	setLink(householdId: string, link: ChatLink): Promise<void>;
	/** 멤버 추가 (이미 있으면 이름만 바꿈) */
	addMember(householdId: string, userKey: string, name: string): Promise<void>;
	/** 이 채팅방이 단톡방이라고 기록 (주간 보고서 보낼 곳 고르기, G3-2b) */
	markGroup(chatKey: string): Promise<void>;
	/** 주간 보고서를 보낼 채팅방 하나: 단톡방 먼저, 그다음 먼저 연결된 채팅방 (G3-2b). 없으면 null */
	reportChat(householdId: string): Promise<string | null>;
	/** 모든 가구의 보고서 채팅방 (G6-2 /announce, 가구당 한 곳: 단톡방 먼저) */
	allReportChats(): Promise<string[]>;
	/** 가구를 지움: 가구·멤버·채팅방 연결·초대 코드·단톡방 표시 (G6-1 /leave). 연결돼 있던 채팅방들을 돌려줌 */
	deleteHousehold(householdId: string): Promise<string[]>;
	/** 멤버 한 명이 가구에서 나감 (G6-1) */
	removeMember(householdId: string, userKey: string): Promise<void>;
	/** 채팅방을 가구에서 떼어 냄 (G6-1) */
	detachChat(chatKey: string): Promise<void>;
}

/** 이름이 겹치면 숫자를 붙임 (사람별 합계가 섞이지 않게) */
export function uniqueName(members: Record<string, string>, userKey: string, name: string): string {
	const taken = new Set(
		Object.entries(members)
			.filter(([key]) => key !== userKey)
			.map(([, n]) => n),
	);
	if (!taken.has(name)) return name;
	for (let i = 2; ; i++) if (!taken.has(`${name}${i}`)) return `${name}${i}`;
}

/** 메모리 안의 가구 저장소 (테스트용, 결과는 D1 저장소와 같아야 함) */
export class MemoryHouseholdStore implements HouseholdStore {
	households = new Map<string, Household>();
	/** 채팅방 → 가구 (넣은 순서 = 연결한 순서) */
	chats = new Map<string, string>();
	groups = new Set<string>();
	invites = new Map<string, { householdId: string; expiresAt: string; usedBy?: string }>();
	private seq = 0;

	private copy(h: Household | undefined): Household | null {
		return h ? structuredClone(h) : null;
	}

	async get(householdId: string) {
		return this.copy(this.households.get(householdId));
	}

	async householdsOf(userKey: string) {
		return [...this.households.values()]
			.filter((h) => userKey in h.members)
			.map((h) => structuredClone(h));
	}

	async createInvite(householdId: string, _by: string, code: string, expiresAt: string) {
		this.invites.set(code, { householdId, expiresAt });
	}

	async useInvite(code: string, by: string, now: string) {
		const invite = this.invites.get(code);
		if (!invite || invite.usedBy || invite.expiresAt <= now) return null;
		invite.usedBy = by;
		return invite.householdId;
	}

	async byChat(chatKey: string) {
		const id = this.chats.get(chatKey);
		return this.copy(id ? this.households.get(id) : undefined);
	}

	async bySheet(sheetId: string) {
		return this.copy([...this.households.values()].find((h) => h.link?.sheetId === sheetId));
	}

	async create(init: Omit<Household, "id">) {
		if (init.link && (await this.bySheet(init.link.sheetId)))
			throw new Error("이미 다른 가구에 연결된 시트");
		const h: Household = { id: `h${++this.seq}`, ...structuredClone(init) };
		this.households.set(h.id, h);
		return structuredClone(h);
	}

	async attachChat(householdId: string, chatKey: string) {
		this.chats.delete(chatKey); // 다시 연결하면 연결 시각이 바뀜 (D1과 같게)
		this.chats.set(chatKey, householdId);
	}

	async setLink(householdId: string, link: ChatLink) {
		const other = await this.bySheet(link.sheetId);
		if (other && other.id !== householdId) throw new Error("이미 다른 가구에 연결된 시트");
		this.households.get(householdId)!.link = structuredClone(link);
	}

	async addMember(householdId: string, userKey: string, name: string) {
		this.households.get(householdId)!.members[userKey] = name;
	}

	async markGroup(chatKey: string) {
		this.groups.add(chatKey);
	}

	async reportChat(householdId: string) {
		const chats = [...this.chats].filter(([, h]) => h === householdId).map(([chat]) => chat);
		return chats.find((chat) => this.groups.has(chat)) ?? chats[0] ?? null;
	}

	async allReportChats() {
		const ids = [...new Set(this.chats.values())];
		const chats = await Promise.all(ids.map((id) => this.reportChat(id)));
		return chats.filter((chat): chat is string => chat != null);
	}

	async deleteHousehold(householdId: string) {
		const chats = [...this.chats].filter(([, h]) => h === householdId).map(([chat]) => chat);
		for (const chat of chats) {
			this.chats.delete(chat);
			this.groups.delete(chat);
		}
		for (const [code, invite] of this.invites)
			if (invite.householdId === householdId) this.invites.delete(code);
		this.households.delete(householdId);
		return chats;
	}

	async removeMember(householdId: string, userKey: string) {
		const h = this.households.get(householdId);
		if (h) delete h.members[userKey];
	}

	async detachChat(chatKey: string) {
		this.chats.delete(chatKey);
		this.groups.delete(chatKey);
	}
}
