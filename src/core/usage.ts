/**
 * 사용 기록과 보고서 (7단계 실사용 검증, 요구사항 §7).
 *
 * 건마다 결과와 처리 시간만 남깁니다. 결제 내용(금액·가맹점·문자 원문·카드번호)은 남기지 않습니다 (NFR-04, §5.5).
 * 결과(outcome): recorded(touched가 비면 "그대로 기록") / cancelled / deleted_original / not_expense / llm_failed / invalid_image
 *   / limited(하루 한도, G3) / paused(비상 스위치, G3)
 */

export interface DraftTrace {
	source: "card_text" | "deposit_text" | "text" | "receipt";
	model: string;
	extractSeconds: number;
	startedAt: string; // ISO
	asked: string[]; // 사용자에게 물어본 값
	touched: string[]; // 사용자가 채우거나 고친 값
	duplicateAsked: boolean;
	inputTokens?: number;
	outputTokens?: number;
}

export interface UsageEvent {
	at: string; // ISO (서울 시간 날짜를 앞 10자리로)
	chat: string;
	outcome: string;
	source: string;
	model: string;
	extractSeconds: number;
	totalSeconds?: number;
	asked: string[];
	touched: string[];
	duplicateAsked: boolean;
	inputTokens?: number;
	outputTokens?: number;
}

export interface UsageLog {
	write(event: UsageEvent): Promise<void>;
	read(since?: string): Promise<UsageEvent[]>;
	/** 가구를 지울 때 (G6-1): 이 채팅방들의 기록에서 채팅방 ID만 지움 (통계 숫자는 남음) */
	forget(chats: string[]): Promise<void>;
}

/** 지운 채팅방의 사용 기록에 남는 채팅방 값 */
export const FORGOTTEN_CHAT = "지움";

export function finishedEvent(
	chat: string,
	trace: DraftTrace,
	outcome: string,
	at: string,
	nowMs: number,
): UsageEvent {
	return {
		at,
		chat,
		outcome,
		source: trace.source,
		model: trace.model,
		extractSeconds: Math.round(trace.extractSeconds * 10) / 10,
		totalSeconds: Math.round((nowMs - Date.parse(trace.startedAt)) / 100) / 10,
		asked: trace.asked,
		touched: [...trace.touched].sort(),
		duplicateAsked: trace.duplicateAsked,
		inputTokens: trace.inputTokens,
		outputTokens: trace.outputTokens,
	};
}

/** 테스트·개발용 */
export class MemoryUsageLog implements UsageLog {
	events: UsageEvent[] = [];
	async write(event: UsageEvent) {
		this.events.push(event);
	}
	async read(since?: string) {
		return this.events.filter((e) => !since || e.at.slice(0, 10) >= since);
	}
	async forget(chats: string[]) {
		for (const e of this.events) if (chats.includes(e.chat)) e.chat = FORGOTTEN_CHAT;
	}
}

/** D1 저장 (테이블은 처음 쓸 때 만듭니다) */
export class D1UsageLog implements UsageLog {
	private ready = false;
	constructor(private readonly db: D1Database) {}

	private async init() {
		if (this.ready) return;
		await this.db
			.prepare(
				`CREATE TABLE IF NOT EXISTS usage_events (
					id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, chat TEXT NOT NULL, outcome TEXT NOT NULL,
					source TEXT, model TEXT, extract_seconds REAL, total_seconds REAL,
					asked TEXT, touched TEXT, duplicate_asked INTEGER, input_tokens INTEGER, output_tokens INTEGER)`,
			)
			.run();
		this.ready = true;
	}

