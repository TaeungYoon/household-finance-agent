/**
 * 주간 보고서를 보낼 채팅방 목록 (F2). D1(`gachi-usage`)의 `report_chats` 표에 채팅방 키만 저장합니다.
 * - 시트가 연결된 채팅방에서 메시지를 처리할 때 한 번 등록합니다(ChatProcessor).
 * - 예전부터 쓰던 채팅방은 사용 기록(usage_events)에 남은 채팅방 키로도 찾습니다(배포 직후에도 보냄).
 *   시트가 연결되지 않은 채팅방이면 채팅방 쪽에서 아무것도 보내지 않습니다.
 */
export interface ChatRegistry {
	add(chatKey: string): Promise<void>;
	list(): Promise<string[]>;
}

export class D1ChatRegistry implements ChatRegistry {
	private ready = false;
	constructor(private readonly db: D1Database) {}

	private async init() {
		if (this.ready) return;
		await this.db
			.prepare(
				"CREATE TABLE IF NOT EXISTS report_chats (chat TEXT PRIMARY KEY, added_at TEXT NOT NULL)",
			)
			.run();
		this.ready = true;
	}

	async add(chatKey: string): Promise<void> {
		await this.init();
		await this.db
			.prepare("INSERT OR IGNORE INTO report_chats (chat, added_at) VALUES (?, ?)")
			.bind(chatKey, new Date().toISOString())
			.run();
	}

	async list(): Promise<string[]> {
		await this.init();
		const chats = new Set(
			(await this.db.prepare("SELECT chat FROM report_chats").all<{ chat: string }>()).results.map(
				(r) => r.chat,
			),
		);
		try {
			const used = await this.db
				.prepare("SELECT DISTINCT chat FROM usage_events")
				.all<{ chat: string }>();
			for (const r of used.results) chats.add(r.chat);
		} catch {
			// 사용 기록 표가 아직 없으면 등록된 채팅방만
		}
		return [...chats].sort();
	}
}

/**
 * 예약 실행(일요일 09:00 서울)에서 부름: 등록된 채팅방마다 주간 보고서를 보내게 합니다.
 * 한 채팅방이 실패해도 나머지는 계속합니다.
 */
export async function sendWeeklyReports(
	registry: ChatRegistry,
	send: (chatKey: string) => Promise<void>,
	log: (message: string) => void,
): Promise<number> {
	let sent = 0;
	for (const chat of await registry.list()) {
		try {
			await send(chat);
			sent++;
		} catch (error) {
			log(
				`주간 보고서 실패: ${(error as Error).name}: ${String((error as Error).message).slice(0, 200)}`,
			);
		}
	}
	return sent;
}
