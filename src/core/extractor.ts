/**
 * 추출기: 결제 문자·영수증·입금 문자 → ExpenseDraft (요구사항 FR-07~10, NFR-08, 수입 E2).
 *
 * 외부에 공개하는 기능
 * - extract({ text } 또는 { image }): 새 입력에서 지출 초안을 뽑음
 * - revise(draft, correction): 사용자의 수정 요청을 초안에 반영 (FR-13)
 *
 * 프롬프트·출력 형식·검증은 여기서만 관리하고, LLM 호출은 LLMClient에 맡깁니다.
 * 모르는 값은 추측하지 않고 비워 두는 것이 핵심 원칙입니다 (EX-02, EX-03).
 */
import { ZodError } from "zod";
import { koreanAmounts } from "./answers.ts";
import { type ParsedCardMessage, parseCardMessage } from "./cardParser.ts";
import { DEFAULT_INCOME_CATEGORIES, UNKNOWN_CATEGORY } from "./categories.ts";
import { type ParsedDeposit, parseDepositMessage } from "./depositParser.ts";
import { isValidDate, normalizeTime } from "./dates.ts";
import {
	type LLMClient,
	type LLMImage,
	type LLMRequest,
	LLMBadOutput,
	LLMError,
	sha256Hex,
} from "./llm/base.ts";
import { type ExpenseDraft, ExpenseDraftSchema, parseDraft } from "./models.ts";

export const SYSTEM_PROMPT = `너는 부부 공동 가계부를 돕는 지출·수입 추출기다.
사용자가 보낸 카드 결제 문자, 카톡 결제 알림, 영수증 사진, 은행 입금 알림, 직접 쓴 글에서
지출 또는 수입 정보를 뽑아 JSON으로만 답한다.

규칙:
1. 확실하지 않은 값은 절대 추측하지 않는다. 모르는 글자 값은 빈 문자열 ""로, 모르는 금액은 0으로,
   분류를 모르면 "모름"으로 둔다.
2. is_expense는 '가계부에 기록할 내용인가'를 뜻한다. 지출(결제·승인취소·환불)과 수입(월급·상여·용돈·이자 등 받은 돈,
   은행 입금 알림)은 모두 기록할 내용이므로 is_expense를 true로 한다. 수입도 true다. 둘 다 아니면 false로 한다.
   내가 보낸 이체·출금, 잔액 안내, 일상 대화는 기록 대상이 아니다.
3. amount는 최종 결제 금액(영수증은 합계·총액·결제금액·받을금액), 수입은 받은 금액을 원 단위 정수로 쓴다.
   쉼표와 '원'은 빼고, 항상 양수로 쓴다. 만 단위는 원 단위로 바꾼다(380만원 → 3800000).
   '누적' 사용액, 잔액, 부가세, 공급가액, 할인 전 금액은 amount가 아니다.
4. 승인취소·취소·환불이면 transaction_type을 "cancel"로 한다. 그 밖의 결제는 "approval"이다.
5. date는 YYYY-MM-DD 형식이다. 연도가 없으면 오늘 날짜를 기준으로 오늘이거나 가장 가까운 과거 날짜로 정한다.
   time은 HH:MM 형식이다.
6. payment_method: 카드 결제는 "card", 현금은 "cash"이다. 결제수단이 적혀 있지 않으면 "unknown"이다.
   card_issuer는 카드사 이름(예: 삼성, 현대, 신한)만, card_last4는 카드 끝 숫자 4자리만 쓴다.
   카드번호 뒷자리가 *로 가려져 있으면(예: 37918324******) 끝 4자리를 모르는 것이므로 card_last4는 ""로 둔다.
7. merchant는 가게 이름이다. 영수증에서는 '상호', '가맹점명', '매장명' 칸에 있고 맨 위나 맨 아래에 있을 수 있다.
   대표자 이름, 주소, 전화번호는 merchant가 아니다.
   items에는 영수증에 적힌 품목 이름만 쓴다. 결제 문자처럼 품목이 적혀 있지 않으면 빈 목록 []으로 둔다.
8. category는 지출이면 지출 분류표, 수입이면 수입 분류표 항목 중 하나만 쓴다. 가맹점·품목·내용으로 분명히 알 수 있을 때만 고르고,
   애매하면 "모름"으로 둔다. 예: 맥도날드 → 외식, 약국 → 의료, 이름만으로 무엇을 파는지 모르는 가게 → 모름,
   "월급" → 급여, 회사 이름만 있는 입금 → 모름.
9. amount_evidence, date_evidence, merchant_evidence에는 금액·날짜·가맹점을 읽은 원문 구절을 그대로 짧게 쓴다.
   예: amount_evidence "합계 7,800"
10. kind는 지출이면 "expense", 수입이면 "income"이다. 카드 승인취소·환불은 수입이 아니라 지출의 "cancel"이다.
   수입이면 transaction_type은 "approval", payment_method는 "unknown", card_last4는 ""로 두고,
   card_issuer에는 돈이 들어온 은행 이름(예: 국민, 신한)을, merchant에는 보낸 사람·회사 이름을 쓴다(없으면 "").

예시 입력: "[Web발신] 현대5678 승인취소 홍길동 32,000원 11/30 21:30 쿠팡"
예시 답: {"is_expense": true, "kind": "expense", "transaction_type": "cancel", "date": "2025-11-30", "time": "21:30", "merchant": "쿠팡",
"items": [], "amount": 32000, "payment_method": "card", "card_issuer": "현대", "card_last4": "5678", "category": "모름",
"amount_evidence": "32,000원", "date_evidence": "11/30 21:30", "merchant_evidence": "쿠팡"}

예시 입력: "월급 380만원 들어왔어"
예시 답: {"is_expense": true, "kind": "income", "transaction_type": "approval", "date": "", "time": "", "merchant": "",
"items": [], "amount": 3800000, "payment_method": "unknown", "card_issuer": "", "card_last4": "", "category": "급여",
"amount_evidence": "380만원", "date_evidence": "", "merchant_evidence": ""}`;

