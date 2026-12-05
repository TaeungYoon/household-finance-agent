/** 설정(LLM_PROVIDER)에 맞는 LLM 어댑터를 만듭니다. */
import type { LLMClient } from "./base.ts";
import { type AiRunner, WorkersAiLLM } from "./workersAi.ts";

export interface LlmSettings {
	LLM_PROVIDER?: string; // "workers-ai"(기본) 또는 "fake"
	LLM_MODEL?: string; // 영수증(이미지)용
	LLM_TEXT_MODEL?: string; // 문자용 (비우면 LLM_MODEL)
	AI?: AiRunner;
}

export const DEFAULT_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";

/** (이미지·일반용 LLM, 텍스트용 LLM). 텍스트용 모델을 따로 정하지 않으면 둘은 같은 객체입니다. */
export async function createLlms(settings: LlmSettings): Promise<[LLMClient, LLMClient]> {
	const provider = settings.LLM_PROVIDER || "workers-ai";
	if (provider === "fake") {
		const { FakeLLM, loadSampleExpectations } = await import("./fake.ts");
		const llm = new FakeLLM(await loadSampleExpectations());
		return [llm, llm];
	}
	if (provider === "workers-ai") {
		if (!settings.AI) throw new Error("Workers AI 연결(AI)이 설정되어 있지 않아요");
		const model = settings.LLM_MODEL || DEFAULT_MODEL;
		const textModel = settings.LLM_TEXT_MODEL || model;
		const llm = new WorkersAiLLM(settings.AI, model);
		return [llm, textModel === model ? llm : new WorkersAiLLM(settings.AI, textModel)];
	}
	throw new Error(`지원하지 않는 LLM_PROVIDER: ${provider}`);
}
