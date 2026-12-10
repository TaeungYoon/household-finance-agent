/**
 * 사용자의 짧은 답(금액·날짜)을 코드로 읽습니다 (EX-02). LLM을 부르지 않아 바로 답합니다.
 * 읽을 수 없으면 null을 돌려주고, 그때는 다시 묻습니다. 추측하지 않습니다.
 */
import { addDays, makeDate, parts } from "./dates.ts";

/** '12,000', '12000원', '1만2천원', '₩3,500' → 정수. 0이나 읽을 수 없는 값은 null. */
export function parseAmountAnswer(text: string): number | null {
	let cleaned = (text ?? "").replace(/\s/g, "").replace(/₩/g, "");
	cleaned = cleaned.replace(/원+$/, "");
	if (/^(\d{1,3}(,\d{3})+|\d+)$/.test(cleaned)) {
		const value = Number(cleaned.replace(/,/g, ""));
		return value || null;
	}
	const m = /^(?:(\d+)만)?(?:(\d+)천)?(\d+)?$/.exec(cleaned);
	if (m && (m[1] || m[2] || m[3])) {
		const [man, cheon, rest] = [m[1], m[2], m[3]].map((g) => (g ? Number(g) : 0));
		const value = man * 10_000 + cheon * 1_000 + rest;
		return value || null;
	}
	return null;
}

/** 글 속의 만 단위 금액: '380만원', '1,200만 원', '1만2천원' → [{ value, phrase }] (E2, "월급 380만원 들어왔어") */
export function koreanAmounts(text: string): { value: number; phrase: string }[] {
	const found: { value: number; phrase: string }[] = [];
	for (const m of (text ?? "").matchAll(
		/(?<![\d,])\d[\d,]*\s*만(?:\s*\d+\s*천)?(?:\s*\d+)?\s*원?/g,
	)) {
		const value = parseAmountAnswer(m[0].replace(/,/g, ""));
		if (value != null) found.push({ value, phrase: m[0].trim() });
	}
	return found;
}

/** '29일'처럼 일만 말하면 이번 달, 이번 달에 없거나 미래면 지난달. */
function thisOrLastMonth(day: number, today: string): string | null {
	const t = parts(today);
	const candidate = makeDate(t.year, t.month, day);
	if (candidate && candidate <= today) return candidate;
	const last = parts(addDays(`${today.slice(0, 8)}01`, -1));
	return makeDate(last.year, last.month, day);
}

/** '오늘', '어제', '그제', '11/29', '11월 29일', '29일', '2025-11-29' → 날짜. 미래 날짜는 null. */
export function parseDateAnswer(text: string, today: string): string | null {
	const t = (text ?? "").trim();
	const relative: Record<string, number> = { 오늘: 0, 어제: 1, 그제: 2, 그저께: 2 };
	if (t in relative) return addDays(today, -relative[t]);

	let candidate: string | null = null;
	const year = Number(today.slice(0, 4));
	let m: RegExpExecArray | null;
	if ((m = /^(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})\.?$/.exec(t))) {
		candidate = makeDate(Number(m[1]), Number(m[2]), Number(m[3]));
	} else if ((m = /^(\d{1,2})\s*(?:\/|월)\s*(\d{1,2})\s*일?$/.exec(t))) {
		candidate = makeDate(year, Number(m[1]), Number(m[2]));
		if (candidate && candidate > today) candidate = makeDate(year - 1, Number(m[1]), Number(m[2]));
	} else if ((m = /^(\d{1,2})\s*일$/.exec(t))) {
		candidate = thisOrLastMonth(Number(m[1]), today);
	}
	if (candidate == null || candidate > today) return null;
	return candidate;
}

/** 근거 문구에 금액과 같은 숫자가 있으면 true (EX-11). 근거에 금액 숫자가 없으면 판단하지 않고 true. */
export function amountMatchesEvidence(
	amount: number | null,
	evidence: string | null | undefined,
): boolean {
	if (amount == null || !evidence) return true;
	const numbers = [...evidence.matchAll(/\d{1,3}(?:,\d{3})+|\d+/g)]
		.filter((m) => !/^\s*[만천]/.test(evidence.slice(m.index! + m[0].length))) // '380만원'의 380은 금액이 아님
		.map((m) => Number(m[0].replace(/,/g, "")))
		.filter((n) => n >= 100); // '1팩', '11/30' 같은 작은 숫자는 금액 후보에서 뺌
	numbers.push(...koreanAmounts(evidence).map((k) => k.value)); // '380만원' → 3,800,000
	return numbers.length === 0 || numbers.includes(amount);
}
