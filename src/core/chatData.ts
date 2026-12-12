/**
 * 채팅방 하나의 저장 상태 (Durable Object 저장소에 그대로 저장됩니다, NFR-07).
 * 연결된 시트, 확인 대기 초안, 답을 기다리는 상태를 담습니다.
 */
import type { LedgerRecord } from "./ledger.ts";
import type { ExpenseDraft } from "./models.ts";
import type { DraftTrace } from "./usage.ts";

export interface ChatLink {
	sheetId: string;
	ledgerTab: string;
	linkedBy: string;
	linkedAt: string;
}

export interface PendingDraft {
	draftId: string;
	payer: string;
	draft: ExpenseDraft;
	categories: string[]; // 분류 버튼 번호 → 이름
	incomeCategories?: string[]; // 수입일 때 분류 버튼 (E2, 예전에 저장된 초안에는 없음 → 기본 수입 분류)
	duplicateChecked: boolean; // EX-06 질문에 "다른 결제예요"라고 답함
	cancelTarget: LedgerRecord | null; // EX-05 지울 수 있는 원래 결제 기록
	trace: DraftTrace | null; // 사용 기록용 (결제 내용 없음)
	/** 받은 문자의 가린 형식 (G5-1, [잘못 읽었어요]용). 원문은 저장하지 않음. 사진·잡담이면 없음 */
	masked?: string;
	createdAt?: number; // 만든 시각(ms). 오래된 초안 정리용 (예전에 저장된 초안에는 없음)
}

/** 지울 수 있는 기록 (F1): 기록 직후 [↩️ 방금 기록 취소] 또는 /delete 목록의 버튼 하나 */
export interface Removal {
	kind: "expense" | "income";
	record: LedgerRecord;
	createdAt: number;
}

/** [🙋 잘못 읽었어요]로 보낼 수 있는 가린 형식 하나 (G5-1). 7일 보관 */
export interface FormatReport {
	masked: string;
	note: string; // 어떤 문제였는지 (예: 못 알아들음, 고친 값: 금액)
	createdAt: number;
}

export interface ChatData {
	/** 저장 형식 버전 (G1). 형식을 바꾸면 CHAT_VERSION을 올리고 migrateChat()에 바꾸는 방법을 추가 */
	version: number;
	/** 시트 연결. G2부터 원본은 가구(households)이고 여기에는 처리할 때마다 복사해 둠
	 *  (G2 전에 저장된 채팅방은 이 값으로 가구를 만듦) */
	link: ChatLink | null;
	awaitingSheetUrl: boolean;
	awaitingCorrection: string | null; // 자유 수정 내용을 기다리는 초안 ID
	awaitingField: [string, "amount" | "date" | "category"] | null; // 답을 기다리는 초안 ID와 값
	drafts: Record<string, PendingDraft>;
	/** 삭제 버튼 ID → 지울 기록 (F1, 예전에 저장된 상태에는 없음) */
	removals?: Record<string, Removal>;
	/** [잘못 읽었어요] 버튼 ID → 가린 형식 (G5-1) */
	reports?: Record<string, FormatReport>;
	/** /feedback 다음 메시지를 의견으로 받음 (G5-1) */
	awaitingFeedback?: boolean;
	/** 가구 멤버 userKey → 이름 (G2). `link`와 함께 처리할 때마다 가구에서 새로 복사하는 값 */
	members?: Record<string, string>;
	/** 단톡방에서 멤버가 되려고 기다리는 사람 (G2-2). rejected면 다시 묻지 않음 */
	joinRequests?: Record<string, { name: string; rejected?: boolean }>;
	/** 베타 명단에 없는 사람에게 안내를 한 번 보냄 (G2-2) */
	closedNoticeSent?: boolean;
	/** 가구 저장소에 단톡방이라고 기록함 (주간 보고서 보낼 곳, G3-2b) */
	groupMarked?: boolean;
	/** 가구에 연결된 적이 있음 (G6-1). 그 가구가 지워졌으면 남은 시트 연결로 가구를 다시 만들지 않음 */
	inHousehold?: boolean;
	/** 연결된 가구 ID (G6-2 지표용). `link`처럼 처리할 때마다 가구에서 복사 */
	householdId?: string | null;
	/** 지표용 무작위 ID (G6-2). 채팅방 ID 대신 "시작" 단계에 씀 */
	funnelId?: string;
	/** 운영자가 /announce로 쓴 공지 (G6-2). [📢 보내기]를 기다림 */
	announceDraft?: { id: string; text: string };
	/** 보내는 중인 공지 (G6-2). 채팅방 알람이 몇 곳씩 나눠 보냄 */
	outbox?: Outbox;
}

