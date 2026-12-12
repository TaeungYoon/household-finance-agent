/**
 * 가구 저장소: D1(`gachi-usage`) 표 3개 (G2).
 * - households: 가구 하나 = 한 줄 (owner, 연결된 시트). 시트 ID는 겹칠 수 없음 (시트 하나 = 가구 하나)
 * - household_members: 가구의 멤버와 이름
 * - household_chats: 채팅방 → 가구
 * - household_invites: 초대 코드 (한 번만, 기한 있음, G2-2)
 * - group_chats: 단톡방인 채팅방 (주간 보고서는 가구당 한 곳, 단톡방 먼저, G3-2b)
 * 표는 처음 쓸 때 만듭니다. 결제 내용은 저장하지 않습니다.
 */
import type { ChatLink } from "../core/chatData.ts";
import type { Household, HouseholdStore } from "../core/households.ts";

const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS households (
		id TEXT PRIMARY KEY,
		owner TEXT NOT NULL,
		sheet_id TEXT UNIQUE,
		ledger_tab TEXT,
		linked_by TEXT,
		linked_at TEXT,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS household_members (
		household_id TEXT NOT NULL,
		user_key TEXT NOT NULL,
		name TEXT NOT NULL,
		joined_at TEXT NOT NULL,
		PRIMARY KEY (household_id, user_key)
	)`,
	`CREATE TABLE IF NOT EXISTS household_chats (
		chat_key TEXT PRIMARY KEY,
		household_id TEXT NOT NULL,
		attached_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS household_invites (
		code TEXT PRIMARY KEY,
		household_id TEXT NOT NULL,
		created_by TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		used_by TEXT,
		used_at TEXT
	)`,
	`CREATE TABLE IF NOT EXISTS group_chats (
		chat_key TEXT PRIMARY KEY,
		marked_at TEXT NOT NULL
	)`,
];

interface HouseholdRow {
	id: string;
	owner: string;
	sheet_id: string | null;
	ledger_tab: string | null;
	linked_by: string | null;
	linked_at: string | null;
}

export class D1HouseholdStore implements HouseholdStore {
	private ready = false;
	constructor(
		private readonly db: D1Database,
		private readonly now: () => Date = () => new Date(),
	) {}

	private async init() {
		if (this.ready) return;
		await this.db.batch(SCHEMA.map((sql) => this.db.prepare(sql)));
		this.ready = true;
	}

	private stamp() {
		return this.now().toISOString();
	}

	private async load(row: HouseholdRow | null): Promise<Household | null> {
		if (!row) return null;
		const members = await this.db
			.prepare(
				"SELECT user_key, name FROM household_members WHERE household_id = ? ORDER BY joined_at",
			)
			.bind(row.id)
			.all<{ user_key: string; name: string }>();
		const link: ChatLink | null = row.sheet_id
			? {
					sheetId: row.sheet_id,
					ledgerTab: row.ledger_tab ?? "",
					linkedBy: row.linked_by ?? "",
					linkedAt: row.linked_at ?? "",
				}
			: null;
		return {
			id: row.id,
			owner: row.owner,
			members: Object.fromEntries(members.results.map((m) => [m.user_key, m.name])),
			link,
		};
	}

	async get(householdId: string) {
		await this.init();
		return this.load(
			await this.db
				.prepare("SELECT * FROM households WHERE id = ?")
				.bind(householdId)
				.first<HouseholdRow>(),
		);
	}

	async householdsOf(userKey: string) {
		await this.init();
		const rows = await this.db
			.prepare(
				"SELECT h.* FROM households h JOIN household_members m ON m.household_id = h.id WHERE m.user_key = ? ORDER BY h.created_at",
			)
			.bind(userKey)
			.all<HouseholdRow>();
		const found: Household[] = [];
		for (const row of rows.results) found.push((await this.load(row))!);
		return found;
	}

	async createInvite(householdId: string, by: string, code: string, expiresAt: string) {
		await this.init();
		await this.db
			.prepare(
				"INSERT INTO household_invites (code, household_id, created_by, expires_at) VALUES (?, ?, ?, ?)",
			)
			.bind(code, householdId, by, expiresAt)
			.run();
	}

	async useInvite(code: string, by: string, now: string) {
		await this.init();
		// 한 문장으로 확인과 표시를 같이 함 (두 사람이 동시에 써도 한 명만 성공)
		const row = await this.db
			.prepare(
				"UPDATE household_invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL AND expires_at > ? RETURNING household_id",
			)
			.bind(by, now, code, now)
			.first<{ household_id: string }>();
		return row?.household_id ?? null;
	}

	async byChat(chatKey: string) {
		await this.init();
		const row = await this.db
			.prepare(
				"SELECT h.* FROM households h JOIN household_chats c ON c.household_id = h.id WHERE c.chat_key = ?",
			)
			.bind(chatKey)
			.first<HouseholdRow>();
		return this.load(row);
	}

	async bySheet(sheetId: string) {
		await this.init();
		const row = await this.db
			.prepare("SELECT * FROM households WHERE sheet_id = ?")
			.bind(sheetId)
			.first<HouseholdRow>();
		return this.load(row);
	}

	async create(init: Omit<Household, "id">) {
		await this.init();
		const id = crypto.randomUUID();
		const at = this.stamp();
		const l = init.link;
		await this.db.batch([
			this.db
				.prepare(
					"INSERT INTO households (id, owner, sheet_id, ledger_tab, linked_by, linked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
				)
				.bind(
					id,
					init.owner,
					l?.sheetId ?? null,
					l?.ledgerTab ?? null,
					l?.linkedBy ?? null,
					l?.linkedAt ?? null,
					at,
				),
			...Object.entries(init.members).map(([userKey, name]) =>
				this.db
					.prepare(
						"INSERT INTO household_members (household_id, user_key, name, joined_at) VALUES (?, ?, ?, ?)",
					)
					.bind(id, userKey, name, at),
			),
		]);
		return { id, ...structuredClone(init) };
	}

	async attachChat(householdId: string, chatKey: string) {
		await this.init();
		await this.db
			.prepare(
				"INSERT INTO household_chats (chat_key, household_id, attached_at) VALUES (?, ?, ?) " +
					"ON CONFLICT (chat_key) DO UPDATE SET household_id = excluded.household_id, attached_at = excluded.attached_at",
			)
			.bind(chatKey, householdId, this.stamp())
			.run();
	}

	async setLink(householdId: string, link: ChatLink) {
		await this.init();
		await this.db
			.prepare(
				"UPDATE households SET sheet_id = ?, ledger_tab = ?, linked_by = ?, linked_at = ? WHERE id = ?",
			)
			.bind(link.sheetId, link.ledgerTab, link.linkedBy, link.linkedAt, householdId)
			.run();
	}

	async addMember(householdId: string, userKey: string, name: string) {
		await this.init();
		await this.db
			.prepare(
				"INSERT INTO household_members (household_id, user_key, name, joined_at) VALUES (?, ?, ?, ?) " +
					"ON CONFLICT (household_id, user_key) DO UPDATE SET name = excluded.name",
			)
			.bind(householdId, userKey, name, this.stamp())
			.run();
	}

	async markGroup(chatKey: string) {
		await this.init();
		await this.db
			.prepare("INSERT OR IGNORE INTO group_chats (chat_key, marked_at) VALUES (?, ?)")
			.bind(chatKey, this.stamp())
			.run();
	}

	async reportChat(householdId: string) {
		await this.init();
		const row = await this.db
			.prepare(
				"SELECT c.chat_key FROM household_chats c LEFT JOIN group_chats g ON g.chat_key = c.chat_key " +
					"WHERE c.household_id = ? ORDER BY (g.chat_key IS NOT NULL) DESC, c.attached_at, c.chat_key LIMIT 1",
			)
			.bind(householdId)
			.first<{ chat_key: string }>();
		return row?.chat_key ?? null;
	}

	async allReportChats() {
		await this.init();
		// 가구마다 맨 앞 한 줄: 단톡방 먼저, 그다음 먼저 연결한 채팅방 (reportChat과 같은 순서)
		const rows = await this.db
			.prepare(
				"SELECT c.household_id, c.chat_key FROM household_chats c LEFT JOIN group_chats g ON g.chat_key = c.chat_key " +
					"ORDER BY c.household_id, (g.chat_key IS NOT NULL) DESC, c.attached_at, c.chat_key",
			)
			.all<{ household_id: string; chat_key: string }>();
		const first = new Map<string, string>();
		for (const r of rows.results)
			if (!first.has(r.household_id)) first.set(r.household_id, r.chat_key);
		return [...first.values()];
	}

	async deleteHousehold(householdId: string) {
		await this.init();
		const chats = await this.db
			.prepare("SELECT chat_key FROM household_chats WHERE household_id = ?")
			.bind(householdId)
			.all<{ chat_key: string }>();
		const keys = chats.results.map((r) => r.chat_key);
		await this.db.batch([
			...keys.map((chat) =>
				this.db.prepare("DELETE FROM group_chats WHERE chat_key = ?").bind(chat),
			),
			this.db.prepare("DELETE FROM household_chats WHERE household_id = ?").bind(householdId),
			this.db.prepare("DELETE FROM household_members WHERE household_id = ?").bind(householdId),
			this.db.prepare("DELETE FROM household_invites WHERE household_id = ?").bind(householdId),
			this.db.prepare("DELETE FROM households WHERE id = ?").bind(householdId),
		]);
		return keys;
	}

	async removeMember(householdId: string, userKey: string) {
		await this.init();
		await this.db
			.prepare("DELETE FROM household_members WHERE household_id = ? AND user_key = ?")
			.bind(householdId, userKey)
			.run();
	}

	async detachChat(chatKey: string) {
		await this.init();
		await this.db.batch([
			this.db.prepare("DELETE FROM household_chats WHERE chat_key = ?").bind(chatKey),
			this.db.prepare("DELETE FROM group_chats WHERE chat_key = ?").bind(chatKey),
		]);
	}
}
