/**
 * 창구(텔레그램 등)와 core 사이의 공통 메시지 형식 (요구사항 NFR-03).
 * 어댑터는 창구의 메시지를 IncomingMessage로 바꿔 넘기고, Reply를 창구 화면(버튼 등)으로 그립니다.
 */
import type { LLMImage } from "./llm/base.ts";

export interface Choice {
	label: string;
	/** 눌렸을 때 IncomingMessage.action으로 되돌아오는 값 */
	action: string;
}

export interface IncomingMessage {
	chatKey: string; // "채널:채팅방ID" 예: telegram:-100123
	userKey: string; // "채널:사용자ID" 예: telegram:111 (ALLOWED_USERS와 같은 형식)
	text?: string;
	image?: LLMImage;
	action?: string; // 선택지를 눌렀을 때
	command?: string; // "start", "sheet", "report", "sync", "delete", "weekly" (텔레그램 /start → "start")
}

export interface Reply {
	text: string;
	choices?: Choice[];
}