/** 보내는 중인 공지: 받을 채팅방들과 다음 차례 */
export interface Outbox {
	text: string;
	chats: string[];
	next: number;
	failed: number;
	/** 다 보낸 뒤 결과를 알릴 채팅방 (운영자) */
	from: string;
}

/** 지금 저장 형식 버전. 1: 버전이 생긴 형식 (그 전 형식은 버전 없음 = 0) */
export const CHAT_VERSION = 1;

export const emptyChat = (): ChatData => ({
	version: CHAT_VERSION,
	link: null,
	awaitingSheetUrl: false,
	awaitingCorrection: null,
	awaitingField: null,
	drafts: {},
	removals: {},
});

/**
 * 저장소에서 읽은 채팅방 상태를 지금 형식으로 바꿉니다 (G1).
 * 예전 형식(버전 없음)에 없는 칸은 기본값으로 채우고, 이미 있는 값은 그대로 둡니다.
 * 없으면(처음 쓰는 채팅방) 빈 상태.
 */
export function migrateChat(stored: Partial<ChatData> | undefined): ChatData {
	if (!stored) return emptyChat();
	const data: ChatData = { ...emptyChat(), ...stored };
	// 0 → 1: 버전·삭제 버튼 칸 추가 (F1 전에 저장된 상태에는 removals가 없음)
	data.removals ??= {};
	data.version = CHAT_VERSION;
	return data;
}

/** 채팅방 상태를 처음처럼 비웁니다 (G6-1 /leave). 확인 대기 초안·삭제 버튼의 결제 내용도 지워짐 */
export function resetChat(data: ChatData): void {
	for (const key of Object.keys(data)) delete (data as unknown as Record<string, unknown>)[key];
	Object.assign(data, emptyChat());
}

/** 삭제 후보를 오래 남겨 두지 않음 (버튼이 쌓이지 않게) */
const MAX_REMOVALS = 30;

/** 확인 대기 초안을 남겨 두는 기간. 지나면 정리하고, 그 카드의 버튼은 "만료된 요청" (EX-10) */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 초안 하나를 지우고, 그 초안의 답을 기다리던 상태도 풉니다 */
export function dropDraft(data: ChatData, draftId: string): PendingDraft | undefined {
	const pending = data.drafts[draftId];
	delete data.drafts[draftId];
	if (data.awaitingCorrection === draftId) data.awaitingCorrection = null;
	if (data.awaitingField?.[0] === draftId) data.awaitingField = null;
	return pending;
}

/** 오래된 확인 대기 초안과 삭제 버튼을 지웁니다 (누르지 않고 둔 카드가 저장소에 쌓이지 않게) */
export function pruneDrafts(data: ChatData, nowMs: number): void {
	for (const [id, pending] of Object.entries(data.drafts)) {
		pending.createdAt ??= nowMs; // 예전에 저장된 초안은 지금부터 계산
		if (nowMs - pending.createdAt > DRAFT_TTL_MS) dropDraft(data, id);
	}
	const removals = Object.entries(data.removals ?? {})
		.filter(([, r]) => nowMs - r.createdAt <= DRAFT_TTL_MS)
		.sort(([, a], [, b]) => b.createdAt - a.createdAt)
		.slice(0, MAX_REMOVALS);
	data.removals = Object.fromEntries(removals);
	const reports = Object.entries(data.reports ?? {})
		.filter(([, r]) => nowMs - r.createdAt <= DRAFT_TTL_MS)
		.sort(([, a], [, b]) => b.createdAt - a.createdAt)
		.slice(0, MAX_REMOVALS);
	data.reports = Object.fromEntries(reports);
}

/** 삭제 버튼 하나를 만듭니다. 돌려준 ID를 버튼 action에 씀 */
export function addRemoval(data: ChatData, id: string, removal: Removal): string {
	(data.removals ??= {})[id] = removal;
	return id;
}