export const CATEGORIZE_PROMPT = `너는 부부 공동 가계부의 지출 분류기다. 결제 문자의 가맹점을 보고 분류표 중 하나를 고른다.
가맹점 이름만으로 무엇을 샀는지 분명할 때만 고르고, 여러 종류를 파는 곳(예: 쿠팡, 다이소, 편의점이 아닌 종합몰)이나
처음 보는 이름이면 "모름"으로 답한다. 추측하지 않는다. JSON으로만 답한다.`;

export const CATEGORIZE_INCOME_PROMPT = `너는 부부 공동 가계부의 수입 분류기다. 은행 입금 문자를 보고 수입 분류표 중 하나를 고른다.
'급여'·'월급'·'상여'·'이자' 같은 말이 적혀 있어 분명할 때만 고르고, 보낸 사람 이름(회사·사람)만 있으면 "모름"으로 답한다.
추측하지 않는다. JSON으로만 답한다.`;

export const REVISE_INSTRUCTION = `아래는 이미 뽑아 둔 지출(또는 수입) 초안과 사용자의 수정 요청이다.
수정 요청에서 말한 값만 바꾸고 나머지는 그대로 둔 전체 JSON을 답한다. 규칙 1(추측 금지)은 그대로 지킨다.
"수입이야"라고 하면 kind를 "income"으로, "지출이야"라고 하면 "expense"로 바꾸고 분류는 그 분류표에서 다시 고른다.`;

/** 금액 표시가 하나도 없는 글은 기록 대상이 아님 (EX-01). '380만원'처럼 만 단위도 금액 */
const HAS_AMOUNT = /\d[\d,]*\s*원|\d{1,3}(?:,\d{3})+|₩\s*\d|\d\s*만/;

export interface Extraction {
	draft: ExpenseDraft;
	model: string;
	elapsedSeconds: number;
	attempts: number;
	/** 사용량 측정용 (Workers AI neurons 추정) */
	inputTokens?: number;
	outputTokens?: number;
}

