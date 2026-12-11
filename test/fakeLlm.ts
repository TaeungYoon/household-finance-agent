/**
 * 가짜 LLM: 모델 없이 정해 둔 정답을 돌려줍니다 (요구사항 §4.1). 테스트 전용 (배포본에 들어가지 않음).
 *
 * `samples/expected/*.json` 정답 파일을 씁니다.
 * - 텍스트: 정답 파일의 match_keywords가 모두 들어 있는 것 중 키워드가 가장 많은 것
 * - 이미지: 원본 이미지의 SHA-256이 정답 파일 input 이미지와 같은 것
 * - 맞는 것이 없으면 "지출 아님"
 * - 수정 요청(revise): 수정 문장에서 지출·수입, 분류·금액·날짜를 간단히 찾아 반영
 * - 분류만 묻기(categorize): 맞는 정답의 분류
 * - 주간 보고서 한마디(weekly_comment): 정해 둔 문장
 * 답은 실제 LLM과 같은 단순 형식(toLlmOutput)으로 돌려줍니다.
 */
import { makeDate } from "../src/core/dates.ts";
import { toLlmOutput } from "../src/core/extractor.ts";
import {
	type LLMClient,
	type LLMRequest,
	type LLMResult,
	sha256Hex,
} from "../src/core/llm/base.ts";

export interface Expectation {
	name: string;
	input: string;
	matchKeywords: string[];
	draft: Record<string, unknown>;
	accept?: Record<string, unknown[]>;
	today?: string;
	imageSha256?: string;
}

const NOT_EXPENSE = { is_expense: false };

/** 저장소의 samples/ 정답과 이미지를 읽어 Expectation 목록을 만듭니다. */
export async function loadSampleExpectations(): Promise<Expectation[]> {
	const specs = import.meta.glob<Record<string, unknown>>("../samples/expected/*.json", {
		eager: true,
		import: "default",
	});
	const images = import.meta.glob<string>("../samples/*.png", {
		eager: true,
		query: "?inline",
		import: "default",
	});
	const hashes: Record<string, string> = {};
	for (const [path, dataUrl] of Object.entries(images)) {
		const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
		hashes[path.split("/").pop()!] = await sha256Hex(bytes);
	}
	return Object.entries(specs)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([path, spec]) => ({
			name: path
				.split("/")
				.pop()!
				.replace(/\.json$/, ""),
			input: String(spec.input),
			matchKeywords: (spec.match_keywords as string[] | undefined) ?? [],
			draft: spec.draft as Record<string, unknown>,
			accept: spec.accept as Record<string, unknown[]> | undefined,
			today: spec.today as string | undefined,
			imageSha256: hashes[String(spec.input)],
		}));
}

export class FakeLLM implements LLMClient {
	readonly name = "fake";
	readonly requests: LLMRequest[] = [];
	constructor(
		private readonly expectations: Expectation[],
		private readonly delayMs = 0,
	) {}

	async generateStructured(request: LLMRequest): Promise<LLMResult> {
		this.requests.push(request);
		const started = Date.now();
		if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
		const context = request.context ?? {};
		let data: Record<string, unknown>;
		if (request.purpose === "weekly_comment") {
			data = { comment: "외식이 조금 늘었어요." };
		} else if (request.purpose === "categorize") {
			data = { category: (this.find(context).category as string | undefined) ?? "모름" };
		} else if (request.purpose === "revise") {
			data = toLlmOutput(this.revise(context));
		} else {
			data = toLlmOutput(this.find(context));
		}
		return { data, model: this.name, elapsedSeconds: (Date.now() - started) / 1000 };
	}

	private find(context: Record<string, unknown>): Record<string, unknown> {
		if (typeof context.imageSha256 === "string") {
			const found = this.expectations.find((e) => e.imageSha256 === context.imageSha256);
			return { ...(found?.draft ?? NOT_EXPENSE) };
		}
		const text = String(context.sourceText ?? "");
		const candidates = this.expectations.filter(
			(e) => e.matchKeywords.length && e.matchKeywords.every((k) => text.includes(k)),
		);
		if (!candidates.length) return { ...NOT_EXPENSE };
		candidates.sort((a, b) => b.matchKeywords.length - a.matchKeywords.length);
		return { ...candidates[0].draft };
	}

	private revise(context: Record<string, unknown>): Record<string, unknown> {
		const draft = { ...(context.draft as Record<string, unknown>) };
		const correction = String(context.correction ?? "");
		let missing = [...((draft.missing_fields as string[] | undefined) ?? [])];
		if (/수입이야|수입으로/.test(correction)) draft.kind = "income";
		if (/지출이야|지출로/.test(correction)) draft.kind = "expense";
		const names =
			draft.kind === "income"
				? ((context.incomeCategories as string[] | undefined) ?? [])
				: ((context.categories as string[] | undefined) ?? []);
		for (const category of names) {
			if (correction.includes(category)) {
				draft.category = category;
				missing = missing.filter((f) => f !== "category");
				break;
			}
		}
		const amount = /(\d[\d,]*)\s*원/.exec(correction);
		if (amount) {
			draft.amount = Number(amount[1].replace(/,/g, ""));
			missing = missing.filter((f) => f !== "amount");
		}
		const day = /(\d{1,2})\s*(?:\/|월)\s*(\d{1,2})/.exec(correction);
		if (day) {
			const year = Number(String(draft.date ?? context.today).slice(0, 4));
			draft.date = makeDate(year, Number(day[1]), Number(day[2]));
			missing = missing.filter((f) => f !== "date");
		}
		draft.missing_fields = missing;
		return draft;
	}
}
