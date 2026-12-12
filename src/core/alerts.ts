/**
 * 운영자 오류 알림 (G6-2). 예상하지 못한 오류(코드 오류, AI 연결 실패, 구글 시트 한도·서버 오류 등)를
 * 운영자 1:1 대화로 바로 알립니다. 같은 종류는 1시간에 한 번만 보내고, 그 사이에 몇 번 더 났는지는
 * 다음 알림에 붙입니다. 모든 채팅방(Durable Object)이 같이 세야 하므로 숫자는 저장소(D1)에 둡니다.
 *
 * 결제 내용·채팅방 ID는 넣지 않습니다. 자세한 내용은 숫자를 0으로 바꾸고 짧게 자릅니다.
 */

/** 같은 종류의 알림 사이 간격 */
export const ALERT_WINDOW_MS = 60 * 60 * 1000;
const MAX_DETAIL = 150;

export interface AlertState {
	sentAt: number; // 마지막으로 보낸 시각(ms)
	missed: number; // 그 뒤로 보내지 않은 횟수
}

export interface AlertStore {
	get(kind: string): Promise<AlertState | null>;
	/** 보냈음: 시각을 남기고 못 보낸 횟수를 0으로 */
	sent(kind: string, at: number): Promise<void>;
	/** 1시간 안이라 보내지 않음: 횟수만 1 늘림 */
	skipped(kind: string): Promise<void>;
}

export class MemoryAlertStore implements AlertStore {
	states = new Map<string, AlertState>();
	async get(kind: string) {
		const state = this.states.get(kind);
		return state ? { ...state } : null;
	}
	async sent(kind: string, at: number) {
		this.states.set(kind, { sentAt: at, missed: 0 });
	}
	async skipped(kind: string) {
		const state = this.states.get(kind);
		if (state) state.missed++;
	}
}

/** 자세한 내용: 숫자는 0으로(금액·카드번호가 섞여 있어도 남지 않게), 줄바꿈은 빼고 짧게 */
export function alertDetail(detail: string): string {
	return detail.replace(/\d/g, "0").replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL);
}

export function alertText(kind: string, detail: string, missed: number): string {
	const lines = [`🚨 공동가계부 오류: ${kind}`];
	if (detail) lines.push(detail);
	if (missed) lines.push(`(지난 알림 뒤 같은 오류가 ${missed}번 더 있었어요)`);
	lines.push(
		"같은 오류는 1시간 동안 다시 알리지 않아요. 자세한 건 Cloudflare 실행 기록에서 보세요.",
	);
	return lines.join("\n");
}

export interface AlertsDeps {
	store: AlertStore;
	/** 운영자 1:1 알림 (창구가 정함). 없으면 실행 기록에만 남김 */
	notify?: (userKey: string, text: string) => Promise<void>;
	admins: string[];
	now?: () => number;
	log?: (message: string) => void;
}

export class Alerts {
	constructor(private readonly deps: AlertsDeps) {}

	/** 오류 알림. 알림이 실패해도 던지지 않음 (알림 때문에 사용자 처리가 멈추지 않게) */
	async raise(kind: string, detail = ""): Promise<void> {
		this.deps.log?.(`오류 알림: ${kind}${detail ? ` - ${alertDetail(detail)}` : ""}`);
		const { notify, admins, store } = this.deps;
		if (!notify || !admins.length) return;
		try {
			const now = this.deps.now?.() ?? Date.now();
			const state = await store.get(kind);
			if (state && now - state.sentAt < ALERT_WINDOW_MS) {
				await store.skipped(kind);
				return;
			}
			await store.sent(kind, now);
			const text = alertText(kind, alertDetail(detail), state?.missed ?? 0);
			for (const admin of admins) await notify(admin, text).catch(() => undefined);
		} catch (error) {
			this.deps.log?.(`오류 알림 실패: ${(error as Error).name}`);
		}
	}
}
