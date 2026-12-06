/**
 * Worker 설정 읽기 (Python config.py를 대신함). 값은 cloudflare.config.ts의 변수·비밀값에서 옵니다.
 * 비밀 값(토큰, 키)은 오류 메시지에 넣지 않습니다 (NFR-04).
 */

export class ConfigError extends Error {}

/** `telegram:111=웅이,telegram:222=별이` → { "telegram:111": "웅이", ... } */
export function parseAllowedUsers(raw: string | undefined): Record<string, string> {
	const users: Record<string, string> = {};
	const problems: string[] = [];
	for (const chunk of (raw ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)) {
		const m = /^([a-z]+):([^\s=:]+)=(.+)$/.exec(chunk);
		if (!m) {
			problems.push(`'${chunk}'의 형식이 달라요. '채널:ID=이름' 형식이어야 해요`);
			continue;
		}
		const key = `${m[1]}:${m[2]}`;
		const name = m[3].trim();
		if (key in users) problems.push(`같은 사용자(${key})가 두 번 있어요`);
		if (Object.values(users).includes(name))
			problems.push(`같은 이름('${name}')이 두 번 있어요. 결제자별 합계가 섞여요`);
		users[key] = name;
	}
	if (!Object.keys(users).length)
		problems.push("ALLOWED_USERS가 비어 있어요. 예: telegram:111=웅이,telegram:222=별이");
	if (problems.length)
		throw new ConfigError(`ALLOWED_USERS 설정에 문제가 있어요: ${problems.join(" / ")}`);
	return users;
}
