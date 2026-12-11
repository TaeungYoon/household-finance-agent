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
	createdAt?: number; // 만든 시각(ms). 오래된 초안 정리용 (예전에 저장된 초안에는 없음)
}

/** 지울 수 있는 기록 (F1): 기록 직후 [↩️ 방금 기록 취소] 또는 /delete 목록의 버튼 하나 */
export interface Removal {
	kind: "expense" | "income";
	record: LedgerRecord;
	createdAt: number;
}

export interface ChatData {
	link: ChatLink | null;
	awaitingSheetUrl: boolean;
	awaitingCorrection: string | null; // 자유 수정 내용을 기다리는 초안 ID
	awaitingField: [string, "amount" | "date" | "category"] | null; // 답을 기다리는 초안 ID와 값
	drafts: Record<string, PendingDraft>;
	/** 삭제 버튼 ID → 지울 기록 (F1, 예전에 저장된 상태에는 없음) */
	removals?: Record<string, Removal>;
}

export const emptyChat = (): ChatData => ({
	link: null,
	awaitingSheetUrl: false,
	awaitingCorrection: null,
	awaitingField: null,
	drafts: {},
	removals: {},
});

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
}

/** 삭제 버튼 하나를 만듭니다. 돌려준 ID를 버튼 action에 씀 */
export function addRemoval(data: ChatData, id: string, removal: Removal): string {
	(data.removals ??= {})[id] = removal;
	return id;
}
