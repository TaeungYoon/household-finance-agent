import { beforeAll, describe, expect, it } from "vite-plus/test";
import coupang from "../samples/card_coupang.txt?raw";
import coupangCancel from "../samples/card_coupang_cancel.txt?raw";
import mcdonalds from "../samples/card_mcdonalds.txt?raw";
import depositKb from "../samples/deposit_kb_salary.txt?raw";
import {
	DEFAULT_CATEGORIES,
	DEFAULT_INCOME_CATEGORIES,
	UNKNOWN_CATEGORY,
} from "../src/core/categories.ts";
import { compare } from "../src/core/evaluation.ts";
import {
	buildSchema,
	Extractor,
	fromLlmOutput,
	normalize,
	SYSTEM_PROMPT,
	toLlmOutput,
} from "../src/core/extractor.ts";
import {
	type LLMClient,
	type LLMRequest,
	type LLMResult,
	LLMBadOutput,
	LLMUnavailable,
} from "../src/core/llm/base.ts";
import { type Expectation, FakeLLM, loadSampleExpectations } from "./fakeLlm.ts";
import { parseDraft } from "../src/core/models.ts";

const TODAY = "2025-11-30";
const CATEGORIES = [...DEFAULT_CATEGORIES];
const images = import.meta.glob<string>("../samples/*.png", {
	eager: true,
	query: "?inline",
	import: "default",
});
const photo = (name: string) => ({
	data: Uint8Array.from(atob(images[`../samples/${name}`].split(",")[1]), (c) => c.charCodeAt(0)),
	mediaType: "image/png",
});
const texts = import.meta.glob<string>("../samples/*.txt", {
	eager: true,
	query: "?raw",
	import: "default",
});

let expectations: Expectation[];
beforeAll(async () => {
	expectations = await loadSampleExpectations();
});
const fake = () => new FakeLLM(expectations);

/** 정해진 답(또는 오류)을 순서대로 돌려주는 테스트용 LLM */
class ScriptedLLM implements LLMClient {
	readonly name = "scripted";
	calls = 0;
	constructor(private answers: unknown[]) {}
	async generateStructured(_r: LLMRequest): Promise<LLMResult> {
		this.calls++;
		const answer = this.answers.shift();
		if (answer instanceof Error) throw answer;
		return { data: answer, model: this.name, elapsedSeconds: 0 };
	}
}

describe("샘플 전체 (가짜 LLM)", () => {
	it("11개 모두 정답과 일치", async () => {
		expect(expectations).toHaveLength(11);
		const extractor = new Extractor(fake());
		for (const e of expectations) {
			const input = e.input.endsWith(".png")
				? { image: photo(e.input) }
				: { text: texts[`../samples/${e.input}`] };
			const out = await extractor.extract({ today: TODAY, categories: CATEGORIES, ...input });
			expect(compare(parseDraft(e.draft), out.draft, e.accept), e.name).toEqual({});
		}
	});
});

