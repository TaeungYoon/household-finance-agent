/** 출력 가계부 반영 (D1, FR-22): 기록·삭제 뒤 자동 반영과 /sync 명령. `Agent`가 부릅니다. */
import type { BudgetValues } from "./budget.ts";
import * as fmt from "./formatter.ts";
import { SheetError, sheetFailure, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { OUTPUT_CONFIG_TAB, OutputSheet, type RecordKind } from "./output.ts";
import type { LedgerSheet } from "./sheets.ts";
import type { Reply } from "./types.ts";

/**
 * 기록·삭제 뒤: 바뀐 기록 탭을 다시 읽고(합계 안내용) 출력 탭을 다시 씁니다 (G3-2: 출력에 필요한 탭도
 * 같은 요청으로 읽음). 읽기가 실패하면 예외.
 * 출력은 부가 기능이라 실패해도 기록은 그대로 두고, 답장 끝에 붙일 안내 문구(note)만 돌려줍니다
 * (성공하거나 출력설정이 없으면 빈 문자열).
 * changedDate: 기록·삭제한 결제 날짜. 월별 탭이면 그 달 탭만 다시 씁니다.
 * budget: 예산 알림에 쓸 값 (B4). 같은 요청으로 읽어 요청 수는 늘지 않습니다.
 * kind: 바뀐 것이 지출내역인지 수입내역인지 (E3). records도 그 탭의 기록입니다.
 */
export async function readAndSync(
	api: SheetsApi,
	ledger: LedgerSheet,
	kind: RecordKind,
	changedDate: string,
	members: string[],
	log?: (message: string) => void,
	alert?: (kind: string, detail?: string) => Promise<void>,
): Promise<{ records: LedgerRecord[]; note: string; budget: BudgetValues }> {
	const output = new OutputSheet(api, ledger.spreadsheetId, ledger, members);
	const { records, sync, budget } = await output.readAfterChange(kind);
	if (!sync) return { records, note: "", budget };
	try {
		await sync([changedDate.slice(0, 7)]);
		return { records, note: "", budget };
	} catch (error) {
		if (!(error instanceof SheetError)) {
			log?.(`출력 반영 실패: ${String(error).slice(0, 200)}`);
			await alert?.("출력 반영 실패", String(error));
		}
		const why = error instanceof SheetError ? error.message : "알 수 없는 오류";
		return { records, note: `\n${fmt.outputSyncFailed(output.tab, why, kind)}`, budget };
	}
}

/** /sync: 출력 탭을 지출내역·수입내역 기준으로 다시 쓰고 결과를 알려 줍니다 */
export async function syncCommand(
	api: SheetsApi,
	ledger: LedgerSheet,
	members: string[],
): Promise<Reply> {
	try {
		const output = new OutputSheet(api, ledger.spreadsheetId, ledger, members);
		const results = await output.sync();
		if (!results) return { text: fmt.outputNotConfigured(OUTPUT_CONFIG_TAB) };
		return { text: fmt.outputSynced(results, output.skippedIncome) };
	} catch (error) {
		return { text: `⚠️ ${sheetFailure(error).message}` };
	}
}
