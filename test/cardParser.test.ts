import { describe, expect, it } from "vite-plus/test";
import coupang from "../samples/card_coupang.txt?raw";
import coupangCancel from "../samples/card_coupang_cancel.txt?raw";
import mcdonalds from "../samples/card_mcdonalds.txt?raw";
import kidsmall from "../samples/kakao_shinhan_kidsmall.txt?raw";
import notExpense from "../samples/not_expense.txt?raw";
import { parseCardMessage } from "../src/core/cardParser.ts";

const TODAY = "2025-11-30";
const parse = (text: string, today = TODAY) => parseCardMessage(text, today);

describe("카드 문자 규칙 해석", () => {
	it("삼성 Web발신", () => {
		const p = parse(
			"[Web발신]\n삼성1234승인 홍길동\n10,000원 일시불\n11/30 18:00 맥도날드\n누적523,000원\n",
		)!;
		expect([p.transactionType, p.amount, p.date, p.time]).toEqual([
			"approval",
			10000,
			TODAY,
			"18:00",
		]);
		expect([p.merchant, p.cardIssuer, p.cardLast4]).toEqual(["맥도날드", "삼성", "1234"]);
	});
	it("누적 금액은 결제 금액이 아님", () => {
		expect(
			parse("[Web발신]\n삼성1234승인 홍길동\n누적523,000원\n10,000원 일시불\n11/30 18:00 맥도날드")!
				.amount,
		).toBe(10000);
	});
	it("승인취소", () => {
		const p = parse("[Web발신]\n현대5678 승인취소 홍길동\n32,000원\n11/30 21:30 쿠팡\n")!;
		expect([p.transactionType, p.amount, p.merchant, p.cardLast4]).toEqual([
			"cancel",
			32000,
			"쿠팡",
			"5678",
		]);
	});
	it("카톡: 가맹점이 다음 줄, 카드번호가 괄호 안", () => {
		const p = parse(
			"[신한카드] 승인\n홍*동님 신한(9012)\n35,000원 일시불\n11/30 12:15\n아이옷몰\n",
		)!;
		expect([p.merchant, p.cardIssuer, p.cardLast4, p.time]).toEqual([
			"아이옷몰",
			"신한",
			"9012",
			"12:15",
		]);
	});
	it("가려진 카드번호는 끝자리를 비움", () => {
		const p = parse(
			"KB국민카드1*2*승인\n홍*동님\n12,500원 일시불\n11/30 13:20 스타벅스\n누적1,234,000원",
		)!;
		expect([p.cardIssuer, p.cardLast4, p.amount, p.merchant]).toEqual([
			"국민",
			null,
			12500,
			"스타벅스",
		]);
	});
	it("가맹점 이름에 든 카드사는 카드사가 아님", () => {
		const p = parse("현대5678승인 홍길동\n45,000원 일시불\n11/30 10:00 하나로마트")!;
		expect([p.cardIssuer, p.merchant]).toEqual(["현대", "하나로마트"]);
	});
	it("연도 없는 날짜는 오늘이거나 과거", () => {
		expect(parse("삼성1234승인\n5,000원\n12/31 09:00 카페", "2026-01-02")!.date).toBe("2025-12-31");
	});
	it.each([
		"오늘 저녁 뭐 먹지?",
		"삼성1234승인 홍길동 11/30 18:00 맥도날드",
		"삼성1234승인 홍길동\n10,000원 일시불",
		"삼성1234승인\n10,000원\n11/30 18:00\n누적20,000원",
		"결제 금액 10,000원 11/30 18:00 맥도날드",
		"삼성1234승인\n10,000원\n13/45 18:00 맥도날드",
	])("규칙에 맞지 않으면 null: %j", (text) => {
		expect(parse(text)).toBeNull();
	});
	it("샘플 파일 4개를 모두 읽고, 지출 아닌 글은 null", () => {
		expect([mcdonalds, coupang, coupangCancel, kidsmall].map((t) => parse(t)?.merchant)).toEqual([
			"맥도날드",
			"쿠팡",
			"쿠팡",
			"아이옷몰",
		]);
		expect(parse(notExpense)).toBeNull();
	});
});