	async write(e: UsageEvent) {
		await this.init();
		await this.db
			.prepare(
				`INSERT INTO usage_events (at, chat, outcome, source, model, extract_seconds, total_seconds, asked, touched, duplicate_asked, input_tokens, output_tokens)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				e.at,
				e.chat,
				e.outcome,
				e.source,
				e.model,
				e.extractSeconds,
				e.totalSeconds ?? null,
				JSON.stringify(e.asked),
				JSON.stringify(e.touched),
				e.duplicateAsked ? 1 : 0,
				e.inputTokens ?? null,
				e.outputTokens ?? null,
			)
			.run();
	}

	async read(since?: string) {
		await this.init();
		const rows = await this.db
			.prepare("SELECT * FROM usage_events WHERE substr(at, 1, 10) >= ? ORDER BY id")
			.bind(since ?? "0000-00-00")
			.all<Record<string, unknown>>();
		return rows.results.map((r) => ({
			at: String(r.at),
			chat: String(r.chat),
			outcome: String(r.outcome),
			source: String(r.source ?? ""),
			model: String(r.model ?? ""),
			extractSeconds: Number(r.extract_seconds ?? 0),
			totalSeconds: r.total_seconds == null ? undefined : Number(r.total_seconds),
			asked: JSON.parse(String(r.asked ?? "[]")),
			touched: JSON.parse(String(r.touched ?? "[]")),
			duplicateAsked: Boolean(r.duplicate_asked),
			inputTokens: r.input_tokens == null ? undefined : Number(r.input_tokens),
			outputTokens: r.output_tokens == null ? undefined : Number(r.output_tokens),
		}));
	}

	async forget(chats: string[]) {
		if (!chats.length) return;
		await this.init();
		await this.db.batch(
			chats.map((chat) =>
				this.db
					.prepare("UPDATE usage_events SET chat = ? WHERE chat = ?")
					.bind(FORGOTTEN_CHAT, chat),
			),
		);
	}
}

// ── 보고서 (/report) ──────────────────────────────────────────────
const TARGET_RATIO = 0.8;
const MIN_RECORDS = 10;
const TARGET_DAYS = 14;
/** 처리 시간 목표 (요구사항 NFR-01, C2단계 확정) */
const TIME_TARGETS: Record<string, number> = {
	card_text: 5,
	deposit_text: 5,
	text: 15,
	receipt: 30,
};
const SOURCE_LABELS: Record<string, string> = {
	card_text: "카드 문자",
	deposit_text: "입금 문자",
	text: "그 밖의 문자",
	receipt: "영수증 사진",
};
const FIELD_LABELS: Record<string, string> = {
	amount: "금액",
	date: "날짜",
	category: "분류",
	merchant: "가맹점",
	payment_method: "결제수단",
	transaction_type: "승인/취소",
	edit: "기타 수정",
};
const OUTCOME_LABELS: Record<string, string> = {
	cancelled: "취소",
	deleted_original: "원래 내역 삭제",
	not_expense: "지출 아님",
	llm_failed: "처리 실패",
	invalid_image: "사진 오류",
	limited: "하루 한도로 막음",
	paused: "쉬는 중이라 막음",
};
/** llama-4-scout neurons / 100만 토큰 (입력, 출력) — Workers AI 요금표 2026-11 */
const NEURONS_PER_M: [number, number] = [24545, 77273];

const day = (iso: string) => iso.slice(0, 10);
const daysBetween = (a: string, b: string) =>
	Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;

export function buildReport(events: UsageEvent[], today: string): string {
	if (!events.length) return "아직 사용 기록이 없어요. 지출을 기록하면 여기에 쌓여요.";
	const lines: string[] = ["📊 공동가계부 사용 보고서"];
	const recorded = events.filter((e) => e.outcome === "recorded");
	const asIs = recorded.filter((e) => e.touched.length === 0);

	lines.push("\n1. 그대로 기록한 비율 (기준: 10건 중 8건 이상)");
	if (recorded.length) {
		const ratio = asIs.length / recorded.length;
		const verdict =
			recorded.length >= MIN_RECORDS
				? ratio >= TARGET_RATIO
					? "✅ 통과"
					: "❌ 미달"
				: `⏳ 판단 보류 (${MIN_RECORDS}건 이상 필요)`;
		lines.push(
			`기록 ${recorded.length}건 중 그대로 ${asIs.length}건 → ${Math.round(ratio * 100)}% ${verdict}`,
		);
		for (const [source, label] of Object.entries(SOURCE_LABELS)) {
			const rs = recorded.filter((e) => e.source === source);
			if (rs.length)
				lines.push(`• ${label}: ${rs.filter((e) => !e.touched.length).length}/${rs.length}`);
		}
	} else {
		lines.push("아직 기록한 건이 없어요.");
	}
	const others = new Map<string, number>();
	for (const e of events)
		if (e.outcome !== "recorded") others.set(e.outcome, (others.get(e.outcome) ?? 0) + 1);
	if (others.size)
		lines.push(
			"기록 외: " + [...others].map(([k, v]) => `${OUTCOME_LABELS[k] ?? k} ${v}건`).join(", "),
		);

	lines.push("\n2. 처리 시간 (확인 카드가 나오기까지)");
	for (const [source, target] of Object.entries(TIME_TARGETS)) {
		const times = events
			.filter((e) => e.source === source && !["llm_failed", "invalid_image", "limited", "paused"].includes(e.outcome))
			.map((e) => e.extractSeconds);
		if (!times.length) continue;
		const worst = Math.max(...times);
		const avg = times.reduce((a, b) => a + b, 0) / times.length;
		lines.push(
			`${worst <= target ? "✅" : "⚠️"} ${SOURCE_LABELS[source]}: 평균 ${avg.toFixed(1)}초, 가장 느림 ${worst.toFixed(1)}초 (기준 ${target}초)`,
		);
	}

	const touched = new Map<string, number>();
	for (const e of recorded) for (const f of e.touched) touched.set(f, (touched.get(f) ?? 0) + 1);
	lines.push("\n3. 많이 고친 값");
	lines.push(
		touched.size
			? [...touched]
					.sort((a, b) => b[1] - a[1])
					.map(([k, v]) => `${FIELD_LABELS[k] ?? k} ${v}건`)
					.join(", ")
			: "고친 값이 없어요.",
	);

	const days = [...new Set(events.map((e) => day(e.at)))].sort();
	const span = daysBetween(days[0], days[days.length - 1]);
	lines.push(`\n4. 사용한 날 (기준: ${TARGET_DAYS}일 동안 매일)`);
	lines.push(`${days[0]} ~ ${days[days.length - 1]} (${span}일 중 ${days.length}일 사용)`);
	lines.push(
		span >= TARGET_DAYS
			? days.length >= TARGET_DAYS
				? "✅ 통과"
				: `❌ 빠진 날 ${span - days.length}일`
			: `⏳ 진행 중 (${TARGET_DAYS - span}일 남음)`,
	);

	const todays = events.filter((e) => day(e.at) === today);
	const neurons = todays.reduce(
		(sum, e) =>
			sum +
			((e.inputTokens ?? 0) * NEURONS_PER_M[0] + (e.outputTokens ?? 0) * NEURONS_PER_M[1]) / 1e6,
		0,
	);
	lines.push(`\n오늘 Workers AI 사용량: 약 ${Math.round(neurons)} neurons (하루 무료 10,000)`);
	return lines.join("\n");
}
