/**
 * 운영자 받은 편지함 (G5-1): D1(`gachi-usage`) 표 `inbox`.
 * 가린 문자 형식과 사용자 의견만 저장합니다. 채팅방·사용자 ID는 저장하지 않습니다.
 */
import type { InboxItem, InboxStore } from "../core/feedback.ts";

export class D1InboxStore implements InboxStore {
	private ready = false;
	constructor(private readonly db: D1Database) {}

	private async init() {
		if (this.ready) return;
		await this.db
			.prepare(
				"CREATE TABLE IF NOT EXISTS inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL, text TEXT NOT NULL)",
			)
			.run();
		this.ready = true;
	}

	async add(item: InboxItem) {
		await this.init();
		await this.db
			.prepare("INSERT INTO inbox (at, kind, note, text) VALUES (?, ?, ?, ?)")
			.bind(item.at, item.kind, item.note, item.text)
			.run();
	}

	async recent(limit: number) {
		await this.init();
		const rows = await this.db
			.prepare("SELECT at, kind, note, text FROM inbox ORDER BY id DESC LIMIT ?")
			.bind(limit)
			.all<InboxItem>();
		return rows.results;
	}

	async count() {
		await this.init();
		const row = await this.db.prepare("SELECT COUNT(*) AS n FROM inbox").first<{ n: number }>();
		return row?.n ?? 0;
	}
}
