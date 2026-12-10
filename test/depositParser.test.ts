/** 입금 문자 규칙 읽기 (E2). 샘플은 모두 가상 데이터 */
import { describe, expect, it } from "vite-plus/test";
import kb from "../samples/deposit_kb_salary.txt?raw";
import shinhan from "../samples/deposit_shinhan_transfer.txt?raw";
import mcdonalds from "../samples/card_mcdonalds.txt?raw";
import { parseDepositMessage } from "../src/core/depositParser.ts";

const TODAY = "2025-11-30";

describe("입금 문자 (E2)", () => {
	it("국민: 금액이 다음 줄, '원' 없음, 잔액은 금액 아님", () => {
		expect(parseDepositMessage(kb, TODAY)).toEqual({
			amount: 3_800_000,
			date: "2025-11-25",
			time: "09:01",
			sender: "○○전자급여",
			bank: "국민",
			evidence: { amount: "3,800,000", date: "11/25 09:01", merchant: "○○전자급여" },
		});
	});
	it("신한: 금액이 같은 줄, 보낸 사람이 맨 아래", () => {
		const p = parseDepositMessage(shinhan, TODAY)!;
		expect([p.amount, p.date, p.sender, p.bank]).toEqual([500_000, "2025-11-30", "홍길동", "신한"]);
	});
	it("'입금 50,000원' 한 줄, 보낸 사람 없어도 읽음", () => {
		const p = parseDepositMessage(
			"우리 11/29 10:00\n1002-***-123456\n입금 50,000원\n잔액 1,050,000원",
			TODAY,
		)!;
		expect([p.amount, p.date, p.sender, p.bank]).toEqual([50_000, "2025-11-29", null, "우리"]);
	});
	it("연도 추정: 오늘보다 뒤 날짜면 작년", () => {
		expect(parseDepositMessage(kb.replace("11/25", "12/25"), TODAY)!.date).toBe("2024-12-25");
	});
	it.each([
		["출금 문자", "[KB]11/30 10:00\n801102**123\n관리비\n출금\n150,000\n잔액1,000,000"],
		["날짜·시각 없음", "입금 500,000원 홍길동 → 내 입출금통장"],
		["금액 없음", "신한 11/30 14:22\n입금 예정 안내"],
		["카드 결제 문자", mcdonalds],
	])("%s → null (LLM이 판단)", (_name, text) => {
		expect(parseDepositMessage(text, TODAY)).toBeNull();
	});
	it("'입출금통장'은 출금 문자로 보지 않음", () => {
		const p = parseDepositMessage(
			"신한 11/30 14:22\n입출금통장(1234)\n입금 500,000\n홍길동",
			TODAY,
		)!;
		expect([p.amount, p.sender]).toEqual([500_000, "홍길동"]);
	});
});
