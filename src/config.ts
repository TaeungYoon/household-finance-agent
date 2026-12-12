/**
 * Worker 설정 읽기. 값은 cloudflare.config.ts의 변수·비밀값에서 옵니다.
 * 비밀 값(토큰, 키)은 오류 메시지에 넣지 않습니다 (NFR-04).
 */

export class ConfigError extends Error {}

/**
 * 사용자 명단: `telegram:111=철수,telegram:222` → { "telegram:111": "철수", "telegram:222": "" }
 * - `ALLOWED_USERS`(G2-2): 새 가계부를 만들 수 있는 사람(베타 명단). 비어 있으면 누구나.
 *   이름이 있으면 그 사람이 새 가계부를 만들 때 결제자 이름으로 씀 (없으면 텔레그램 이름)
 * - `ADMIN_USERS`: 운영자(/report·/inbox·/announce, 오류 알림). 이름은 쓰지 않음
 * - 숫자만 쓰면 텔레그램 ID로 봄: `111=철수` → `telegram:111` (12/13 운영에서 숫자만 넣어 봇이 멈춘 일 뒤)
 * - 잘못된 항목은 **빼고** 나머지로 계속 씀. 문제는 warn으로 알림 (예전에는 던져서 모든 메시지를 버렸음)
 */
export function parseUserList(
	raw: string | undefined,
	label: string,
	warn?: (message: string) => void,
): Record<string, string> {
	const users: Record<string, string> = {};
	const problems: string[] = [];
	for (const chunk of (raw ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)) {
		const m = /^(?:([a-z]+):)?([^\s=:]+)(?:=(.+))?$/.exec(chunk);
		if (!m || (!m[1] && !/^\d+$/.test(m[2]))) {
			problems.push(
				`'${chunk}'의 형식이 달라요('telegram:숫자' 또는 'telegram:숫자=이름'). 이 항목은 빼고 써요`,
			);
			continue;
		}
		const key = `${m[1] ?? "telegram"}:${m[2]}`;
		let name = (m[3] ?? "").trim();
		if (key in users) {
			problems.push(`같은 사용자(${key})가 두 번 있어요. 앞의 것만 써요`);
			continue;
		}
		if (name && Object.values(users).includes(name)) {
			problems.push(`같은 이름('${name}')이 두 번 있어요. 뒤의 이름은 빼고 텔레그램 이름을 써요`);
			name = "";
		}
		users[key] = name;
	}
	if (problems.length) warn?.(`${label} 설정에 문제가 있어요: ${problems.join(" / ")}`);
	return users;
}

/** 베타 명단 (ALLOWED_USERS). 비어 있으면 누구나 새 가계부를 만들 수 있음 */
export const parseAllowedUsers = (raw: string | undefined, warn?: (message: string) => void) =>
	parseUserList(raw, "ALLOWED_USERS", warn);

/**
 * 운영자 (ADMIN_USERS): /report·/inbox·/announce, 오류 알림 받기.
 * G6-3부터 베타 명단으로 대신하지 않음 (지인을 베타에 넣어도 운영자가 되지 않게). 비면 운영자 없음
 */
export function parseAdmins(raw: string | undefined, warn?: (message: string) => void): string[] {
	return Object.keys(parseUserList(raw, "ADMIN_USERS", warn));
}

/** 하루 한도 숫자 (G3). 비우면 0(없음) */
export function parseLimit(raw: string | undefined, label: string): number {
	const text = (raw ?? "").trim();
	if (!text) return 0;
	if (!/^\d+$/.test(text)) throw new ConfigError(`${label}는 0 이상의 숫자여야 해요: ${text}`);
	return Number(text);
}

/** 공개 주소 → 사용 안내 주소. https:// 주소가 아니면(비었거나 공백) 버튼을 붙이지 않음 */
export function guideUrlOf(raw: string | undefined): string | undefined {
	const base = (raw ?? "").trim().replace(/\/+$/, "");
	return /^https:\/\/[^\s/]+$/.test(base) ? `${base}/guide` : undefined;
}

/** 비상 스위치 (G3) */
export const isPaused = (raw: string | undefined) => (raw ?? "").trim().toLowerCase() === "on";
