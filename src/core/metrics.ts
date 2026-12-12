/**
 * 공개 지표 (G6-2): 시작 → 시트 연결 → 첫 기록 → 7일 뒤에도 기록. 운영자 /report에 보입니다.
 *
 * - 대상(subject)마다 단계별로 처음 한 번만 날짜를 남깁니다. 사용자·채팅방 ID는 남기지 않습니다.
 *   - 시작: 채팅방마다 만든 무작위 ID (`ChatData.funnelId`)
 *   - 연결·기록: 가구 ID (무작위)
 * - "7일 뒤에도 기록": 첫 기록 날짜에서 7일 넘게 지난 뒤에 또 기록한 가구
 */
import { addDays } from "./dates.ts";

export type FunnelStep = "start" | "linked" | "recorded" | "retained";

export const RETAIN_DAYS = 7;

export interface FunnelSummary {
	/** 단계별 전체 수 */
	total: Record<FunnelStep, number>;
	/** 단계별 최근 7일 수 (그 단계에 처음 온 날 기준) */
	recent: Record<FunnelStep, number>;
	/** 첫 기록이 7일 넘게 지난 가구 (7일 뒤 기록 비율의 분모) */
	matured: number;
}

export interface FunnelStore {
	/** 시작·연결: 처음 한 번만 남김 */
	mark(subject: string, step: "start" | "linked", day: string): Promise<void>;
	/** 기록: 첫 기록 날짜를 남기고, 그날에서 7일 넘게 지났으면 "7일 뒤에도 기록"도 남김 */
	recorded(subject: string, day: string): Promise<void>;
	summary(today: string): Promise<FunnelSummary>;
}

const STEPS: FunnelStep[] = ["start", "linked", "recorded", "retained"];
const zero = () => ({ start: 0, linked: 0, recorded: 0, retained: 0 });

export class MemoryFunnelStore implements FunnelStore {
	/** "subject|step" → 날짜 */
	marks = new Map<string, string>();

	async mark(subject: string, step: "start" | "linked", day: string) {
		const key = `${subject}|${step}`;
		if (!this.marks.has(key)) this.marks.set(key, day);
	}

	async recorded(subject: string, day: string) {
		const first = this.marks.get(`${subject}|recorded`);
		if (!first) this.marks.set(`${subject}|recorded`, day);
		else if (first <= addDays(day, -RETAIN_DAYS) && !this.marks.has(`${subject}|retained`))
			this.marks.set(`${subject}|retained`, day);
	}

	async summary(today: string): Promise<FunnelSummary> {
		const since = addDays(today, -(RETAIN_DAYS - 1));
		const cutoff = addDays(today, -RETAIN_DAYS);
		const result: FunnelSummary = { total: zero(), recent: zero(), matured: 0 };
		for (const [key, day] of this.marks) {
			const step = key.slice(key.lastIndexOf("|") + 1) as FunnelStep;
			result.total[step]++;
			if (day >= since) result.recent[step]++;
			if (step === "recorded" && day <= cutoff) result.matured++;
		}
		return result;
	}
}

const percent = (part: number, whole: number) =>
	whole ? `${Math.round((part / whole) * 100)}%` : "-";

/** /report 지표 부분 */
export function funnelReport(s: FunnelSummary): string {
	const label: Record<FunnelStep, string> = {
		start: "시작(/start한 채팅방)",
		linked: "시트 연결한 가구",
		recorded: "첫 기록한 가구",
		retained: "7일 뒤에도 기록한 가구",
	};
	const lines = ["\n5. 공개 지표 (전체 · 최근 7일)"];
	for (const [i, step] of STEPS.entries()) {
		let rate = "";
		if (step === "linked" || step === "recorded")
			rate = ` (앞 단계의 ${percent(s.total[step], s.total[STEPS[i - 1]])})`;
		if (step === "retained")
			rate = ` (첫 기록 7일 지난 가구 ${s.matured}곳 중 ${percent(s.total.retained, s.matured)})`;
		lines.push(`• ${label[step]}: ${s.total[step]} · ${s.recent[step]}${rate}`);
	}
	return lines.join("\n");
}
