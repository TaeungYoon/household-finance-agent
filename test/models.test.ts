import { describe, expect, it } from "vite-plus/test";
import {
	DEFAULT_CATEGORIES,
	DEFAULT_INCOME_CATEGORIES,
	resolveCategories,
	UNKNOWN_CATEGORY,
} from "../src/core/categories.ts";
import {
	DraftNotReady,
	evidenceText,
	type ExpenseDraft,
	isCategoryUnknown,
	LEDGER_COLUMNS,
	ledgerRowFromDraft,
	ledgerRowValues,
	merchantItemsLabel,
	parseDraft,
	paymentLabel,
} from "../src/core/models.ts";

const ENTERED_AT = "2025-11-30 18:05";

function cardDraft(overrides: Record<string, unknown> = {}): ExpenseDraft {
	return parseDraft({
		is_expense: true,
		date: "2025-11-30",
		time: "18:00",
		merchant: "맥도날드",
		amount: 10000,
		payment_method: "card",
		card_issuer: "삼성",
		card_last4: "1234",
		category: "외식",
		evidence: { amount: "10,000원 일시불", merchant: "11/30 18:00 맥도날드" },
		...overrides,
	});
}

describe("분류표", () => {
	it("비어 있으면 기본 분류표", () => {
		expect(resolveCategories([])).toEqual([...DEFAULT_CATEGORIES]);
		expect(resolveCategories(null)).toEqual([...DEFAULT_CATEGORIES]);
		expect(resolveCategories(["", "  ", null])).toEqual([...DEFAULT_CATEGORIES]);
	});
	it("공백 제거·중복 제거·순서 유지", () => {
		expect(resolveCategories([" 외식 ", "장보기", "외식", "반려동물"])).toEqual([
			"외식",
			"장보기",
			"반려동물",
		]);
	});
	it("모름은 분류 항목이 아님", () => {
		expect(resolveCategories([UNKNOWN_CATEGORY, "외식"])).toEqual(["외식"]);
		expect(resolveCategories([UNKNOWN_CATEGORY])).toEqual([...DEFAULT_CATEGORIES]);
	});
	it("수입 분류는 비면 기본 수입 분류 (E1)", () => {
		expect(resolveCategories([], DEFAULT_INCOME_CATEGORIES)).toEqual([
			...DEFAULT_INCOME_CATEGORIES,
		]);
		expect(resolveCategories(["부업"], DEFAULT_INCOME_CATEGORIES)).toEqual(["부업"]);
	});
});

describe("ExpenseDraft: 작은 모델 출력 정리", () => {
	it("날짜·시각", () => {
		const d = cardDraft();
		expect([d.date, d.time]).toEqual(["2025-11-30", "18:00"]);
		expect(cardDraft({ time: "8:05" }).time).toBe("08:05");
	});
	it("금액 문자열에 쉼표·원", () => {
		expect(cardDraft({ amount: "10,000원" }).amount).toBe(10000);
	});
	it.each(["", "  ", "null", "None", "모름"])("빈 값 %j → null", (blank) => {
		const d = cardDraft({ date: blank, merchant: blank, amount: blank, card_last4: blank });
		expect([d.date, d.merchant, d.amount, d.card_last4]).toEqual([null, null, null, null]);
	});
	it("분류가 비면 모름", () => {
		expect(cardDraft({ category: "" }).category).toBe(UNKNOWN_CATEGORY);
		expect(isCategoryUnknown(cardDraft({ category: null }))).toBe(true);
	});
	it("음수 금액, 카드 끝자리 형식, 모르는 필드는 오류", () => {
		expect(() => cardDraft({ amount: -1000 })).toThrow();
		expect(() => cardDraft({ card_last4: "12" })).toThrow();
		expect(() => cardDraft({ surprise: "x" })).toThrow();
		expect(() => cardDraft({ date: "2025-11-31" })).toThrow();
	});
	it("missing_fields는 아는 이름만, 중복 없이", () => {
		expect(
			cardDraft({ missing_fields: ["amount", "amount", "weather", "category"] }).missing_fields,
		).toEqual(["amount", "category"]);
	});
	it("items: 문자열 하나도 받고 빈 값은 버림", () => {
		expect(cardDraft({ items: "딸기" }).items).toEqual(["딸기"]);
		expect(cardDraft({ items: ["딸기", " ", "우유"] }).items).toEqual(["딸기", "우유"]);
	});
});

