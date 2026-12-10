/** 출력 가계부 반영 (D1, FR-22): 기록·삭제 뒤 자동 반영과 /sync 명령. `Agent`가 부릅니다. */
import * as fmt from "./formatter.ts";
import { SheetError, sheetFailure, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { OUTPUT_CONFIG_TAB, OutputSheet, type RecordKind } from "./output.ts";
import type { LedgerSheet } from "./sheets.ts";
import type { Reply } from "./types.ts";

/**
 * 기록·삭제 뒤 출력 탭을 다시 씁니다. 출력은 부가 기능이라 실패해도 기록은 그대로 두고,
 * 답장 끝에 붙일 안내 문구만 돌려줍니다 (성공하거나 출력설정이 없으면 빈 문자열).
 * changedDate: 기록·삭제한 결제 날짜. 월별 탭이면 그 달 탭만 다시 씁니다.
 * kind: records가 지출내역 기록인지 수입내역 기록인지 (E3). 다른 쪽은 sync가 읽습니다.
 */
export async function syncAfterChange(
	api: SheetsApi,
	ledger: LedgerSheet,
	records: LedgerRecord[] | undefined,
	changedDate: string,
	log?: (message: string) => void,
	kind: RecordKind = "expense",
): Promise<string> {
	const output = new OutputSheet(api, ledger.spreadsheetId, ledger);
	try {
		await output.sync({ [kind]: records, months: [changedDate.slice(0, 7)] });
		return "";
	} catch (error) {
		if (!(error instanceof SheetError)) log?.(`출력 반영 실패: ${String(error).slice(0, 200)}`);
		const why = error instanceof SheetError ? error.message : "알 수 없는 오류";
		return `\n${fmt.outputSyncFailed(output.tab, why, kind)}`;
	}
}

/** /sync: 출력 탭을 지출내역·수입내역 기준으로 다시 쓰고 결과를 알려 줍니다 */
export async function syncCommand(api: SheetsApi, ledger: LedgerSheet): Promise<Reply> {
	try {
		const output = new OutputSheet(api, ledger.spreadsheetId, ledger);
		const results = await output.sync();
		if (!results) return { text: fmt.outputNotConfigured(OUTPUT_CONFIG_TAB) };
		return { text: fmt.outputSynced(results, output.skippedIncome) };
	} catch (error) {
		return { text: `⚠️ ${sheetFailure(error).message}` };
	}
}
