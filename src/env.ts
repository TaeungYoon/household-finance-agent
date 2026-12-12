/** Worker 환경 변수·연결 (cloudflare.config.ts와 짝을 이룹니다) */
import type { ChatRoom } from "./chat/ChatRoom.ts";
import type { AiRunner } from "./core/llm/workersAi.ts";

export interface Env {
	/** "staging"(시험용, G1) 또는 "production" */
	STAGE?: string;
	TIMEZONE: string;
	/** 새 가계부를 만들 수 있는 사람(베타 명단, G2-2). 비어 있으면 누구나 */
	ALLOWED_USERS?: string;
	/** 운영자 (/report·/inbox·/announce, 오류 알림, G6-3부터 비밀값). 비면 운영자 없음 */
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
	/** 비상 스위치 (G3): "on"이면 AI를 부르지 않고 안내만. 비밀값이라 배포 없이 바로 바꿀 수 있음 */
	SERVICE_PAUSED?: string;
	/** 모든 가구를 합친 하루 AI 호출 한도 (G3). 비우거나 0이면 없음 */
	AI_DAILY_LIMIT?: string;
	/** [새로 만들기]에서 사본을 만들 템플릿 시트 ID (G4, 비밀값). 비우면 빈 시트를 만들라고 안내 */
	TEMPLATE_SHEET_ID?: string;
	/** 운영자 연락처 (G6-1, 비밀값). 소개·개인정보 처리방침·이용약관 페이지에 보임. 비우면 /feedback 안내 */
	OPERATOR_CONTACT?: string;
	/** 이 Worker의 공개 주소 (비밀값). 있으면 봇이 사용 안내(/guide) 버튼을 붙임. 비우면 버튼 없음 */
	PUBLIC_URL?: string;
}
