/** Worker 환경 변수·연결 (cloudflare.config.ts와 짝을 이룹니다) */
import type { ChatRoom } from "./chat/ChatRoom.ts";
import type { AiRunner } from "./core/llm/workersAi.ts";

export interface Env {
	/** "staging"(시험용, G1) 또는 "production" */
	STAGE?: string;
	TIMEZONE: string;
	/** 새 가계부를 만들 수 있는 사람(베타 명단, G2-2). 비어 있으면 누구나 */
	ALLOWED_USERS?: string;
	/** 운영자 (/report). 없으면 ALLOWED_USERS의 사람들. 쓰려면 cloudflare.config.ts에 비밀값으로 선언 */
	ADMIN_USERS?: string;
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
