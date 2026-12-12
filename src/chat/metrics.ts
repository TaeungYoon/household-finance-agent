/**
 * 공개 지표 (G6-2) — D1 `funnel` 표. 한 줄 = (대상 무작위 ID, 단계) → 처음 온 날짜. 사용자·채팅방 ID 없음.
 */
import { addDays } from "../core/dates.ts";
import {
	type FunnelStep,
	type FunnelStore,
	type FunnelSummary,
	RETAIN_DAYS,
} from "../core/metrics.ts";

export class D1FunnelStore implements FunnelStore {
	private ready = false;
	constructor(private readonly db: D1Database) {}

	private async init() {
		if (this.ready) return;
		await this.db
			.prepare(
				`CREATE TABLE IF NOT EXISTS funnel (
					subject TEXT NOT NULL, step TEXT NOT NULL, day TEXT NOT NULL,
					PRIMARY KEY (subject, step))`,
			)
			.run();
		this.ready = true;
	}

	async mark(subject: string, step: "start" | "linked", day: string) {
		await this.init();
		await this.db
			.prepare("INSERT OR IGNORE INTO funnel (subject, step, day) VALUES (?, ?, ?)")
			.bind(subject, step, day)
			.run();
	}

	async recorded(subject: string, day: string) {
		await this.init();
		await this.db.batch([
			// 첫 기록이 7일 넘게 지났으면 "7일 뒤에도 기록" (첫 기록을 남기기 전에 확인)
			this.db
				.prepare(
					`INSERT OR IGNORE INTO funnel (subject, step, day)
					 SELECT ?, 'retained', ? WHERE EXISTS (
					   SELECT 1 FROM funnel WHERE subject = ? AND step = 'recorded' AND day <= ?)`,
				)
				.bind(subject, day, subject, addDays(day, -RETAIN_DAYS)),
			this.db
				.prepare("INSERT OR IGNORE INTO funnel (subject, step, day) VALUES (?, 'recorded', ?)")
				.bind(subject, day),
		]);
	}

	async summary(today: string): Promise<FunnelSummary> {
		await this.init();
		const since = addDays(today, -(RETAIN_DAYS - 1));
		const cutoff = addDays(today, -RETAIN_DAYS);
		const rows = await this.db
			.prepare(
				`SELECT step, COUNT(*) AS n, SUM(day >= ?) AS recent,
				   SUM(step = 'recorded' AND day <= ?) AS matured
				 FROM funnel GROUP BY step`,
			)
			.bind(since, cutoff)
			.all<{ step: FunnelStep; n: number; recent: number; matured: number }>();
		const result: FunnelSummary = {
			total: { start: 0, linked: 0, recorded: 0, retained: 0 },
			recent: { start: 0, linked: 0, recorded: 0, retained: 0 },
			matured: 0,
		};
		for (const r of rows.results) {
			if (!(r.step in result.total)) continue;
			result.total[r.step] = Number(r.n);
			result.recent[r.step] = Number(r.recent ?? 0);
			result.matured += Number(r.matured ?? 0);
		}
		return result;
	}
}
