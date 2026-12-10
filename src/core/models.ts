/**
 * 데이터 모델: 추출 결과(ExpenseDraft)와 시트 한 줄(LedgerRow). 요구사항 §5.1, §5.3.
 * ExpenseDraft는 LLM 답을 검증하는 형식이기도 해서, 작은 모델이 흔히 내는
 * 형식 차이(빈 문자열, "10,000원" 같은 금액 문자열)는 여기서 너그럽게 정리합니다.
 */
import { z } from "zod";
import { UNKNOWN_CATEGORY } from "./categories.ts";
import { isValidDate, normalizeTime } from "./dates.ts";

/** 구글 시트 `지출내역` 탭 컬럼 순서 (§5.1) */
export const LEDGER_COLUMNS = [
	"날짜",
	"결제자",
	"결제수단",
	"가맹점/품목",
	"분류",
	"금액",
	"원문",
	"입력시각",
	"입력자",
] as const;

/** 구글 시트 `수입내역` 탭 컬럼 순서 (E1). 지출내역과 같은 9열이고 이름만 수입에 맞춤 */
export const INCOME_COLUMNS = [
	"날짜",
	"받은 사람",
	"입금 계좌",
	"내역",
	"분류",
	"금액",
	"원문",
	"입력시각",
	"입력자",
] as const;

/** 사용자에게 되물을 수 있는 필드 (missingFields에 들어갈 수 있는 값) */
export const ASKABLE_FIELDS = [
	"date",
	"time",
	"merchant",
	"items",
	"amount",
	"payment_method",
	"category",
] as const;

const BLANKS = new Set(["", "null", "none", "모름", "unknown"]);
const blankToNull = (v: unknown) =>
	typeof v === "string" && BLANKS.has(v.trim().toLowerCase()) ? null : v;

const optionalText = z.preprocess((v) => {
	const b = blankToNull(v);
	if (typeof b !== "string") return b;
	return b.trim() || null;
}, z.string().nullable().default(null));

export const ExpenseDraftSchema = z
	.object({
		/** 가계부에 적을 내역인지 (지출 또는 수입). false면 "지출 내역이 아닌 것 같아요" */
		is_expense: z.boolean(),
		/** 지출(expense) 또는 수입(income, E1). 수입이면 card_issuer는 입금 은행 */
		kind: z.enum(["expense", "income"]).default("expense"),
		transaction_type: z.enum(["approval", "cancel"]).default("approval"),
		date: z.preprocess(
			blankToNull,
			z.string().refine(isValidDate, "날짜는 YYYY-MM-DD").nullable().default(null),
		),
		time: z.preprocess(
			(v) => {
				const b = blankToNull(v);
				return typeof b === "string" ? (normalizeTime(b) ?? "invalid") : b;
			},
			z
				.string()
				.regex(/^\d{2}:\d{2}$/, "시각은 HH:MM")
				.nullable()
				.default(null),
		),
		merchant: optionalText,
		items: z.preprocess((v) => {
			if (v == null) return [];
			const list = typeof v === "string" ? [v] : Array.isArray(v) ? v : v;
			return Array.isArray(list) ? list.map((x) => String(x).trim()).filter(Boolean) : list;
		}, z.array(z.string()).default([])),
		amount: z.preprocess((v) => {
			const b = blankToNull(v);
			if (typeof b === "string") {
				const digits = b.replace(/[^\d]/g, "");
				return digits ? Number(digits) : null;
			}
			return b;
		}, z.number().int().nonnegative().nullable().default(null)),
		payment_method: z.enum(["card", "cash", "unknown"]).default("unknown"),
		card_issuer: optionalText,
		card_last4: z.preprocess(
			blankToNull,
			z
				.string()
				.regex(/^\d{4}$/, "card_last4는 숫자 4자리")
				.nullable()
				.default(null),
		),
		category: z.preprocess((v) => {
			const b = blankToNull(v);
			return b == null ? UNKNOWN_CATEGORY : String(b).trim();
		}, z.string()),
		evidence: z.preprocess((v) => {
			if (!v || typeof v !== "object") return {};
			return Object.fromEntries(
				Object.entries(v as Record<string, unknown>)
					.filter(([, x]) => x != null && String(x).trim())
					.map(([k, x]) => [k, String(x).trim()]),
			);
		}, z.record(z.string(), z.string()).default({})),
		missing_fields: z.preprocess(
			(v) => {
				if (!Array.isArray(v)) return [];
				const seen: string[] = [];
				for (const name of v.map((x) => String(x).trim())) {
					if ((ASKABLE_FIELDS as readonly string[]).includes(name) && !seen.includes(name))
						seen.push(name);
				}
				return seen;
			},
			z.array(z.enum(ASKABLE_FIELDS)).default([]),
		),
	})
	.strict();

