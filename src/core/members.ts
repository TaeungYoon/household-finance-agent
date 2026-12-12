/**
 * 가구 멤버 규칙 (G2-2). `Agent`가 부릅니다.
 *
 * - 채팅방의 가구를 찾아 시트 연결·멤버를 ChatData에 복사 (예전 채팅방은 가구로 옮김, G2-1)
 * - 단톡방에서 멤버가 아닌 사람이 말하면 → 가계부를 만든 사람(owner)에게 [추가][거절]을 물음.
 *   승인 전에는 그 사람의 메시지를 처리하지 않음 (AI도 부르지 않음)
 * - 초대 링크(/invite): 한 번만, 7일. 링크를 누른 사람은 멤버가 되고 그 채팅방이 가구에 연결됨
 * - 이미 멤버인 가구는 다른 채팅방에서 버튼 하나로 같이 쓰기
 * - 새 가계부는 베타 명단(ALLOWED_USERS)의 사람만 만들 수 있음 (비어 있으면 누구나)
 * - /name: 결제자 이름 바꾸기 (가구 안에서 겹치지 않게)
 * - /leave (G6-1): 가계부를 만든 사람은 가구 전체를 지우고, 멤버는 나만 빠짐. 둘 다 한 번 더 확인
 */
import { type ChatData, resetChat } from "./chatData.ts";
import * as fmt from "./formatter.ts";
import { type Household, type HouseholdStore, uniqueName } from "./households.ts";
import type { IncomingMessage, Reply } from "./types.ts";

export interface MembershipDeps {
	households: HouseholdStore;
	/** 새 가계부를 만들 수 있는 사람 → 이름(없으면 ""). 비어 있으면 누구나 (베타 명단) */
	betaUsers: Record<string, string>;
	/** 초대 코드 → 링크 (텔레그램: t.me/<봇>?start=join_<코드>) */
	inviteLink?: (code: string) => Promise<string>;
	now: () => Date;
	log?: (message: string) => void;
}

export const INVITE_DAYS = 7;
const MAX_NAME = 12;

/** 초대 코드: 헷갈리는 글자(0/O, 1/l)를 뺀 12자 */
function newCode(): string {
	const letters = "abcdefghjkmnpqrstuvwxyz23456789";
	const bytes = crypto.getRandomValues(new Uint8Array(12));
	return [...bytes].map((b) => letters[b % letters.length]).join("");
}

const ownerName = (h: Household) => h.members[h.owner] || "가계부를 만든 분";

export class Membership {
	constructor(private readonly deps: MembershipDeps) {}

	private get store() {
		return this.deps.households;
	}

	/** 새 가계부를 만들 수 있는지 (베타 명단) */
	canCreate(userKey: string): boolean {
		const beta = this.deps.betaUsers;
		return !Object.keys(beta).length || userKey in beta;
	}

	/** 새 멤버·새 가계부를 만든 사람의 이름: 베타 명단의 이름 → 창구 이름 → "나" */
	newcomerName(msg: IncomingMessage): string {
		return (this.deps.betaUsers[msg.userKey] || msg.userName || "나").trim().slice(0, MAX_NAME);
	}

	/**
	 * 이 채팅방의 가구를 찾아 시트 연결·멤버를 ChatData에 복사합니다 (G2).
	 * 가구가 없는데 시트가 연결된 예전 채팅방이면 가구로 옮기고, 같은 시트를 쓰는 가구가 있으면
	 * (같은 부부의 1:1 대화와 단톡방) 그 가구에 합칩니다.
	 */
	async resolve(chatKey: string, data: ChatData, userKey?: string): Promise<Household | null> {
		let h = await this.store.byChat(chatKey);
		// 가구가 지워진 채팅방(G6-1)은 남은 시트 연결로 가구를 다시 만들지 않고 연결을 비움
		if (!h && data.link && !data.inHousehold) {
			h = await this.store.bySheet(data.link.sheetId);
			if (!h) h = await this.adopt(data, userKey);
			await this.store.attachChat(h.id, chatKey);
			this.deps.log?.("예전 채팅방을 가구로 옮김");
		}
		this.mirror(h, data);
		return h;
	}

	/** 가구 → 채팅방 상태. 멤버는 가계부를 만든 사람을 맨 앞에 (출력설정의 `{멤버1}`, G4) */
	private mirror(h: Household | null, data: ChatData) {
		data.inHousehold = h != null;
		data.householdId = h?.id ?? null;
		data.link = h?.link ?? null;
		data.members =
			h && h.owner in h.members
				? { [h.owner]: h.members[h.owner], ...h.members }
				: { ...h?.members };
	}

