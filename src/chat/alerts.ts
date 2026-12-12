/**
 * 오류 알림 간격 (G6-2) — D1 `alerts` 표. 오류 종류마다 마지막으로 알린 시각과 그 뒤 못 알린 횟수만 저장합니다.
 */
import type { AlertState, AlertStore } from "../core/alerts.ts";

export class D1AlertStore implements AlertStore {
	private ready = false;
	constructor(private readonly db: D1Database) {}

	private async init() {
		if (this.ready) return;
		await this.db
			.prepare(
				`CREATE TABLE IF NOT EXISTS alerts (
					kind TEXT PRIMARY KEY, sent_at INTEGER NOT NULL, missed INTEGER NOT NULL)`,
			)
			.run();
		this.ready = true;
	}

	async get(kind: string): Promise<AlertState | null> {
		await this.init();
		const row = await this.db
			.prepare("SELECT sent_at, missed FROM alerts WHERE kind = ?")
			.bind(kind)
			.first<{ sent_at: number; missed: number }>();
		return row ? { sentAt: Number(row.sent_at), missed: Number(row.missed) } : null;
	}

	async sent(kind: string, at: number) {
		await this.init();
		await this.db
			.prepare(
				`INSERT INTO alerts (kind, sent_at, missed) VALUES (?, ?, 0)
				 ON CONFLICT (kind) DO UPDATE SET sent_at = excluded.sent_at, missed = 0`,
			)
			.bind(kind, at)
			.run();
	}

	async skipped(kind: string) {
		await this.init();
		await this.db.prepare("UPDATE alerts SET missed = missed + 1 WHERE kind = ?").bind(kind).run();
	}
}
