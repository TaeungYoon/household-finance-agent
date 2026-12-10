/**
 * 카드 결제 문자를 정해진 규칙으로 먼저 읽습니다 (2-1단계 결정 ①).
 * 금액·날짜·시각·카드·승인/취소·가맹점은 규칙(정규식)으로 읽고, LLM에는 분류만 맡깁니다.
 * 규칙에 맞지 않으면 null → 그때는 LLM이 전체를 추출합니다. 추측해서 채우지 않습니다.
 */
import { makeDate } from "./dates.ts";

/** 문자에 나오는 카드사 표기 → 시트에 쓸 이름 (앞쪽이 우선) */
export const ISSUERS: [string, string][] = [
	["KB국민", "국민"],
	["국민", "국민"],
	["NH농협", "농협"],
	["농협", "농협"],
	["삼성", "삼성"],
	["현대", "현대"],
	["신한", "신한"],
	["롯데", "롯데"],
	["하나", "하나"],
	["우리", "우리"],
	["BC", "BC"],
	["비씨", "BC"],
	["씨티", "씨티"],
	["카카오뱅크", "카카오뱅크"],
	["토스", "토스"],
];

const CANCEL = /승인\s*취소|취소|환불/;
const APPROVAL = /승인/;
const AMOUNT = /(?<![\d,])(\d{1,3}(?:,\d{3})+|\d+)\s*원/g;
const NOT_PAYMENT_AMOUNT = /(누적|잔액|한도|포인트|적립)\s*:?\s*$/;
const DATETIME = /(?<!\d)(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/;
const SKIP_LINE = /web발신|누적|잔액|한도|님|승인|취소|일시불|할부|^\[.*\]$/i;
const HAS_AMOUNT = /(?<![\d,])(\d{1,3}(?:,\d{3})+|\d+)\s*원/;

export interface ParsedCardMessage {
	transactionType: "approval" | "cancel";
	amount: number;
	date: string;
	time: string;
	merchant: string;
	cardIssuer: string | null;
	cardLast4: string | null;
	evidence: Record<string, string>;
}

/** 연도가 없는 날짜: 오늘이거나 가장 가까운 과거 날짜. */
export function inferYear(month: number, day: number, today: string): string | null {
	const year = Number(today.slice(0, 4));
	const candidate = makeDate(year, month, day);
	if (candidate == null) return null;
	return candidate > today ? makeDate(year - 1, month, day) : candidate;
}

function findAmount(text: string): [number, string] | null {
	for (const m of text.matchAll(AMOUNT)) {
		const before = text.slice(Math.max(0, m.index! - 6), m.index);
		if (NOT_PAYMENT_AMOUNT.test(before)) continue;
		return [Number(m[1].replace(/,/g, "")), m[0]];
	}
	return null;
}

/** 카드사와 끝 4자리. 끝 4자리는 '삼성1234', '신한(9012)' 형식만 인정하고, 가려져 있으면(1*2*) 비워 둡니다. */
function findCard(text: string): [string | null, string | null] {
	for (const [label, name] of ISSUERS) {
		let found = false;
		let from = 0;
		for (;;) {
			const index = text.indexOf(label, from);
			if (index < 0) break;
			found = true;
			const after = text.slice(index + label.length, index + label.length + 10);
			const digits = /^(?:카드)?\s*\(?(\d{4})(?![\d*])/.exec(after);
			if (digits) return [name, digits[1]];
			from = index + label.length;
		}
		if (found) return [name, null];
	}
	return [null, null];
}

function findMerchant(lines: string[], datetimeLine: number, datetimeEnd: number): string | null {
	const rest = lines[datetimeLine].slice(datetimeEnd).trim();
	if (rest && !SKIP_LINE.test(rest) && !HAS_AMOUNT.test(rest)) return rest; // '11/30 18:00 맥도날드'
	for (const raw of lines.slice(datetimeLine + 1)) {
		const line = raw.trim();
		if (line && !SKIP_LINE.test(line) && !HAS_AMOUNT.test(line)) return line; // 다음 줄에 따로 있는 경우
	}
	return null;
}

/** 카드 승인·취소 문자면 읽은 값을, 아니면 null. today는 "YYYY-MM-DD". */
export function parseCardMessage(text: string, today: string): ParsedCardMessage | null {
	if (!text || (!APPROVAL.test(text) && !CANCEL.test(text))) return null;
	const transactionType = CANCEL.test(text) ? "cancel" : "approval";

	const amount = findAmount(text);
	if (amount == null) return null;

	const lines = text.split(/\r?\n/);
	let index = -1;
	let dt: RegExpExecArray | null = null;
	for (let i = 0; i < lines.length; i++) {
		dt = DATETIME.exec(lines[i]);
		if (dt) {
			index = i;
			break;
		}
	}
	if (!dt) return null;
	const [month, day, hour, minute] = dt.slice(1, 5).map(Number);
	const date = inferYear(month, day, today);
	if (date == null || hour > 23) return null;

	const merchant = findMerchant(lines, index, dt.index + dt[0].length);
	if (!merchant) return null;

	// '하나로마트' 같은 가맹점 이름은 카드사로 보지 않음
	const [cardIssuer, cardLast4] = findCard(text.split(merchant).join(" "));
	return {
		transactionType,
		amount: amount[0],
		date,
		time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
		merchant,
		cardIssuer,
		cardLast4,
		evidence: { amount: amount[1], date: dt[0], merchant },
	};
}
