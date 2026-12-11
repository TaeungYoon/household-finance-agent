/**
 * 비용 보호 (G3): AI를 부르기 전에 하루 한도를 셉니다.
 *
 * - 가구별 하루 한도: 사진(영수증) 30건, 글(결제 문자·수정 요청 등) 100건.
 *   보통 가구는 하루 몇 건이라 닿지 않고, 실수나 장난으로 많이 보낼 때만 막습니다.
 * - 전체 하루 한도(선택): 모든 가구를 합친 AI 호출 수. Workers AI 무료 사용량(하루 10,000 neurons)을
 *   넘기 전에 "오늘은 바빠요"로 안내합니다.
 * - 비상 스위치(`SERVICE_PAUSED`)는 Agent가 따로 확인합니다.
 *
 * 숫자만 셉니다 (결제 내용 없음). 저장은 `QuotaStore` 뒤에: 배포본은 D1(`src/chat/quota.ts`), 테스트는 메모리.
 */

export type AiKind = "photo" | "text";

export interface Limits {
	photo: number;
	text: number;
	/** 모든 가구 합계. 0이면 없음 */
	total: number;
}

export const DEFAULT_LIMITS: Limits = { photo: 30, text: 100, total: 0 };

/** 전체 합계를 세는 칸 이름 */
export const ALL = "*";

export interface QuotaStore {
	/** 오늘(day) 이 칸(scope·kind)의 수를 1 늘리고, 늘린 뒤의 수를 돌려줌 */
	add(scope: string, day: string, kind: string): Promise<number>;
}

export type QuotaResult = { ok: true } | { ok: false; reason: "household" | "total" };

/** 한 번 더 써도 되는지 세어 봄 (가구 한도를 넘으면 전체 수는 늘리지 않음) */
export async function takeQuota(
	store: QuotaStore,
	limits: Limits,
	household: string,
	day: string,
	kind: AiKind,
): Promise<QuotaResult> {
	if ((await store.add(household, day, kind)) > limits[kind])
		return { ok: false, reason: "household" };
	if (limits.total > 0 && (await store.add(ALL, day, "all")) > limits.total)
		return { ok: false, reason: "total" };
	return { ok: true };
}

/** 메모리 안의 저장소 (테스트용) */
export class MemoryQuotaStore implements QuotaStore {
	counts = new Map<string, number>();
	async add(scope: string, day: string, kind: string): Promise<number> {
		const key = `${scope}|${day}|${kind}`;
		const n = (this.counts.get(key) ?? 0) + 1;
		this.counts.set(key, n);
		return n;
	}
}
