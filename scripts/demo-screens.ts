// @ts-nocheck — Node.js로 실행하는 개발용 스크립트 (Workers 타입 검사 대상 아님)
/**
 * 데모 스크린샷 4장 (docs/demo/screens/*.png): 카드 문자 · 영수증 · 구글 시트 · 잘못된 입력.
 * 봇 말풍선은 실제 봇 문구 함수(formatter)로 그리므로, 봇 문구를 바꾸면 다시 만들면 됩니다.
 * 실제 텔레그램·구글 시트 화면이 아니라 그 모양을 따라 그린 예시 그림입니다 (이름·가게·카드 번호는 가짜).
 *
 * 사용: node --experimental-transform-types --no-warnings scripts/demo-screens.ts
 * PC의 크롬으로 사진을 찍습니다. 크롬 위치가 다르면 CHROME 환경변수로 알려 주세요.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = new URL("..", import.meta.url).href.replace(/\/$/, "");
const out = fileURLToPath(new URL("../docs/demo/screens", import.meta.url));
mkdirSync(out, { recursive: true });
const fmt = await import(`${repo}/src/core/formatter.ts`);
const { parseDraft, updateDraft, ledgerRowFromDraft, ledgerRowValues, LEDGER_COLUMNS } = await import(`${repo}/src/core/models.ts`);
const { chat, RECORD_EXAMPLE } = await import(`${repo}/src/pages/chat.ts`);
const { GUIDE_CSS } = await import(`${repo}/src/pages/layout.ts`);

const TODAY = "2026-12-12";
const BTN = ["✅ 기록", "✏️ 수정", "❌ 취소"];

const lunch = parseDraft({
	is_expense: true, date: TODAY, time: "12:30", merchant: "행복분식", amount: 12500,
	payment_method: "card", card_issuer: "삼성", card_last4: "1234", category: "외식",
	evidence: { amount: "12,500원 일시불", date: "12/12 12:30", merchant: "행복분식" },
});
const cafe = parseDraft({
	is_expense: true, date: TODAY, time: "15:10", merchant: "카페 모카", items: ["아메리카노 2"], amount: 9000,
	payment_method: "card", card_issuer: "현대", card_last4: "5678", category: "외식",
	evidence: { amount: "합계 9,000", date: "2026-12-12 15:10", merchant: "카페 모카" },
});
const store = parseDraft({
	is_expense: true, date: TODAY, merchant: "동네마트", amount: null, payment_method: "card", category: "장보기",
	evidence: { amount: "", date: "오늘", merchant: "동네마트" },
});

const RECEIPT = `<div class="receipt"><b>카페 모카</b><span>2026-12-12 15:10</span><hr><p>아메리카노 ×2 <i>9,000</i></p><hr><p><b>합계</b> <i><b>9,000</b></i></p><span>현대카드 ****5678</span></div>`;

const page = (n: string, title: string, sub: string, body: string, extra = "") => `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; }
body { margin:0; font-family: "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; background: linear-gradient(160deg,#eaf1ff,#f7f9ff 60%,#fff); }
.wrap { width: 420px; margin: 0 auto; padding: 22px 16px 26px; }
.head { text-align:center; margin-bottom: 14px; } .head .n { display:inline-block; width:30px; height:30px; line-height:30px; border-radius:50%; background:#2f6fed; color:#fff; font-weight:700; }
.head h1 { font-size: 22px; margin: 8px 0 4px; } .head p { margin:0; color:#555; font-size:14px; }
.phone { background:#fff; border-radius: 28px; padding: 14px 10px; box-shadow: 0 10px 30px rgba(20,40,90,.15); }
.bar { display:flex; align-items:center; gap:8px; padding: 2px 8px 10px; border-bottom:1px solid #eee; margin-bottom:6px; font-weight:700; }
.bar .av { width:30px; height:30px; border-radius:50%; background:#2f6fed; color:#fff; display:flex; align-items:center; justify-content:center; }
.bar small { display:block; font-weight:400; color:#888; font-size:11px; }
.chat { margin: 0 !important; } .chat .cap { display:none; }
.receipt { width: 190px; background:#fff; color:#222; font-family: monospace; font-size: 12px; padding: 10px; border:1px dashed #bbb; border-radius:6px; text-align:center; white-space: normal; }
.receipt span { display:block; color:#666; font-size:11px; } .receipt p { display:flex; justify-content:space-between; margin:4px 0; } .receipt i { font-style:normal; } .receipt hr { border:0; border-top:1px dashed #bbb; }
.foot { text-align:center; color:#777; font-size: 12px; margin-top: 12px; }
${GUIDE_CSS}
${extra}
</style><script>addEventListener("load",()=>{document.title=String(document.querySelector(".wrap").offsetHeight)})</script></head><body><div class="wrap"><div class="head"><span class="n">${n}</span><h1>${title}</h1><p>${sub}</p></div>${body}<p class="foot">공동가계부 · 텔레그램 가계부 봇</p></div></body></html>`;

const phone = (inner: string) => `<div class="phone"><div class="bar"><span class="av">💰</span><span>우리집 가계부<small>철수, 영희, ${fmt.SERVICE_NAME}</small></span></div>${inner}</div>`;

// ① 카드 문자
writeFileSync(`${out}/1-card.html`, page("1", "카드 문자로 기록", "결제 문자를 붙여 넣고 ✅ 기록 한 번", phone(chat(RECORD_EXAMPLE, "ko"))));

// ② 영수증 사진
const receiptChat = chat({
	caption: { ko: "영수증", en: "" },
	lines: [
		{ me: true, text: "[[PHOTO]]" },
		{ text: fmt.READING_RECEIPT },
		{ text: fmt.confirmCard(cafe, "철수", TODAY), kb: [BTN], on: BTN[0] },
		{ press: BTN[0] },
		{
			text: `${fmt.RECORDED}\n${fmt.dailyTotalText({ day: TODAY, total: 29500, byPayer: { 철수: 21500, 영희: 8000 }, count: 3 }, ["철수", "영희"])}`,
			kb: [[fmt.UNDO_LABEL]],
		},
	],
}, "ko").replace("[[PHOTO]]", RECEIPT);
writeFileSync(`${out}/2-receipt.html`, page("2", "영수증 사진으로 기록", "사진을 보내면 가게·금액·날짜를 읽어요", phone(receiptChat)));

// ③ 구글 시트
const at = (t: string) => `${TODAY} ${t}`;
const rows = [
	ledgerRowFromDraft(parseDraft({ is_expense: true, date: "2026-12-11", merchant: "GS25", amount: 8000, payment_method: "card", card_issuer: "신한", card_last4: "4321", category: "간식", evidence: { amount: "8,000원", date: "12/11", merchant: "GS25" } }), { payer: "영희", enteredBy: "영희", enteredAt: "2026-12-11 19:02" }),
	ledgerRowFromDraft(lunch, { payer: "철수", enteredBy: "철수", enteredAt: at("12:31") }),
	ledgerRowFromDraft(cafe, { payer: "철수", enteredBy: "철수", enteredAt: at("15:12") }),
].map(ledgerRowValues);
const cols = LEDGER_COLUMNS.slice(0, 6);
const cell = (v: string | number) => (typeof v === "number" ? `<td class="num">${v.toLocaleString("en-US")}</td>` : `<td>${v}</td>`);
const sheet = `<div class="sheet"><div class="title">📗 부부공동가계부 <small>(데모 시트)</small></div>
<table><tr><th></th>${cols.map((_, i) => `<th class="col">${"ABCDEF"[i]}</th>`).join("")}</tr>
<tr><th>1</th>${cols.map((c) => `<td class="hd">${c}</td>`).join("")}</tr>
${rows.map((r, i) => `<tr class="${i ? "new" : ""}"><th>${i + 2}</th>${r.slice(0, 6).map(cell).join("")}</tr>`).join("")}
${[5, 6].map((n) => `<tr><th>${n}</th>${cols.map(() => "<td></td>").join("")}</tr>`).join("")}</table>
<div class="tabs"><span class="on">지출내역</span><span>2026-12</span><span>분류표</span><span>출력설정</span></div></div>
<p class="note2">🟩 방금 봇이 기록한 두 줄 · 월별 탭(2026-12)에도 자동 반영</p>`;
const sheetCss = `.sheet { background:#fff; border-radius:14px; box-shadow:0 10px 30px rgba(20,40,90,.15); overflow:hidden; }
.sheet .title { padding:10px 12px; font-weight:700; border-bottom:1px solid #e3e3e3; } .sheet small { color:#888; font-weight:400; }
.sheet table { border-collapse:collapse; width:100%; font-size:11px; table-layout:fixed; } .sheet th { background:#f3f3f3; color:#666; font-weight:400; border:1px solid #e0e0e0; width:20px; padding:3px; }
.sheet th.col { width:auto; } .sheet td { border:1px solid #e6e6e6; padding:5px 4px; height:16px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.sheet td.hd { font-weight:700; background:#fafafa; } .sheet td.num { text-align:right; } .sheet tr.new td { background:#e6f4ea; }
.sheet .tabs { display:flex; gap:2px; background:#f1f3f4; padding:6px; font-size:11px; } .sheet .tabs span { padding:4px 8px; border-radius:4px; color:#555; } .sheet .tabs .on { background:#fff; color:#188038; font-weight:700; }
.wrap { width: 640px !important; } .sheet table { font-size:12px; }
.note2 { text-align:center; font-size:13px; color:#333; margin:12px 0 0; }`;
writeFileSync(`${out}/3-sheet.html`, page("3", "구글 시트에 자동 기록", "확인한 내역이 내 가계부 시트에 한 줄씩 쌓여요", sheet, sheetCss));

// ④ 잘못된 입력
const wrongChat = chat({
	caption: { ko: "잘못된 입력", en: "" },
	lines: [
		{ me: true, text: "오늘 날씨 좋다 ☀️" },
		{ text: fmt.NOT_EXPENSE },
		{ me: true, text: "동네마트에서 장 봤어" },
		{ text: fmt.askField("amount", store, "철수", TODAY) },
		{ me: true, text: "32,000" },
		{ text: fmt.confirmCard(updateDraft(store, { amount: 32000, evidence: { ...store.evidence, amount: "32,000" } }), "철수", TODAY), kb: [BTN], on: BTN[1] },
		{ press: BTN[1] },
		{ text: fmt.ASK_CORRECTION },
		{ me: true, text: "금액은 23,000원" },
		{ text: fmt.confirmCard(updateDraft(store, { amount: 23000, evidence: { ...store.evidence, amount: "23,000원" } }), "철수", TODAY), kb: [BTN] },
	],
}, "ko");
writeFileSync(`${out}/4-wrong.html`, page("4", "잘못된 입력도 괜찮아요", "결제가 아니면 알려 주고, 빠진 값은 묻고, 틀리면 말로 고쳐요", phone(wrongChat)));
// 크롬으로 페이지 높이를 재고(제목에 적어 둠) 그 높이로 2배 해상도 사진을 찍음. HTML은 지움
const chrome = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profile = `${out}/.chrome-profile`;
for (const [name, width] of [["1-card", 452], ["2-receipt", 452], ["3-sheet", 672], ["4-wrong", 452]] as const) {
	const url = `file:///${out.replaceAll("\\", "/")}/${name}.html`;
	const base = ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${profile}`];
	const dom = execFileSync(chrome, [...base, `--window-size=${width},1000`, "--dump-dom", url], { encoding: "utf-8" });
	const height = Number(/<title>(\d+)<\/title>/.exec(dom)?.[1] ?? 1200);
	execFileSync(chrome, [...base, "--force-device-scale-factor=2", `--window-size=${width},${height}`, `--screenshot=${out}/${name}.png`, url], { stdio: "ignore" });
	rmSync(`${out}/${name}.html`);
	console.log(`${name}.png (${width}×${height})`);
}
rmSync(profile, { recursive: true, force: true });
