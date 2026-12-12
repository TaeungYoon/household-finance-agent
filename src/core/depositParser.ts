/**
 * 은행 입금 알림 문자를 정해진 규칙으로 먼저 읽습니다 (E2, 수입 기록).
 * 카드 문자(cardParser.ts)와 같은 원칙: 금액·날짜·시각·은행·보낸 사람은 규칙으로 읽고, LLM에는 분류만 맡깁니다.
 * 규칙에 맞지 않으면 null → 그때는 LLM이 전체를 읽습니다. 잔액은 금액으로 보지 않습니다.
 *
 * 읽을 수 있는 모양 (예시는 가상 데이터)
 *   [KB]12/10 09:01        신한 12/10 09:01
 *   801102**123            110-***-123456
 *   ○○전자급여             입금 3,800,000
 *   입금                   잔액 4,123,456
 *   3,800,000              홍길동
 *   잔액4,123,456
 */
import { inferYear, ISSUERS } from "./cardParser.ts";

/** 문자 머리의 은행 표기 → 시트에 쓸 이름. 카드사 목록(ISSUERS)보다 먼저 봅니다 */
export const BANKS: [string, string][] = [
	["[KB]", "국민"],
	["[NH]", "농협"],
	["IBK", "기업"],
	["기업", "기업"],
	["SC제일", "SC제일"],
	["새마을", "새마을금고"],
	["우체국", "우체국"],
	["수협", "수협"],
	["케이뱅크", "케이뱅크"],
	["부산", "부산"],
	["대구", "대구"],
	["iM", "대구"],
	["경남", "경남"],
	["광주", "광주"],
	["전북", "전북"],
	["제주", "제주"],
	...ISSUERS,
];

const DEPOSIT = /입금/;
const WITHDRAW = /(?<!입)출금/; // "입출금통장"은 출금 문자가 아님
const DATETIME = /(?<!\d)(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/;
const AMOUNT_ON_LINE = /입금\s*:?\s*((?:\d{1,3}(?:,\d{3})+|\d+))\s*원?/;
const AMOUNT_ONLY = /^((?:\d{1,3}(?:,\d{3})+|\d+))\s*원?$/;
/** 보낸 사람이 아닌 줄: 계좌번호(가림표 * 또는 숫자·-만), 통장·계좌 이름, 잔액, 입금 줄, 머리 */
const NOT_SENDER = /\*|^[\d-]+$|통장|계좌|잔액|입금|web발신|^\[.*\]$/i;

export interface ParsedDeposit {
	amount: number;
	date: string;
	time: string;
	sender: string | null;
	bank: string | null;
	evidence: Record<string, string>;
}

function findBank(line: string): string | null {
	for (const [label, name] of BANKS) if (line.includes(label)) return name;
	return null;
}

/** 은행 입금 알림이면 읽은 값을, 아니면 null. today는 "YYYY-MM-DD". */
export function parseDepositMessage(text: string, today: string): ParsedDeposit | null {
	if (!text || !DEPOSIT.test(text) || WITHDRAW.test(text)) return null;
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);

	const dtIndex = lines.findIndex((l) => DATETIME.test(l));
	if (dtIndex < 0) return null;
	const dt = DATETIME.exec(lines[dtIndex])!;
	const [month, day, hour, minute] = dt.slice(1, 5).map(Number);
	const date = inferYear(month, day, today);
	if (date == null || hour > 23) return null;

	// 금액: '입금 3,800,000'처럼 같은 줄, 아니면 '입금' 다음 줄의 숫자만 있는 줄
	let amount: [number, string] | null = null;
	let amountLine = -1;
	for (let i = 0; i < lines.length && !amount; i++) {
		if (!DEPOSIT.test(lines[i])) continue;
		const same = AMOUNT_ON_LINE.exec(lines[i]);
		if (same) {
			amount = [Number(same[1].replace(/,/g, "")), same[0]];
			amountLine = i;
			break;
		}
		const next = lines[i + 1] ?? "";
		const only = AMOUNT_ONLY.exec(next);
		if (only) {
			amount = [Number(only[1].replace(/,/g, "")), next];
			amountLine = i + 1;
		}
	}
	if (!amount || amount[0] <= 0) return null;

	// 보낸 사람: 날짜 줄·금액 줄·계좌번호·잔액이 아닌 첫 줄
	const sender =
		lines.find(
			(l, i) => i !== dtIndex && i !== amountLine && !NOT_SENDER.test(l) && !AMOUNT_ONLY.test(l),
		) ?? null;

	const evidence: Record<string, string> = { amount: amount[1], date: dt[0] };
	if (sender) evidence.merchant = sender;
	return {
		amount: amount[0],
		date,
		time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
		sender,
		bank: findBank(lines[dtIndex]) ?? findBank(lines[0]),
		evidence,
	};
}