// ── LLM 답 형식 ──────────────────────────────────────────────────
// 작은 모델은 "선택 사항" 칸을 통째로 빼먹고, null 허용·자유 형식 객체에 약합니다 (2-1단계).
// 그래서 LLM에게는 모든 칸이 필수인 단순한 형식을 주고, 코드에서 ExpenseDraft로 바꿉니다.
//   모르는 글자 값 → ""  /  모르는 금액 → 0  /  모르는 분류 → "모름"
const EVIDENCE_FIELDS = {
	amount_evidence: "amount",
	date_evidence: "date",
	merchant_evidence: "merchant",
} as const;

/** LLM에게 줄 JSON 스키마. 모든 칸이 필수이고, 분류는 이번 분류표(지출·수입) 중에서만 고르게 합니다. */
export function buildSchema(
	categories: string[],
	incomeCategories: readonly string[] = [],
): Record<string, unknown> {
	const text = { type: "string" };
	const allCategories = [...new Set([...categories, ...incomeCategories, UNKNOWN_CATEGORY])];
	const properties: Record<string, unknown> = {
		is_expense: { type: "boolean" },
		kind: { type: "string", enum: ["expense", "income"] },
		transaction_type: { type: "string", enum: ["approval", "cancel"] },
		date: text,
		time: text,
		merchant: text,
		items: { type: "array", items: text },
		amount: { type: "integer" },
		payment_method: { type: "string", enum: ["card", "cash", "unknown"] },
		card_issuer: text,
		card_last4: text,
		category: { type: "string", enum: allCategories },
		...Object.fromEntries(Object.keys(EVIDENCE_FIELDS).map((k) => [k, text])),
	};
	return { type: "object", properties, required: Object.keys(properties) };
}

const cleanDate = (v: unknown) =>
	typeof v === "string" && isValidDate(v.trim().slice(0, 10)) ? v.trim().slice(0, 10) : null;
const cleanTime = (v: unknown) => (typeof v === "string" ? normalizeTime(v) : null);
function cleanLast4(v: unknown): string | null {
	const digits = typeof v === "string" ? (v.match(/\d{4}/g) ?? []) : [];
	return digits.length === 1 && !/\d{5,}/.test(v as string) ? digits[0] : null;
}

/** LLM 답(단순 형식) → ExpenseDraft 입력값. 형식이 어긋난 칸 하나 때문에 전체를 버리지 않고 그 칸만 비웁니다. */
export function fromLlmOutput(data: Record<string, unknown>): Record<string, unknown> {
	const fields = Object.keys(ExpenseDraftSchema.shape).filter(
		(k) => k !== "evidence" && k !== "missing_fields",
	);
	const result: Record<string, unknown> = Object.fromEntries(
		Object.entries(data).filter(([k]) => fields.includes(k)),
	);
	if (result.amount === 0 || result.amount === "0") result.amount = null;
	result.date = cleanDate(result.date);
	result.time = cleanTime(result.time);
	result.card_last4 = cleanLast4(result.card_last4);
	result.evidence = Object.fromEntries(
		Object.entries(EVIDENCE_FIELDS)
			.filter(([key]) => typeof data[key] === "string" && (data[key] as string).trim())
			.map(([key, field]) => [field, (data[key] as string).trim()]),
	);
	return result;
}

/** ExpenseDraft → LLM 답 형식. 수정 요청 프롬프트와 가짜 LLM에서 씁니다. */
export function toLlmOutput(
	d: Partial<ExpenseDraft> & Record<string, unknown>,
): Record<string, unknown> {
	const evidence = (d.evidence ?? {}) as Record<string, string>;
	const blank = (v: unknown) => (v == null ? "" : v);
	return {
		is_expense: Boolean(d.is_expense),
		kind: d.kind ?? "expense",
		transaction_type: d.transaction_type ?? "approval",
		date: blank(d.date),
		time: String(blank(d.time)).slice(0, 5),
		merchant: blank(d.merchant),
		items: [...(d.items ?? [])],
		amount: d.amount ?? 0,
		payment_method: d.payment_method ?? "unknown",
		card_issuer: blank(d.card_issuer),
		card_last4: blank(d.card_last4),
		category: d.category ?? UNKNOWN_CATEGORY,
		...Object.fromEntries(
			Object.entries(EVIDENCE_FIELDS).map(([key, field]) => [key, evidence[field] ?? ""]),
		),
	};
}

