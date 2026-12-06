/** Worker 환경 변수·연결 (cloudflare.config.ts와 짝을 이룹니다) */
import type { AiRunner } from "./core/llm/workersAi.ts";

export interface Env {
	TIMEZONE: string;
	ALLOWED_USERS?: string;
	AI: AiRunner;
	LLM_PROVIDER: string;
	LLM_MODEL: string;
	LLM_TEXT_MODEL: string;
	GOOGLE_SERVICE_ACCOUNT?: string;
	USAGE_DB: D1Database;
	CHAT_ROOM: DurableObjectNamespace;
	DEV_ROUTES?: string;
}
