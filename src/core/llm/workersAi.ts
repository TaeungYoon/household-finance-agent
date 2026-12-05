/**
 * Cloudflare Workers AI 어댑터 (요구사항 v2.0 §9).
 *
 * - 이미지가 있으면 OpenAI 형식의 content 조각(image_url, data URI)으로 보냅니다.
 * - 비전 모델은 공식 JSON 모드 지원 목록에 없을 수 있어서, 프롬프트로 JSON을 요청하고
 *   답에서 JSON 객체를 꺼냅니다. 모델이 지원하면 response_format / guided_json도 함께 보냅니다.
 *   어떤 경우든 결과는 extractor가 다시 검증하고, 틀리면 1회 재시도합니다.
 * - 오류는 공통 오류로 바꿉니다 (EX-08).
 */
import {
	type LLMClient,
	type LLMRequest,
	type LLMResult,
	LLMBadOutput,
	LLMUnavailable,
	toBase64,
} from "./base.ts";

export type JsonMode = "response_format" | "guided_json" | "none";

/** 모델별 JSON 지정 방식 (모델 문서의 입력 스키마 기준). 모르는 모델은 "none"(프롬프트만). */
export const JSON_MODES: Record<string, JsonMode> = {
	"@cf/meta/llama-4-scout-17b-16e-instruct": "response_format",
	"@cf/mistralai/mistral-small-3.1-24b-instruct": "guided_json",
	"@cf/meta/llama-3.3-70b-instruct-fp8-fast": "response_format",
	"@cf/meta/llama-3.1-8b-instruct": "response_format",
};

/** env.AI 중 이 어댑터가 쓰는 부분 (테스트에서 가짜로 바꿔 끼움) */
export interface AiRunner {
	run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/** 답 글자에서 첫 번째 JSON 객체를 꺼냅니다 (```json 감싸기, 앞뒤 설명 무시). */
export function extractJsonObject(text: string): unknown {
	const trimmed = text
		.trim()
		.replace(/^```(?:json)?\s*/i, "")
		.replace(/```\s*$/, "");
	try {
		return JSON.parse(trimmed);
	} catch {
		const start = trimmed.indexOf("{");
		const end = trimmed.lastIndexOf("}");
		if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
		throw new SyntaxError("JSON 없음");
	}
}

export class WorkersAiLLM implements LLMClient {
	readonly name = "workers-ai";
	constructor(
		private readonly ai: AiRunner,
		readonly model: string,
		private readonly options: { maxTokens?: number; jsonMode?: JsonMode } = {},
	) {}

	async generateStructured(request: LLMRequest): Promise<LLMResult> {
		const user: Record<string, unknown> = request.images?.length
			? {
					role: "user",
					content: [
						{ type: "text", text: request.userText },
						...request.images.map((img) => ({
							type: "image_url",
							image_url: { url: `data:${img.mediaType};base64,${toBase64(img.data)}` },
						})),
					],
				}
			: { role: "user", content: request.userText };

		const inputs: Record<string, unknown> = {
			messages: [
				{
					role: "system",
					content: `${request.system}\n\nJSON 객체 하나만 답한다. 설명이나 코드 블록은 쓰지 않는다.`,
				},
				user,
			],
			max_tokens: this.options.maxTokens ?? 1024,
			temperature: 0,
		};
		const mode = this.options.jsonMode ?? JSON_MODES[this.model] ?? "none";
		if (mode === "response_format")
			inputs.response_format = { type: "json_schema", json_schema: request.jsonSchema };
		if (mode === "guided_json") inputs.guided_json = request.jsonSchema;

		const started = Date.now();
		let raw: unknown;
		try {
			raw = await this.ai.run(this.model, inputs);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (/JSON Mode couldn't be met/i.test(message))
				throw new LLMBadOutput("JSON 형식을 지키지 못함");
			throw new LLMUnavailable(`Workers AI 오류: ${message.slice(0, 200)}`);
		}
		const elapsedSeconds = (Date.now() - started) / 1000;

		const out = (raw ?? {}) as {
			response?: unknown;
			usage?: { prompt_tokens?: number; completion_tokens?: number };
		};
		let data: unknown = out.response;
		if (typeof data === "string") {
			try {
				data = extractJsonObject(data);
			} catch {
				throw new LLMBadOutput("JSON이 아닌 답");
			}
		}
		if (data == null || typeof data !== "object" || Array.isArray(data))
			throw new LLMBadOutput("JSON 객체가 아닌 답");
		return {
			data,
			model: this.model,
			elapsedSeconds,
			inputTokens: out.usage?.prompt_tokens,
			outputTokens: out.usage?.completion_tokens,
		};
	}
}