describe("시나리오별 추출", () => {
	it("카드 문자는 규칙으로 읽고 LLM에는 분류만", async () => {
		const llm = fake();
		const out = await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: mcdonalds,
		});
		expect(out.model).toBe("규칙+fake");
		expect(llm.requests.map((r) => r.purpose)).toEqual(["categorize"]);
		expect([out.draft.amount, out.draft.category, out.draft.missing_fields]).toEqual([
			10000,
			"외식",
			[],
		]);
		expect(out.draft.evidence.amount).toBe("10,000원");
	});
	it("쿠팡은 분류 모름, 승인취소는 cancel", async () => {
		const ex = new Extractor(fake());
		const a = await ex.extract({ today: TODAY, categories: CATEGORIES, text: coupang });
		const c = await ex.extract({ today: TODAY, categories: CATEGORIES, text: coupangCancel });
		expect([a.draft.category, a.draft.transaction_type, c.draft.transaction_type]).toEqual([
			UNKNOWN_CATEGORY,
			"approval",
			"cancel",
		]);
	});
	it("금액 없는 글은 LLM 없이 지출 아님", async () => {
		const llm = fake();
		const out = await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: "오늘 저녁 뭐 먹지?",
		});
		expect([out.draft.is_expense, out.model, llm.requests.length]).toEqual([false, "규칙", 0]);
	});
	it("규칙에 안 맞지만 금액이 있으면 LLM 전체 추출", async () => {
		const llm = fake();
		await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: "어제 선물 50,000원 현금",
		});
		expect(llm.requests.at(-1)!.purpose).toBeUndefined();
	});
	it("품목 없는 영수증은 분류를 추측하지 않음", async () => {
		const out = await new Extractor(fake()).extract({
			today: TODAY,
			categories: CATEGORIES,
			image: photo("receipt_simple_store.png"),
		});
		expect(out.draft.category).toBe(UNKNOWN_CATEGORY);
		expect(out.draft.missing_fields).toEqual(expect.arrayContaining(["category", "date"]));
	});
	it("영수증 요청에는 오늘 날짜를 넣지 않고 이미지를 붙임", async () => {
		const llm = fake();
		await new Extractor(llm).extract({
			today: TODAY,
			categories: ["외식", "반려동물"],
			image: photo("receipt_happy_mart.png"),
		});
		const r = llm.requests[0];
		expect(r.userText).not.toContain(TODAY);
		expect(r.userText).toContain("반려동물");
		expect(r.images).toHaveLength(1);
		expect(r.system).toBe(SYSTEM_PROMPT);
	});
	it("수정 요청은 말한 값만 바꿈", async () => {
		const ex = new Extractor(fake());
		const first = (await ex.extract({ today: TODAY, categories: CATEGORIES, text: coupang })).draft;
		const revised = (
			await ex.revise(first, "아이 기저귀라서 육아야", { today: TODAY, categories: CATEGORIES })
		).draft;
		expect(revised.category).toBe("육아");
		expect(revised.missing_fields).not.toContain("category");
		const { category: _a, missing_fields: _b, ...restFirst } = first;
		const { category: _c, missing_fields: _d, ...restRevised } = revised;
		expect(restRevised).toEqual(restFirst);
	});
});

describe("수입 추출 (E2)", () => {
	const INCOME = [...DEFAULT_INCOME_CATEGORIES];
	it("입금 문자는 규칙으로 읽고 LLM에는 수입 분류만", async () => {
		const llm = fake();
		const out = await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			incomeCategories: INCOME,
			text: depositKb,
		});
		expect(out.model).toBe("규칙+fake");
		expect(llm.requests.map((r) => r.purpose)).toEqual(["categorize"]);
		expect(llm.requests[0].system).toContain("수입 분류기");
		expect(JSON.stringify(llm.requests[0].jsonSchema)).toContain("급여");
		expect(JSON.stringify(llm.requests[0].jsonSchema)).not.toContain("외식");
		const d = out.draft;
		expect([d.kind, d.amount, d.category, d.card_issuer, d.payment_method]).toEqual([
			"income",
			3_800_000,
			"급여",
			"국민",
			"unknown",
		]);
	});
	it("분류를 지출 분류로 답하면 모름 (수입 분류표 기준)", async () => {
		const llm = new ScriptedLLM([{ category: "외식" }]);
		const out = await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: depositKb,
		});
		expect([out.draft.category, out.draft.missing_fields]).toEqual([
			UNKNOWN_CATEGORY,
			["category"],
		]);
	});
	it("'월급 380만원' → LLM, 모델이 380으로 읽어도 만 단위로 바로잡음", async () => {
		const llm = new ScriptedLLM([
			toLlmOutput({ is_expense: true, kind: "income", amount: 380, category: "급여" }),
		]);
		const out = await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: "월급 380만원 들어왔어",
		});
		const d = out.draft;
		expect([d.kind, d.amount, d.evidence.amount, d.missing_fields]).toEqual([
			"income",
			3_800_000,
			"380만원",
			["date"],
		]);
	});
	it("'월급 380만원' → 모델이 수입에 is_expense false로 답해도 기록 대상 (실제 llama-4-scout에서 나옴)", async () => {
		const llm = new ScriptedLLM([
			toLlmOutput({ is_expense: false, kind: "income", amount: 380, category: "급여" }),
		]);
		const out = await new Extractor(llm).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: "월급 380만원 들어왔어 🎉",
		});
		const d = out.draft;
		expect([d.is_expense, d.kind, d.amount, d.missing_fields]).toEqual([
			true,
			"income",
			3_800_000,
			["date"],
		]);
	});
	it("수입은 결제수단·카드 끝자리·취소 없음", () => {
		const d = normalize(
			parseDraft({
				is_expense: true,
				kind: "income",
				transaction_type: "cancel",
				date: TODAY,
				amount: 1000,
				payment_method: "card",
				card_last4: "1234",
				category: "이자",
			}),
			CATEGORIES,
			INCOME,
		);
		expect([d.transaction_type, d.payment_method, d.card_last4, d.category]).toEqual([
			"approval",
			"unknown",
			null,
			"이자",
		]);
	});
	it("스키마에 kind와 두 분류표", () => {
		const schema = JSON.stringify(buildSchema(CATEGORIES, INCOME));
		expect(schema).toContain('"kind"');
		expect(schema).toContain("급여");
		expect(schema).toContain("외식");
		expect(SYSTEM_PROMPT).toContain('"kind": "income"');
	});
});

