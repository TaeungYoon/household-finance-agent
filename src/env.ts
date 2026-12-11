/** Worker 환경 변수·연결 (cloudflare.config.ts와 짝을 이룹니다) */
import type { ChatRoom } from "./chat/ChatRoom.ts";
import type { AiRunner } from "./core/llm/workersAi.ts";

export interface Env {
	/** "staging"(시험용, G1) 또는 "production" */
	STAGE?: string;
	TIMEZONE: string;
	ALLOWED_USERS?: string;
	AI: AiRunner;
	LLM_PROVIDER: string;
	LLM_MODEL: string;
	LLM_TEXT_MODEL: string;
	GOOGLE_SERVICE_ACCOUNT?: string;
	USAGE_DB: D1Database;
	CHAT_ROOM: DurableObjectNamespace<ChatRoom>;
	TELEGRAM_BOT_TOKEN?: string;
	TELEGRAM_WEBHOOK_SECRET?: string;
	DEV_ROUTES?: string;
}
