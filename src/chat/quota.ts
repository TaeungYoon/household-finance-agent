/**
 * 하루 한도 세기 (G3) — D1 `daily_counts` 표. 숫자만 저장합니다.
 * 한 줄 = (가구 ID 또는 "*", 날짜, 종류) → 횟수. 오래된 줄은 주간 예약 실행에서 지웁니다.
 */
import type { QuotaStore } from "../core/quota.ts";

export class D1QuotaStore implements QuotaStore {
	private ready = false;
	constructor(private readonly db: D1Database) {}

	private async init() {
		if (this.ready) return;
		await this.db
			.prepare(
				`CREATE TABLE IF NOT EXISTS daily_counts (
					scope TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL,
					PRIMARY KEY (scope, day, kind))`,
			)
			.run();
		this.ready = true;
	}

	async add(scope: string, day: string, kind: string): Promise<number> {
		await this.init();
		const row = await this.db
			.prepare(
				`INSERT INTO daily_counts (scope, day, kind, n) VALUES (?, ?, ?, 1)
				 ON CONFLICT (scope, day, kind) DO UPDATE SET n = n + 1
				 RETURNING n`,
			)
			.bind(scope, day, kind)
			.first<{ n: number }>();
		return row?.n ?? 1;
	}

	/** before(YYYY-MM-DD)보다 오래된 줄 지우기 */
	async prune(before: string): Promise<void> {
		await this.init();
		await this.db.prepare("DELETE FROM daily_counts WHERE day < ?").bind(before).run();
	}
}
