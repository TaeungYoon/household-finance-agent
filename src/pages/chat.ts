/**
 * 사용 안내의 대화 예시. 그림 대신 HTML로 그린 텔레그램 대화입니다.
 * 봇 말은 실제 봇 문구 함수(formatter)로 만들어, 봇 문구가 바뀌면 예시도 같이 바뀝니다.
 * 이름·가게는 예시(철수·영희, 행복분식)이고, 날짜는 고정이라 페이지가 매번 같습니다.
 * 봇은 한국어로만 답하므로 영어 페이지도 말풍선은 한국어 그대로 두고 아래에 영어 뜻을 붙입니다.
 */
import * as fmt from "../core/formatter.ts";
import { parseDraft, updateDraft } from "../core/models.ts";
import { ONBOARD_CHOICES } from "../core/onboarding.ts";
import { escapeHtml, type Lang } from "./layout.ts";

const TODAY = "2026-12-12";
const PAYER = "철수";

/** 말풍선 하나. me: 내가 보낸 것, tr: 영어 페이지에 붙일 뜻, kb: 봇 버튼 줄들, on: 누른 버튼 */
interface Bubble {
	me?: boolean;
	text: string;
	tr?: string;
	kb?: string[][];
	on?: string;
}
/** 버튼을 눌렀다는 표시 줄 */
interface Press {
	press: string;
}
type Line = Bubble | Press;

export interface ChatExample {
	caption: Record<Lang, string>;
	lines: Line[];
}

function render(example: ChatExample, lang: Lang): string {
	const rows = example.lines.map((line) => {
		if ("press" in line) {
			const label = escapeHtml(line.press);
			return `<p class="press">${lang === "en" ? `👆 Tap ${label}` : `👆 ${label} 누름`}</p>`;
		}
		const who = line.me ? "" : `<span class="who">${fmt.SERVICE_NAME}</span>`;
		const tr = lang === "en" && line.tr ? `<span class="tr">${escapeHtml(line.tr)}</span>` : "";
		const kb = line.kb
			? `<div class="kb">${line.kb
					.map(
						(row) =>
							`<div>${row
								.map((b) => `<span${b === line.on ? ' class="on"' : ""}>${escapeHtml(b)}</span>`)
								.join("")}</div>`,
					)
					.join("")}</div>`
			: "";
		return `<div class="msg${line.me ? " me" : ""}"><div class="bubble">${who}${escapeHtml(line.text)}${tr}${kb}</div></div>`;
	});
	return `<div class="chat" role="figure" aria-label="${escapeHtml(example.caption[lang])}"><p class="cap">${escapeHtml(example.caption[lang])}</p>${rows.join("")}</div>`;
}

export const chat = (example: ChatExample, lang: Lang) => render(example, lang);

// ── 예시 ─────────────────────────────────────────────────────────
/** 시작: /start → 첫 인사와 [새로 만들기] [쓰던 가계부 사용] */
export const START_EXAMPLE: ChatExample = {
	caption: { ko: "예시 · 처음 시작할 때", en: "Example · Getting started" },
	lines: [
		{ me: true, text: "/start" },
		{
			text: fmt.WELCOME,
			tr: "Hi! Send card texts or receipts and I'll add them to your Google Sheets budget after you confirm. Reads Korean cards and banks only. Create a new budget, or use one you already have?",
			kb: [ONBOARD_CHOICES.map((c) => c.label)],
			on: ONBOARD_CHOICES[0].label,
		},
	],
};

const CARD_SMS =
	"[Web발신]\n삼성1234승인 김*수\n12,500원 일시불\n12/12 12:30 행복분식\n누적523,000원";

const lunch = parseDraft({
	is_expense: true,
	date: TODAY,
	time: "12:30",
	merchant: "행복분식",
	amount: 12500,
	payment_method: "card",
	card_issuer: "삼성",
	card_last4: "1234",
	category: "외식",
	evidence: { amount: "12,500원 일시불", date: "12/12 12:30", merchant: "행복분식" },
});

const CARD_BUTTONS = ["✅ 기록", "✏️ 수정", "❌ 취소"];

/** 카드 문자 → 확인 카드 → [기록] → 기록 완료·오늘 합계 */
export const RECORD_EXAMPLE: ChatExample = {
	caption: { ko: "예시 · 카드 결제 문자 기록하기", en: "Example · Recording a card payment text" },
	lines: [
		{ me: true, text: CARD_SMS },
		{
			text: fmt.confirmCard(lunch, PAYER, TODAY),
			tr: "Record it like this? Date, payer, card, store, category (dining out), amount, and the words it read them from.",
			kb: [CARD_BUTTONS],
			on: CARD_BUTTONS[0],
		},
		{ press: CARD_BUTTONS[0] },
		{
			text: `${fmt.RECORDED}\n${fmt.dailyTotalText(
				{ day: TODAY, total: 20500, byPayer: { 철수: 12500, 영희: 8000 }, count: 2 },
				["철수", "영희"],
			)}`,
			tr: "Recorded. Today's spending: ₩20,500 (Cheolsu 12,500 / Younghee 8,000).",
			kb: [[fmt.UNDO_LABEL]],
		},
	],
};

/** [수정] → 고칠 내용 → 바뀐 확인 카드 */
export const EDIT_EXAMPLE: ChatExample = {
	caption: { ko: "예시 · 잘못 읽은 값 고치기", en: "Example · Fixing a value" },
	lines: [
		{ press: CARD_BUTTONS[1] },
		{
			text: fmt.ASK_CORRECTION,
			tr: "Tell me what to change, e.g. 'category is childcare', 'amount is 12,000', 'date is 11/29'.",
		},
		{ me: true, text: "분류는 장보기야", tr: "The category is groceries." },
		{
			text: fmt.confirmCard(updateDraft(lunch, { category: "장보기" }), PAYER, TODAY),
			tr: "The card again, now with the category changed to groceries.",
			kb: [CARD_BUTTONS],
		},
	],
};