/**
 * 모델 답을 core 규칙에 맞게 정리합니다.
 * - 금액·결제수단·품목이 하나도 없으면 지출 내역이 아님
 * - 분류표에 없는 분류는 '모름' (추측 금지, 시트와 일치). 수입은 수입 분류표 기준
 * - 수입은 결제수단·카드 끝자리·취소가 없음 (E2)
 * - 금액이 있는 수입은 기록 대상 (작은 모델이 is_expense를 '지출인가?'로 읽어 수입에 false를 답하는 경우)
 * - 지출인데 날짜·금액·분류가 비어 있으면 missing_fields에 넣어 되묻게 함
 */
export function normalize(
	input: ExpenseDraft,
	categories: string[],
	incomeCategories: readonly string[] = DEFAULT_INCOME_CATEGORIES,
): ExpenseDraft {
	const draft: ExpenseDraft =
		input.kind === "income"
			? {
					...input,
					is_expense: input.is_expense || (input.amount ?? 0) > 0,
					transaction_type: "approval",
					payment_method: "unknown",
					card_last4: null,
				}
			: input;
	if (
		draft.is_expense &&
		draft.amount == null &&
		draft.payment_method === "unknown" &&
		draft.items.length === 0
	) {
		return { ...draft, is_expense: false, category: UNKNOWN_CATEGORY, missing_fields: [] };
	}
	const allowed = draft.kind === "income" ? incomeCategories : categories;
	const category =
		draft.category !== UNKNOWN_CATEGORY && !allowed.includes(draft.category)
			? UNKNOWN_CATEGORY
			: draft.category;
	const missing = [...draft.missing_fields];
	if (draft.is_expense) {
		const empty = {
			date: draft.date == null,
			amount: draft.amount == null,
			category: category === UNKNOWN_CATEGORY,
		} as const;
		for (const name of ["date", "amount", "category"] as const) {
			if (empty[name] && !missing.includes(name)) missing.push(name);
			if (!empty[name] && name !== "category" && missing.includes(name))
				missing.splice(missing.indexOf(name), 1);
		}
	}
	return { ...draft, category, missing_fields: missing };
}

const contextLines = (today: string, categories: string[], income: readonly string[]) =>
	`오늘 날짜: ${today}\n지출 분류표: ${categories.join(", ")}\n수입 분류표: ${income.join(", ")}\n(모르면 ${UNKNOWN_CATEGORY})`;

/** 직접 쓴 글의 만 단위 금액이 하나뿐이면 그 값을 믿음 (작은 모델이 '380만원'을 380으로 읽는 경우, E2) */
function fixKoreanAmount(draft: ExpenseDraft, text: string): ExpenseDraft {
	const found = [...new Map(koreanAmounts(text).map((k) => [k.value, k])).values()];
	const recordable = draft.is_expense || draft.kind === "income";
	if (!recordable || found.length !== 1 || draft.amount === found[0].value) return draft;
	return {
		...draft,
		amount: found[0].value,
		evidence: { ...draft.evidence, amount: found[0].phrase },
		missing_fields: draft.missing_fields.filter((f) => f !== "amount"),
	};
}

export class Extractor {
	private readonly textLlm: LLMClient;
	constructor(
		private readonly llm: LLMClient,
		options: { textLlm?: LLMClient; retries?: number } = {},
	) {
		this.textLlm = options.textLlm ?? llm;
		this.retries = options.retries ?? 1;
	}
	private readonly retries: number;

