import { describe, expect, it } from "vite-plus/test";
import * as fmt from "../src/core/formatter.ts";
import { parseDraft } from "../src/core/models.ts";

const TODAY = "2025-11-30";
const draft = (o: Record<string, unknown> = {}) =>
	parseDraft({
		is_expense: true,
		date: TODAY,
		time: "18:00",
		merchant: "맥도날드",
		amount: 10000,
		payment_method: "card",
		card_issuer: "삼성",
		card_last4: "1234",
		category: "외식",
		evidence: { amount: "10,000원", date: "11/30 18:00", merchant: "맥도날드" },
		...o,
	});

describe("확인 카드", () => {
	it("기본", () => {
		expect(fmt.confirmCard(draft(), "철수", TODAY)).toBe(
			'이렇게 기록할까요?\n📅 11/30 18:00  👤 철수  💳 카드(삼성1234)\n🏪 맥도날드  🏷 외식  💰 10,000원\n근거: "10,000원" · "11/30 18:00" · "맥도날드"',
		);
	});
	it("모르는 값은 ❓, 취소는 마이너스", () => {
		const text = fmt.summary(
			draft({ amount: null, category: "모름", merchant: null }),
			"철수",
			TODAY,
		);
		expect(text).toContain("🏪 ❓  🏷 ❓  💰 ❓");
		expect(fmt.summary(draft({ transaction_type: "cancel" }), "철수", TODAY)).toContain(
			"-10,000원 (결제 취소)",
		);
	});
	it("지난 날짜와 금액 불일치 안내 (EX-04, EX-11)", () => {
		const text = fmt.confirmCard(
			draft({ date: "2025-11-29", amount: 6000, evidence: { amount: "합계 8,500" } }),
			"철수",
			TODAY,
		);
		expect(text).toContain("📌 오늘이 아닌 11/29 지출이에요.");
		expect(text).toContain("⚠️ 금액이 근거 문구의 숫자와 달라요");
	});
	it("다른 해 날짜는 연도까지", () => {
		expect(fmt.shortDay("2024-12-25", TODAY)).toBe("2024-12-25");
		expect(fmt.shortDay(null, TODAY)).toBe("❓");
	});
});

describe("그 밖의 문구", () => {
	it("오늘 총지출: 0원인 결제자도 표시", () => {
		expect(
			fmt.dailyTotalText({ day: TODAY, total: 10000, byPayer: { 철수: 10000 }, count: 1 }, [
				"철수",
				"영희",
			]),
		).toBe("오늘 총지출: 10,000원 (철수 10,000 / 영희 0)");
	});
	it("중복 질문", () => {
		const record = {
			rowNumber: 2,
			date: TODAY,
			payer: "철수",
			paymentMethod: "카드",
			merchantItems: "맥도날드",
			category: "외식",
			amount: 10000,
			evidence: "",
			enteredAt: "2025-11-30 18:05",
			enteredBy: "철수",
		};
		expect(fmt.duplicateQuestion([record], TODAY)).toBe(
			"⚠️ 이미 기록된 이 내역과 같은 결제인가요?\n• 11/30 맥도날드 10,000원 · 철수 기록(18:05)",
		);
		expect(
			fmt.cancelQuestion(draft({ transaction_type: "cancel" }), "철수", TODAY, record),
		).toContain("원래 결제 기록: 11/30 맥도날드 10,000원 (2번째 줄)");
		expect(
			fmt.cancelQuestion(draft({ transaction_type: "cancel" }), "철수", TODAY, null),
		).toContain("원래 결제 기록은 찾지 못했어요");
	});
	it("빠진 값 질문과 온보딩", () => {
		expect(fmt.askField("amount", draft({ amount: null }), "철수", TODAY)).toContain(
			"금액을 못 읽었어요",
		);
		expect(fmt.retryField("date")).toContain("미래 날짜는 안 돼요");
		expect(fmt.templatePreview()).toContain(
			"지출내역 탭: 날짜 | 결제자 | 결제수단 | 가맹점/품목 | 분류 | 금액 | 원문",
		);
		expect(fmt.shareSteps("bot@x", "blank")).toContain("sheets.new");
		expect(fmt.shareSteps("bot@x", "template")).toContain("[📄 가계부 사본 만들기]");
		expect(fmt.shareSteps("bot@x", "existing")).toContain("bot@x");
		expect(fmt.linkedText("같이장부")).toContain("'같이장부' 탭에 기록할게요");
	});
});