export type ExpenseDraft = z.infer<typeof ExpenseDraftSchema>;

/** 검증하며 ExpenseDraft를 만듭니다. 형식이 틀리면 ZodError. */
export function parseDraft(data: unknown): ExpenseDraft {
	return ExpenseDraftSchema.parse(data);
}

/** 일부 값을 바꾼 새 초안 (검증 포함). */
export function updateDraft(draft: ExpenseDraft, changes: Partial<ExpenseDraft>): ExpenseDraft {
	return parseDraft({ ...draft, ...changes });
}

export const isCategoryUnknown = (d: ExpenseDraft) => d.category === UNKNOWN_CATEGORY;

/** 시트 `결제수단` 컬럼 값. 예: 카드(삼성1234), 카드, 현금, 모름. 수입은 `입금 계좌`: 입금(국민), 입금 */
export function paymentLabel(d: ExpenseDraft): string {
	if (d.kind === "income") return d.card_issuer ? `입금(${d.card_issuer})` : "입금";
	if (d.payment_method === "cash") return "현금";
	if (d.payment_method === "card") {
		const detail = `${d.card_issuer ?? ""}${d.card_last4 ?? ""}`;
		return detail ? `카드(${detail})` : "카드";
	}
	return "모름";
}

/** 시트 `가맹점/품목` 컬럼 값. 예: 행복마트 (딸기, 우유) */
export function merchantItemsLabel(d: ExpenseDraft): string {
	const items = d.items.join(", ");
	if (d.merchant && items) return `${d.merchant} (${items})`;
	return d.merchant || items;
}

/** 시트 `원문` 컬럼 값: 근거 문구만, 중복 없이 (§5.5 선택지 B). */
export function evidenceText(d: ExpenseDraft): string {
	return [...new Set(Object.values(d.evidence))].join(" / ");
}

export class DraftNotReady extends Error {
	constructor(problems: string[]) {
		super(problems.join(", "));
		this.name = "DraftNotReady";
	}
}

/** 구글 시트 `지출내역` 탭의 한 줄 (§5.1). */
export interface LedgerRow {
	date: string;
	payer: string;
	paymentMethod: string;
	merchantItems: string;
	category: string;
	amount: number; // 원 단위. 취소·환불은 음수 (수입은 항상 양수)
	evidence: string;
	enteredAt: string; // "YYYY-MM-DD HH:MM"
	enteredBy: string;
}

/**
 * 확인이 끝난 초안 → 시트 한 줄.
 * 날짜·금액·분류가 정해지지 않았으면 DraftNotReady (모르는 값은 기록하지 않는다, EX-02·EX-03).
 */
export function ledgerRowFromDraft(
	d: ExpenseDraft,
	opts: { payer: string; enteredBy: string; enteredAt: string; asNegative?: boolean },
): LedgerRow {
	const problems: string[] = [];
	if (!d.is_expense) problems.push("지출 내역이 아님");
	if (d.date == null) problems.push("date");
	if (d.amount == null) problems.push("amount");
	if (isCategoryUnknown(d)) problems.push("category");
	if (problems.length) throw new DraftNotReady(problems);
	return {
		date: d.date!,
		payer: opts.payer,
		paymentMethod: paymentLabel(d),
		merchantItems: merchantItemsLabel(d),
		category: d.category,
		amount: opts.asNegative && d.kind === "expense" ? -d.amount! : d.amount!,
		evidence: evidenceText(d),
		enteredAt: opts.enteredAt,
		enteredBy: opts.enteredBy,
	};
}

/** LEDGER_COLUMNS 순서의 값 목록. */
export function ledgerRowValues(r: LedgerRow): (string | number)[] {
	return [
		r.date,
		r.payer,
		r.paymentMethod,
		r.merchantItems,
		r.category,
		r.amount,
		r.evidence,
		r.enteredAt,
		r.enteredBy,
	];
}
