import { describe, expect, it } from "vite-plus/test";
import { LLMBadOutput, LLMUnavailable } from "../src/core/llm/base.ts";
import { createLlms } from "../src/core/llm/factory.ts";
import { FakeLLM } from "../src/core/llm/fake.ts";
import { extractJsonObject, WorkersAiLLM } from "../src/core/llm/workersAi.ts";

const REQUEST = { system: "S", userText: "U", jsonSchema: { type: "object" } };

class FakeAi {
	calls: { model: string; inputs: Record<string, unknown> }[] = [];
	constructor(private answer: unknown) {}
	async run(model: string, inputs: Record<string, unknown>) {
		this.calls.push({ model, inputs });
		if (this.answer instanceof Error) throw this.answer;
		return this.answer;
	}
}

describe("Workers AI 어댑터", () => {
	it("문자열 답에서 JSON을 꺼내고 사용량을 돌려줌", async () => {
		const ai = new FakeAi({
			response: '```json\n{"is_expense": false}\n```',
			usage: { prompt_tokens: 120, completion_tokens: 30 },
		});
		const r = await new WorkersAiLLM(ai, "@cf/m").generateStructured(REQUEST);
		expect([r.data, r.model, r.inputTokens, r.outputTokens]).toEqual([
			{ is_expense: false },
			"@cf/m",
			120,
			30,
		]);
	});
	it("객체로 온 답도 받음", async () => {
		const r = await new WorkersAiLLM(
			new FakeAi({ response: { a: 1 } }),
			"@cf/m",
		).generateStructured(REQUEST);
		expect(r.data).toEqual({ a: 1 });
	});
	it("이미지는 data URI content 조각, 온도 0, JSON 지정 방식은 모델별", async () => {
		const ai = new FakeAi({ response: "{}" });
		await new WorkersAiLLM(ai, "@cf/meta/llama-4-scout-17b-16e-instruct").generateStructured({
			...REQUEST,
			images: [{ data: new Uint8Array([1, 2, 3]), mediaType: "image/jpeg" }],
		});
		const inputs = ai.calls[0].inputs as {
			messages: { content: unknown }[];
			temperature: number;
			response_format: unknown;
		};
		expect(inputs.temperature).toBe(0);
		expect(inputs.messages[1].content).toEqual([
			{ type: "text", text: "U" },
			{ type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } },
		]);
		expect(inputs.response_format).toEqual({
			type: "json_schema",
			json_schema: { type: "object" },
		});

		const ai2 = new FakeAi({ response: "{}" });
		await new WorkersAiLLM(ai2, "@cf/mistralai/mistral-small-3.1-24b-instruct").generateStructured(
			REQUEST,
		);
		expect(ai2.calls[0].inputs.guided_json).toEqual({ type: "object" });
		expect(ai2.calls[0].inputs.response_format).toBeUndefined();
	});
	it("오류를 공통 오류로", async () => {
		await expect(
			new WorkersAiLLM(new FakeAi(new Error("JSON Mode couldn't be met")), "m").generateStructured(
				REQUEST,
			),
		).rejects.toThrow(LLMBadOutput);
		await expect(
			new WorkersAiLLM(new FakeAi(new Error("3040: capacity")), "m").generateStructured(REQUEST),
		).rejects.toThrow(LLMUnavailable);
		await expect(
			new WorkersAiLLM(new FakeAi({ response: "글쎄요" }), "m").generateStructured(REQUEST),
		).rejects.toThrow(LLMBadOutput);
		await expect(
			new WorkersAiLLM(new FakeAi({ response: "[1,2]" }), "m").generateStructured(REQUEST),
		).rejects.toThrow(LLMBadOutput);
	});
	it("JSON 꺼내기", () => {
		expect(extractJsonObject('답: {"a": {"b": 1}} 끝')).toEqual({ a: { b: 1 } });
		expect(() => extractJsonObject("없음")).toThrow();
	});
});

describe("LLM 만들기", () => {
	it("fake / workers-ai / 텍스트 모델 분리", async () => {
		const [f1, f2] = await createLlms({ LLM_PROVIDER: "fake" });
		expect(f1).toBeInstanceOf(FakeLLM);
		expect(f2).toBe(f1);
		const ai = new FakeAi({});
		const [a, b] = await createLlms({
			AI: ai,
			LLM_MODEL: "@cf/vision",
			LLM_TEXT_MODEL: "@cf/text",
		});
		expect([(a as WorkersAiLLM).model, (b as WorkersAiLLM).model]).toEqual([
			"@cf/vision",
			"@cf/text",
		]);
		await expect(createLlms({})).rejects.toThrow("AI");
	});
});