	/** G2 전에 시트를 연결한 채팅방 → 가구. 멤버는 베타 명단에서 이름이 있는 사람들 */
	private async adopt(data: ChatData, userKey?: string): Promise<Household> {
		const link = data.link!;
		const named = Object.fromEntries(Object.entries(this.deps.betaUsers).filter(([, n]) => n));
		const owner =
			Object.keys(named).find((key) => named[key] === link.linkedBy) ??
			userKey ??
			Object.keys(named)[0] ??
			"";
		// 같은 시트의 다른 채팅방이 동시에 먼저 만들었으면 그 가구를 씀 (시트 하나 = 가구 하나)
		return this.store.create({ owner, members: named, link }).catch(async (error: unknown) => {
			const made = await this.store.bySheet(link.sheetId);
			if (!made) throw error;
			return made;
		});
	}

	/** 시트 연결 성공 뒤 가구에 저장: 새 가구 / 연결 바꾸기 / 그 시트를 쓰는 가구에 이 채팅방 합치기 */
	async saveLink(msg: IncomingMessage, h: Household | null, data: ChatData): Promise<void> {
		const link = data.link;
		if (!link) return;
		const holder = await this.store.bySheet(link.sheetId);
		if (holder && holder.id !== h?.id) await this.store.attachChat(holder.id, msg.chatKey);
		else if (h) await this.store.setLink(h.id, link);
		else {
			const created = await this.store.create({
				owner: msg.userKey,
				members: { [msg.userKey]: this.newcomerName(msg) },
				link,
			});
			await this.store.attachChat(created.id, msg.chatKey);
		}
		await this.resolve(msg.chatKey, data);
	}

	/** 다른 가구가 쓰는 시트이고 그 가구의 멤버가 아니면 연결을 막는 안내 (시트 하나 = 가구 하나) */
	async sheetTaken(sheetId: string, h: Household | null, userKey: string): Promise<string | null> {
		const holder = await this.store.bySheet(sheetId);
		if (!holder || holder.id === h?.id || holder.members[userKey]) return null;
		return fmt.SHEET_TAKEN;
	}

	/** 내가 멤버인 (시트가 연결된) 가구들: 이 채팅방에서 같이 쓰기 버튼 */
	async useChoices(userKey: string) {
		const mine = (await this.store.householdsOf(userKey)).filter((h) => h.link);
		return mine.map((h) => ({ label: fmt.useHouseholdLabel(ownerName(h)), action: `use:${h.id}` }));
	}

	// ── 단톡방 새 멤버 승인 ────────────────────────────────────────
	/** 멤버가 아닌 사람의 입력: 처음 한 번만 owner에게 묻고, 그 뒤로는 조용히 무시 */
	stranger(msg: IncomingMessage, h: Household, data: ChatData): Reply[] {
		if (msg.action?.startsWith("join")) return []; // 남의 승인 버튼
		const requests = (data.joinRequests ??= {});
		if (requests[msg.userKey]) return [];
		const name = (msg.userName || "새 멤버").trim().slice(0, MAX_NAME);
		requests[msg.userKey] = { name };
		return [this.joinCard(msg.userKey, name, h)];
	}

	private joinCard(userKey: string, name: string, h: Household): Reply {
		return {
			text: fmt.joinQuestion(name, ownerName(h)),
			choices: [
				{ label: "✅ 멤버로 추가", action: `joinok:${userKey}` },
				{ label: "❌ 거절", action: `joinno:${userKey}` },
			],
		};
	}

	/** [추가]/[거절] 버튼: owner만 */
	async decide(
		msg: IncomingMessage,
		h: Household,
		data: ChatData,
		ok: boolean,
		target: string,
	): Promise<Reply> {
		const request = data.joinRequests?.[target];
		if (!request || request.rejected) return { text: fmt.EXPIRED };
		if (msg.userKey !== h.owner) {
			// 누른 카드의 버튼은 창구에서 없어지므로 다시 보여 줌
			const card = this.joinCard(target, request.name, h);
			return { ...card, text: `${fmt.OWNER_ONLY}\n\n${card.text}` };
		}
		if (!ok) {
			request.rejected = true;
			return { text: fmt.joinRejectedText(request.name) };
		}
		const name = uniqueName(h.members, target, request.name);
		await this.store.addMember(h.id, target, name);
		h.members[target] = name;
		delete data.joinRequests![target];
		this.mirror(h, data);
		return { text: fmt.joinedText(name) };
	}

	// ── 초대 링크 ───────────────────────────────────────────────
	async invite(msg: IncomingMessage, h: Household): Promise<Reply> {
		if (msg.userKey !== h.owner) return { text: fmt.OWNER_ONLY };
		const code = newCode();
		const expires = new Date(this.deps.now().getTime() + INVITE_DAYS * 86_400_000);
		await this.store.createInvite(h.id, msg.userKey, code, expires.toISOString());
		const link = this.deps.inviteLink ? await this.deps.inviteLink(code) : `/start join_${code}`;
		return { text: fmt.inviteText(link, INVITE_DAYS) };
	}

