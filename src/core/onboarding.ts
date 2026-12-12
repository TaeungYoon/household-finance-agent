/** 온보딩: 가계부 시트 연결 (요구사항 FR-01~06, EX-07). `Agent`가 부릅니다. */
import type { ChatData } from "./chatData.ts";
import * as fmt from "./formatter.ts";
import { sheetFailure, type SheetsApi } from "./google.ts";
import { OUTPUT_CONFIG_TAB } from "./output.ts";
import { quote } from "./sheetRange.ts";
import { ensureTemplate, parseSheetId } from "./sheets.ts";
import type { Choice, LinkButton, Reply } from "./types.ts";

export const ONBOARD_CHOICES: Choice[] = [
	{ label: "✨ 새로 만들기", action: "onboard:new" },
	{ label: "📄 쓰던 가계부 사용", action: "onboard:have" },
];

/** 구글 시트 "사본 만들기" 링크 (G4). 누르면 내 드라이브에 템플릿 사본이 생김 */
export const templateCopyUrl = (sheetId: string) =>
	`https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/copy`;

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

/**
 * 버튼(새로 만들기/쓰던 가계부/다시 연결) → 공유 방법 안내 후 시트 주소 기다리기.
 * 새로 만들기: 템플릿이 있으면 [사본 만들기] 링크 버튼(G4), 없으면 빈 시트를 만들라고 안내.
 * 어느 쪽이든 서비스 계정 이메일 [복사] 버튼 (사본에는 공유 설정이 따라오지 않으므로 공유는 늘 필요).
 */
export function startLinking(
	data: ChatData,
	newSheet: boolean,
	serviceEmail: string,
	templateSheetId?: string,
): Reply {
	data.awaitingSheetUrl = true;
	const template = newSheet && templateSheetId ? templateSheetId : undefined;
	const links: LinkButton[] = [];
	if (template) links.push({ label: fmt.COPY_TEMPLATE_LABEL, url: templateCopyUrl(template) });
	links.push({ label: fmt.COPY_EMAIL_LABEL, copy: serviceEmail });
	const how = template ? "template" : newSheet ? "blank" : "existing";
	const preview = how === "blank" ? fmt.templatePreview() + "\n\n" : "";
	return { text: preview + fmt.shareSteps(serviceEmail, how), links };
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
		data.awaitingSheetUrl = false;
		const slots = result.existingTabs.includes(OUTPUT_CONFIG_TAB)
			? await memberSlots(api, sheetId)
			: [];
		return { text: fmt.linkedText(data.link.ledgerTab, slots) };
	} catch (error) {
		return { text: sheetFailure(error).message };
	}
}

/**
 * 출력설정 [사용자 대응]의 `{멤버N}` 줄 (템플릿 사본, G4): [번호, 출력 값] 목록.
 * 읽지 못하면 빈 목록 (연결은 그대로)
 */
async function memberSlots(api: SheetsApi, sheetId: string): Promise<[number, string][]> {
	try {
		const rows = await api.getValues(sheetId, `${quote(OUTPUT_CONFIG_TAB)}!A1:B`);
		return rows.flatMap(([a = "", b = ""]) => {
			const m = /^\{멤버(\d+)\}$/.exec(a.trim());
			return m && b.trim() ? [[Number(m[1]), b.trim()] as [number, string]] : [];
		});
	} catch {
		return [];
	}
}
