/**
 * 날짜·시각 도우미. 날짜는 "YYYY-MM-DD", 시각은 "HH:MM" 문자열로 다룹니다.
 * (Python의 date/time 객체 대신. 문자열 비교로 앞뒤를 판단할 수 있습니다)
 */

/** 실제로 있는 날짜면 "YYYY-MM-DD", 아니면 null (예: 2025-11-31 → null). */
export function makeDate(year: number, month: number, day: number): string | null {
	if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
	const d = new Date(Date.UTC(year, month - 1, day));
	if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day)
		return null;
	return d.toISOString().slice(0, 10);
}

export function isValidDate(text: string): boolean {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
	return m !== null && makeDate(Number(m[1]), Number(m[2]), Number(m[3])) === text;
}

export function parts(date: string): { year: number; month: number; day: number } {
	const [year, month, day] = date.split("-").map(Number);
	return { year, month, day };
}

export function addDays(date: string, days: number): string {
	const { year, month, day } = parts(date);
	return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** "HH:MM"으로 정리. 읽을 수 없으면 null ("8:05" → "08:05", "18:00:00+00:00" → "18:00"). */
export function normalizeTime(text: string): string | null {
	const m = /^\s*([01]?\d|2[0-3]):([0-5]\d)/.exec(text);
	return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

/** 지정한 시간대의 현재 날짜·시각 (예: Asia/Seoul). */
export function nowIn(
	timeZone: string,
	at: Date = new Date(),
): { date: string; time: string; stamp: string } {
	const fmt = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
	const date = `${p.year}-${p.month}-${p.day}`;
	const time = `${p.hour}:${p.minute}`;
	return { date, time, stamp: `${date} ${time}` };
}
