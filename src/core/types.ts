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
	/** 창구에 보이는 이름 (텔레그램 이름). 새 멤버의 기본 이름 (G2-2) */
	userName?: string;
	/** 여러 사람이 있는 채팅방(단톡방)인지 (G2-2) */
	group?: boolean;
	text?: string;
	image?: LLMImage;
	action?: string; // 선택지를 눌렀을 때
	command?: string; // "start", "sheet", "report", "sync", "delete", "weekly", "budget", "invite", "name", "feedback", "inbox", "help", "leave", "announce" (텔레그램 /start → "start")
	/** 명령 뒤의 글자 (예: /name 영희 → "영희", 초대 링크의 /start join_코드 → "join_코드") */
	args?: string;
}

/** 눌러도 대화로 돌아오지 않는 버튼 (G4): 주소 열기(url) 또는 글자 복사(copy) 중 하나 */
export interface LinkButton {
	label: string;
	url?: string;
	copy?: string;
}

export interface Reply {
	text: string;
	choices?: Choice[];
	/** 선택지 위에 한 줄씩 보이는 링크·복사 버튼 (G4) */
	links?: LinkButton[];
}