describe("표시용 문구", () => {
	it("결제수단", () => {
		expect(paymentLabel(cardDraft())).toBe("카드(삼성1234)");
		expect(paymentLabel(cardDraft({ card_issuer: null }))).toBe("카드(1234)");
		expect(paymentLabel(cardDraft({ card_issuer: null, card_last4: null }))).toBe("카드");
		expect(paymentLabel(cardDraft({ payment_method: "cash" }))).toBe("현금");
		expect(paymentLabel(cardDraft({ payment_method: "unknown" }))).toBe("모름");
	});
	it("수입은 입금 계좌 (E1)", () => {
		expect(cardDraft().kind).toBe("expense"); // kind가 없으면 지출 (예전 LLM 답·저장된 초안)
		expect(paymentLabel(cardDraft({ kind: "income", card_issuer: "국민" }))).toBe("입금(국민)");
		expect(paymentLabel(cardDraft({ kind: "income", card_issuer: null }))).toBe("입금");
	});
	it("가맹점/품목", () => {
		expect(merchantItemsLabel(cardDraft({ merchant: "행복마트", items: ["딸기", "우유"] }))).toBe(
			"행복마트 (딸기, 우유)",
		);
		expect(merchantItemsLabel(cardDraft())).toBe("맥도날드");
		expect(merchantItemsLabel(cardDraft({ merchant: null, items: ["딸기"] }))).toBe("딸기");
	});
	it("원문은 근거 문구만, 중복 없이", () => {
		expect(
			evidenceText(
				cardDraft({ evidence: { amount: "합계 7,800", date: "2025-11-30", x: "합계 7,800" } }),
			),
		).toBe("합계 7,800 / 2025-11-30");
	});
});

describe("LedgerRow", () => {
	it("시트 컬럼 순서", () => {
		const values = ledgerRowValues(
			ledgerRowFromDraft(cardDraft(), { payer: "철수", enteredBy: "철수", enteredAt: ENTERED_AT }),
		);
		expect(values).toHaveLength(LEDGER_COLUMNS.length);
		expect(values).toEqual([
			"2025-11-30",
			"철수",
			"카드(삼성1234)",
			"맥도날드",
			"외식",
			10000,
			"10,000원 일시불 / 11/30 18:00 맥도날드",
			ENTERED_AT,
			"철수",
		]);
	});
	it("취소는 음수", () => {
		const row = ledgerRowFromDraft(cardDraft({ transaction_type: "cancel" }), {
			payer: "철수",
			enteredBy: "영희",
			enteredAt: ENTERED_AT,
			asNegative: true,
		});
		expect([row.amount, row.enteredBy]).toEqual([-10000, "영희"]);
	});
	it("수입은 asNegative여도 양수 (E1)", () => {
		const row = ledgerRowFromDraft(cardDraft({ kind: "income" }), {
			payer: "철수",
			enteredBy: "철수",
			enteredAt: ENTERED_AT,
			asNegative: true,
		});
		expect(row.amount).toBe(10000);
	});
	it.each([
		[{ date: null }, "date"],
		[{ amount: null }, "amount"],
		[{ category: UNKNOWN_CATEGORY }, "category"],
		[{ is_expense: false }, "지출 내역이 아님"],
	])("확정되지 않은 값은 기록하지 않음 %j", (overrides, problem) => {
		expect(() =>
			ledgerRowFromDraft(cardDraft(overrides), {
				payer: "철수",
				enteredBy: "철수",
				enteredAt: ENTERED_AT,
			}),
		).toThrow(DraftNotReady);
		expect(() =>
			ledgerRowFromDraft(cardDraft(overrides), {
				payer: "철수",
				enteredBy: "철수",
				enteredAt: ENTERED_AT,
			}),
		).toThrow(problem);
	});
});