describe("core 규칙", () => {
	it("품목을 못 읽은 영수증은 모델이 분류를 골라도 모름으로 두고 물음 (EX-03)", async () => {
		const llm = new ScriptedLLM([
			{
				is_expense: true,
				merchant: "OO상회",
				amount: 15000,
				items: [],
				payment_method: "unknown",
				category: "장보기",
			},
		]);
		const d = (
			await new Extractor(llm).extract({
				today: TODAY,
				categories: CATEGORIES,
				image: photo("receipt_simple_store.png"),
			})
		).draft;
		expect([d.category, d.missing_fields.includes("category")]).toEqual([UNKNOWN_CATEGORY, true]);
	});
	it("분류표에 없는 분류는 모름", async () => {
		const llm = new ScriptedLLM([
			{
				is_expense: true,
				date: "2025-11-30",
				amount: 5000,
				payment_method: "card",
				category: "간식",
			},
		]);
		const d = (
			await new Extractor(llm).extract({
				today: TODAY,
				categories: CATEGORIES,
				text: "9,000원 썼어",
			})
		).draft;
		expect([d.category, d.missing_fields.includes("category")]).toEqual([UNKNOWN_CATEGORY, true]);
	});
	it("빠진 값은 missing에 넣고, 채워진 값은 뺌", () => {
		expect(
			normalize(
				parseDraft({ is_expense: true, payment_method: "card", category: "외식" }),
				CATEGORIES,
			).missing_fields,
		).toEqual(["date", "amount"]);
		expect(
			normalize(
				parseDraft({
					is_expense: true,
					date: TODAY,
					amount: 1000,
					category: "외식",
					missing_fields: ["amount"],
				}),
				CATEGORIES,
			).missing_fields,
		).toEqual([]);
	});
	it("금액·결제수단·품목이 다 없으면 지출 아님, 품목이 있으면 지출", () => {
		expect(
			normalize(
				parseDraft({ is_expense: true, merchant: "오늘 저녁 뭐 먹지?", category: "외식" }),
				CATEGORIES,
			).is_expense,
		).toBe(false);
		const d = normalize(
			parseDraft({ is_expense: true, items: ["딸기"], category: "장보기" }),
			CATEGORIES,
		);
		expect([d.is_expense, d.missing_fields.includes("amount")]).toEqual([true, true]);
	});
	it("수입인데 is_expense가 false여도 금액이 있으면 기록 대상, 금액이 없으면 아님", () => {
		const d = normalize(
			parseDraft({ is_expense: false, kind: "income", amount: 3800000, category: "급여" }),
			CATEGORIES,
		);
		expect([d.is_expense, d.missing_fields]).toEqual([true, ["date"]]);
		expect(
			normalize(parseDraft({ is_expense: false, kind: "income", category: "급여" }), CATEGORIES)
				.is_expense,
		).toBe(false);
	});
	it("스키마: 모든 칸 필수, null 허용 없음", () => {
		const schema = buildSchema(CATEGORIES) as {
			required: string[];
			properties: Record<string, unknown>;
		};
		expect(new Set(schema.required)).toEqual(new Set(Object.keys(schema.properties)));
		expect(JSON.stringify(schema)).not.toContain("anyOf");
	});
	it("LLM 답의 빈 값은 모름으로, 어긋난 칸은 그 칸만 비움", () => {
		const d = parseDraft(
			fromLlmOutput({
				is_expense: true,
				date: "",
				time: "저녁",
				merchant: "",
				amount: 0,
				card_last4: "37918324",
				category: "모름",
				amount_evidence: "",
			}),
		);
		expect([d.date, d.time, d.merchant, d.amount, d.card_last4, d.evidence]).toEqual([
			null,
			null,
			null,
			null,
			null,
			{},
		]);
		expect(fromLlmOutput({ date: "2025-11-30T18:00" }).date).toBe("2025-11-30");
		expect(fromLlmOutput({ time: "8:05" }).time).toBe("08:05");
		expect(fromLlmOutput({ card_last4: "삼성1234" }).card_last4).toBe("1234");
	});
	it("단순 형식 왕복", () => {
		const first = parseDraft(expectations.find((e) => e.name === "card_mcdonalds")!.draft);
		const again = parseDraft(fromLlmOutput(toLlmOutput(first)));
		for (const k of [
			"date",
			"time",
			"merchant",
			"amount",
			"payment_method",
			"card_issuer",
			"card_last4",
			"category",
		] as const) {
			expect(again[k]).toEqual(first[k]);
		}
	});
});