	async extract(input: {
		today: string;
		categories: string[];
		/** 수입 분류표 (없으면 기본 수입 분류) */
		incomeCategories?: readonly string[];
		text?: string;
		image?: LLMImage;
	}): Promise<Extraction> {
		const { today, categories, text, image } = input;
		const income = input.incomeCategories ?? DEFAULT_INCOME_CATEGORIES;
		if ((text == null) === (image == null)) throw new Error("text와 image 중 하나만 주세요");

		if (image) {
			// 영수증에는 연도까지 적혀 있으므로 오늘 날짜를 주지 않습니다 (작은 모델이 베껴 쓰던 문제, 2-1단계)
			const result = await this.run(this.llm, categories, income, {
				system: SYSTEM_PROMPT,
				userText: `분류표: ${categories.join(", ")} (모르면 ${UNKNOWN_CATEGORY})\n\n첨부한 영수증 사진에서 지출 정보를 뽑아 줘. 영수증에 날짜가 없으면 date는 ""로 둬.`,
				jsonSchema: buildSchema(categories),
				images: [image],
				context: { imageSha256: await sha256Hex(image.data), today },
			});
			// 영수증은 항상 지출 (모델이 수입이라고 답해도)
			if (result.draft.kind === "income")
				result.draft = normalize({ ...result.draft, kind: "expense" }, categories, income);
			// EX-03: 영수증에 품목이 없으면 분류를 추측하지 않고 사용자에게 묻습니다 (모델이 가게 이름으로 추측하는 경우가 있음)
			if (
				result.draft.is_expense &&
				result.draft.items.length === 0 &&
				result.draft.category !== UNKNOWN_CATEGORY
			) {
				result.draft = normalize({ ...result.draft, category: UNKNOWN_CATEGORY }, categories);
			}
			return result;
		}

		const parsed = parseCardMessage(text!, today);
		if (parsed) return this.fromCardMessage(parsed, text!, categories);
		const deposit = parseDepositMessage(text!, today);
		if (deposit) return this.fromDeposit(deposit, text!, categories, income);
		if (!HAS_AMOUNT.test(text!)) {
			return {
				draft: parseDraft({ is_expense: false }),
				model: "규칙",
				elapsedSeconds: 0,
				attempts: 1,
			};
		}
		const result = await this.run(this.textLlm, categories, income, {
			system: SYSTEM_PROMPT,
			userText: `${contextLines(today, categories, income)}\n\n다음 메시지에서 지출 또는 수입 정보를 뽑아 줘.\n---\n${text}\n---`,
			jsonSchema: buildSchema(categories, income),
			context: { sourceText: text, today },
		});
		result.draft = normalize(fixKoreanAmount(result.draft, text!), categories, income);
		return result;
	}

	async revise(
		draft: ExpenseDraft,
		correction: string,
		opts: { today: string; categories: string[]; incomeCategories?: readonly string[] },
	): Promise<Extraction> {
		const income = opts.incomeCategories ?? DEFAULT_INCOME_CATEGORIES;
		return this.run(this.textLlm, opts.categories, income, {
			system: SYSTEM_PROMPT,
			userText:
				`${contextLines(opts.today, opts.categories, income)}\n\n${REVISE_INSTRUCTION}\n\n` +
				`현재 초안:\n${JSON.stringify(toLlmOutput(draft))}\n\n수정 요청: ${correction}`,
			jsonSchema: buildSchema(opts.categories, income),
			purpose: "revise",
			context: {
				draft,
				correction,
				categories: opts.categories,
				incomeCategories: income,
				today: opts.today,
			},
		});
	}

	/** 분류만 LLM에 물어봄 (카드·입금 문자). 실패하면 '모름'으로 두고 진행 */
	private async categorize(
		prompt: string,
		categories: readonly string[],
		userText: string,
		sourceText: string,
	): Promise<{ category: string; model: string; inputTokens?: number; outputTokens?: number }> {
		try {
			const result = await this.textLlm.generateStructured({
				system: prompt,
				userText,
				jsonSchema: {
					type: "object",
					properties: { category: { type: "string", enum: [...categories, UNKNOWN_CATEGORY] } },
					required: ["category"],
				},
				purpose: "categorize",
				context: { sourceText },
			});
			const answer = (result.data as { category?: unknown })?.category;
			return {
				category:
					typeof answer === "string" && categories.includes(answer) ? answer : UNKNOWN_CATEGORY,
				model: `규칙+${result.model}`,
				inputTokens: result.inputTokens,
				outputTokens: result.outputTokens,
			};
		} catch (error) {
			if (!(error instanceof LLMError)) throw error;
			return { category: UNKNOWN_CATEGORY, model: "규칙" };
		}
	}