	/** 초대 링크로 들어옴 (/start join_코드): 멤버가 되고, 이 채팅방이 가구에 연결 안 됐으면 연결 */
	async join(
		msg: IncomingMessage,
		current: Household | null,
		data: ChatData,
		code: string,
	): Promise<Reply> {
		const id = await this.store.useInvite(code, msg.userKey, this.deps.now().toISOString());
		const h = id ? await this.store.get(id) : null;
		if (!h) return { text: fmt.INVITE_INVALID };
		const already = msg.userKey in h.members;
		const name = already
			? h.members[msg.userKey]
			: uniqueName(h.members, msg.userKey, this.newcomerName(msg));
		if (!already) await this.store.addMember(h.id, msg.userKey, name);
		if (!current) await this.store.attachChat(h.id, msg.chatKey);
		await this.resolve(msg.chatKey, data);
		return { text: already ? fmt.ALREADY_MEMBER : fmt.joinedText(name) };
	}

	/** [🏠 OO님의 가계부를 여기서 쓰기]: 내가 멤버인 가구를 이 채팅방에 연결 */
	async use(msg: IncomingMessage, data: ChatData, householdId: string): Promise<Reply> {
		const h = await this.store.get(householdId);
		if (!h?.link || !(msg.userKey in h.members)) return { text: fmt.EXPIRED };
		await this.store.attachChat(h.id, msg.chatKey);
		await this.resolve(msg.chatKey, data);
		return { text: fmt.attachedText(ownerName(h)) };
	}

	// ── 이름 ────────────────────────────────────────────────────
	async rename(msg: IncomingMessage, h: Household, data: ChatData): Promise<Reply> {
		const current = h.members[msg.userKey];
		const wanted = msg.args?.trim();
		if (!wanted) return { text: fmt.nameText(current) };
		if (wanted.length > MAX_NAME || /[,\n]/.test(wanted)) return { text: fmt.NAME_INVALID };
		const name = uniqueName(h.members, msg.userKey, wanted);
		await this.store.addMember(h.id, msg.userKey, name);
		h.members[msg.userKey] = name;
		this.mirror(h, data);
		return { text: fmt.renamedText(name) };
	}

	// ── 그만 쓰기 (G6-1) ────────────────────────────────────────
	/**
	 * /leave: 만든 사람이면 [🗑 가계부 지우기](leave:가구), 멤버면 [👋 나가기](quit:가구)를 한 번 더 확인.
	 * 단톡방에서 남의 버튼을 눌러도 뜻이 바뀌지 않게 버튼을 나눔
	 */
	leaveQuestion(msg: IncomingMessage, h: Household): Reply {
		const owner = msg.userKey === h.owner;
		const others = Object.entries(h.members)
			.filter(([key]) => key !== h.owner)
			.map(([, name]) => name);
		return {
			text: owner ? fmt.leaveOwnerQuestion(others) : fmt.leaveMemberQuestion(ownerName(h)),
			choices: [
				{
					label: owner ? fmt.LEAVE_OWNER_LABEL : fmt.LEAVE_MEMBER_LABEL,
					action: `${owner ? "leave" : "quit"}:${h.id}`,
				},
				{ label: fmt.LEAVE_KEEP_LABEL, action: "leave:no" },
			],
		};
	}

	/**
	 * [가계부 지우기]/[나가기]: 만든 사람이면 가구를 지우고 그 가구의 채팅방 키들을 돌려줌.
	 * 멤버면 가구에서 빠지고, 1:1 대화면 이 채팅방도 가구에서 뗌 (단톡방은 다른 멤버가 계속 씀).
	 * 어느 쪽이든 이 채팅방 상태는 처음처럼 비움 (단톡방의 멤버는 연결만 다시 복사)
	 */
	async leave(msg: IncomingMessage, h: Household, data: ChatData): Promise<string[]> {
		if (msg.userKey === h.owner) {
			const chats = await this.store.deleteHousehold(h.id);
			resetChat(data);
			return chats;
		}
		await this.store.removeMember(h.id, msg.userKey);
		delete h.members[msg.userKey];
		if (msg.group) this.mirror(h, data);
		else {
			await this.store.detachChat(msg.chatKey);
			resetChat(data);
		}
		return [];
	}

	/** 멤버가 아닌 사람의 1:1 대화(나간 멤버): 가구에서 떼고 처음 상태로 */
	async detachStranger(msg: IncomingMessage, data: ChatData): Promise<void> {
		await this.store.detachChat(msg.chatKey);
		resetChat(data);
	}
}