describe("오류 처리 (EX-08)", () => {
	const text = "9,000원 썼어";
	it("형식이 틀리면 1번 재시도", async () => {
		const llm = new ScriptedLLM([{ is_expense: "글쎄요" }, { is_expense: false }]);
		expect(
			(await new Extractor(llm).extract({ today: TODAY, categories: CATEGORIES, text })).attempts,
		).toBe(2);
	});
	it("어댑터의 JSON 오류도 재시도", async () => {
		const llm = new ScriptedLLM([new LLMBadOutput("x"), { is_expense: false }]);
		expect(
			(await new Extractor(llm).extract({ today: TODAY, categories: CATEGORIES, text })).attempts,
		).toBe(2);
	});
	it("두 번 틀리면 LLMBadOutput", async () => {
		const llm = new ScriptedLLM([["not", "dict"], { is_expense: "글쎄요" }]);
		await expect(
			new Extractor(llm).extract({ today: TODAY, categories: CATEGORIES, text }),
		).rejects.toThrow(LLMBadOutput);
	});
	it("서비스 장애는 재시도하지 않고 그대로", async () => {
		const llm = new ScriptedLLM([new LLMUnavailable("down")]);
		await expect(
			new Extractor(llm).extract({ today: TODAY, categories: CATEGORIES, text }),
		).rejects.toThrow(LLMUnavailable);
		expect(llm.calls).toBe(1);
	});
	it("카드 문자는 LLM이 꺼져도 분류만 모름으로 진행", async () => {
		const out = await new Extractor(new ScriptedLLM([new LLMUnavailable("down")])).extract({
			today: TODAY,
			categories: CATEGORIES,
			text: mcdonalds,
		});
		expect([out.model, out.draft.amount, out.draft.category]).toEqual([
			"규칙",
			10000,
			UNKNOWN_CATEGORY,
		]);
	});
	it("text와 image를 같이 주면 오류", async () => {
		await expect(
			new Extractor(fake()).extract({
				today: TODAY,
				categories: CATEGORIES,
				text: "x",
				image: photo("receipt_happy_mart.png"),
			}),
		).rejects.toThrow();
	});
});