	/** 규칙으로 읽은 입금 문자 (E2): 값은 규칙 결과, LLM에는 수입 분류만. */
	private async fromDeposit(
		parsed: ParsedDeposit,
		text: string,
		categories: string[],
		income: readonly string[],
	): Promise<Extraction> {
		const started = Date.now();
		const { category, model, ...usage } = await this.categorize(
			CATEGORIZE_INCOME_PROMPT,
			income,
			`수입 분류표: ${income.join(", ")} (모르면 ${UNKNOWN_CATEGORY})\n보낸 사람: ${parsed.sender ?? ""}\n입금 문자:\n---\n${text}\n---`,
			text,
		);
		const draft = parseDraft({
			is_expense: true,
			kind: "income",
			date: parsed.date,
			time: parsed.time,
			merchant: parsed.sender,
			amount: parsed.amount,
			card_issuer: parsed.bank,
			category,
			evidence: parsed.evidence,
		});
		return {
			draft: normalize(draft, categories, income),
			model,
			elapsedSeconds: (Date.now() - started) / 1000,
			attempts: 1,
			...usage,
		};
	}

	/** 규칙으로 읽은 카드 문자: 값은 규칙 결과, LLM에는 분류만. LLM이 실패해도 분류만 '모름'으로 두고 진행. */
	private async fromCardMessage(
		parsed: ParsedCardMessage,
		text: string,
		categories: string[],
	): Promise<Extraction> {
		const started = Date.now();
		const { category, model, ...usage } = await this.categorize(
			CATEGORIZE_PROMPT,
			categories,
			`분류표: ${categories.join(", ")} (모르면 ${UNKNOWN_CATEGORY})\n가맹점: ${parsed.merchant}\n결제 문자:\n---\n${text}\n---`,
			text,
		);
		const draft = parseDraft({
			is_expense: true,
			transaction_type: parsed.transactionType,
			date: parsed.date,
			time: parsed.time,
			merchant: parsed.merchant,
			amount: parsed.amount,
			payment_method: "card",
			card_issuer: parsed.cardIssuer,
			card_last4: parsed.cardLast4,
			category,
			evidence: parsed.evidence,
		});
		return {
			draft: normalize(draft, categories),
			model,
			elapsedSeconds: (Date.now() - started) / 1000,
			attempts: 1,
			...usage,
		};
	}

	private async run(
		llm: LLMClient,
		categories: string[],
		income: readonly string[],
		request: LLMRequest,
	): Promise<Extraction> {
		const started = Date.now();
		let lastError: unknown;
		for (let attempt = 1; attempt <= this.retries + 1; attempt++) {
			try {
				// LLMUnavailable / LLMRefused는 재시도하지 않고 그대로 올려 보냄
				const result = await llm.generateStructured(request);
				if (result.data == null || typeof result.data !== "object" || Array.isArray(result.data)) {
					throw new TypeError("JSON 객체가 아님");
				}
				const draft = parseDraft(fromLlmOutput(result.data as Record<string, unknown>));
				return {
					draft: normalize(draft, categories, income),
					model: result.model,
					elapsedSeconds: (Date.now() - started) / 1000,
					attempts: attempt,
					inputTokens: result.inputTokens,
					outputTokens: result.outputTokens,
				};
			} catch (error) {
				if (
					error instanceof LLMBadOutput ||
					error instanceof ZodError ||
					error instanceof TypeError
				) {
					lastError = error;
					continue;
				}
				throw error;
			}
		}
		throw new LLMBadOutput(
			`형식이 맞지 않는 답이 ${this.retries + 1}번 왔어요: ${String(lastError).slice(0, 100)}`,
		);
	}
}
