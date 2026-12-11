/** 온보딩: 가계부 시트 연결 (요구사항 FR-01~06, EX-07). `Agent`가 부릅니다. */
import type { ChatData } from "./chatData.ts";
import * as fmt from "./formatter.ts";
import { sheetFailure, type SheetsApi } from "./google.ts";
import { ensureTemplate, parseSheetId } from "./sheets.ts";
import type { Choice, Reply } from "./types.ts";

const ONBOARD_CHOICES: Choice[] = [
	{ label: "📄 있어요, 연결할게요", action: "onboard:have" },
	{ label: "✨ 없어요, 새로 만들래요", action: "onboard:new" },
];

/** 첫 인사와 "가계부가 있나요?" 질문 (/start, 시트가 없을 때) */
export function welcome(data: ChatData): Reply {
	data.awaitingSheetUrl = false;
	return { text: fmt.WELCOME, choices: ONBOARD_CHOICES };
}

/** /sheet: 연결된 시트 안내와 다시 연결 버튼 */
export function sheetInfo(data: ChatData): Reply {
	if (!data.link) return welcome(data);
	return {
		text: fmt.sheetInfoText(data.link.sheetId, data.link.ledgerTab),
		choices: [{ label: "🔄 다른 시트로 바꾸기", action: "onboard:relink" }],
	};
}

/** 버튼(있어요/없어요/다시 연결) → 공유 방법 안내 후 시트 주소 기다리기 */
export function startLinking(data: ChatData, newSheet: boolean, serviceEmail: string): Reply {
	data.awaitingSheetUrl = true;
	const preview = newSheet ? fmt.templatePreview() + "\n\n" : "";
	return { text: preview + fmt.shareSteps(serviceEmail, newSheet) };
}

/** 받은 시트 주소로 템플릿을 준비하고 연결합니다. 실패하면 안내하고 계속 기다립니다 (EX-07). */
export async function linkSheet(
	text: string | undefined,
	data: ChatData,
	who: { payer: string; stamp: string },
	api: SheetsApi,
	/** 이 시트를 연결할 수 없으면 안내 문구 (다른 가구의 시트, G2) */
	refuse?: (sheetId: string) => Promise<string | null>,
): Promise<Reply> {
	if (!text) return { text: fmt.ASK_SHEET_URL };
	try {
		const sheetId = parseSheetId(text);
		const refusal = await refuse?.(sheetId);
		if (refusal) return { text: refusal };
		const result = await ensureTemplate(api, sheetId);
		data.link = { sheetId, ledgerTab: result.ledgerTab, linkedBy: who.payer, linkedAt: who.stamp };
	} catch (error) {
		return { text: sheetFailure(error).message };
	}
	data.awaitingSheetUrl = false;
	return { text: fmt.linkedText(data.link.ledgerTab) };
}
