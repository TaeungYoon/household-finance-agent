/**
 * 개발 전용 경로 (DEV_ROUTES=on일 때만, PC의 개발 서버에서만 사용).
 *
 * POST /dev/extract  { text? | imageBase64? + mediaType?, model?, today?, categories? }
 *   → 실제 Workers AI로 추출해 초안·모델·시간·시도 횟수를 돌려줌 (scripts/check-extraction.ts가 사용)
 */
import { DEFAULT_CATEGORIES } from "./core/categories.ts";
import { nowIn } from "./core/dates.ts";
import { Extractor } from "./core/extractor.ts";
import { LLMError } from "./core/llm/base.ts";
import { createLlms } from "./core/llm/factory.ts";
import type { AiRunner } from "./core/llm/workersAi.ts";

export interface DevEnv {
	AI: AiRunner;
	TIMEZONE: string;
	LLM_PROVIDER: string;
	LLM_MODEL: string;
	LLM_TEXT_MODEL: string;
}

interface ExtractBody {
	text?: string;
	imageBase64?: string;
	mediaType?: string;
	model?: string;
	textModel?: string;
	today?: string;
	categories?: string[];
}

export async function handleDev(request: Request, env: DevEnv): Promise<Response> {
	const url = new URL(request.url);
	if (url.pathname !== "/dev/extract" || request.method !== "POST") {
		return Response.json({ error: "알 수 없는 개발 경로" }, { status: 404 });
	}
	const body = (await request.json()) as ExtractBody;
	const [llm, textLlm] = await createLlms({
		...env,
		LLM_MODEL: body.model || env.LLM_MODEL,
		LLM_TEXT_MODEL: body.textModel || body.model || env.LLM_TEXT_MODEL,
	});
	const extractor = new Extractor(llm, { textLlm });
	const today = body.today || nowIn(env.TIMEZONE).date;
	const categories = body.categories?.length ? body.categories : [...DEFAULT_CATEGORIES];
	try {
		const result = body.imageBase64
			? await extractor.extract({
					today,
					categories,
					image: {
						data: Uint8Array.from(atob(body.imageBase64), (c) => c.charCodeAt(0)),
						mediaType: body.mediaType || "image/jpeg",
					},
				})
			: await extractor.extract({ today, categories, text: body.text ?? "" });
		return Response.json(result);
	} catch (error) {
		const status = error instanceof LLMError ? 502 : 500;
		return Response.json(
			{ error: `${(error as Error).name}: ${(error as Error).message}` },
			{ status },
		);
	}
}
