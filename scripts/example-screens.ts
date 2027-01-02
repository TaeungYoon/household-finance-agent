// @ts-nocheck — Node.js로 실행하는 개발용 스크립트 (Workers 타입 검사 대상 아님)
/**
 * 입력·결과 예시 그림 3장 (docs/examples/screens/*.png): 카드 문자 · 영수증 사진 · 한계 사례(월급 문장).
 * 설명은 docs/examples.md. 봇 말풍선은 실제 봇 문구 함수(formatter)로 그리므로, 봇 문구를 바꾸면 다시 만들면 됩니다.
 * 실제 텔레그램 화면이 아니라 그 모양을 따라 그린 예시 그림입니다 (이름·가게·카드 번호는 가짜).
 * 영수증 그림은 테스트 샘플 samples/receipt_happy_mart.png(가상 영수증)를 그대로 넣습니다.
 *
 * 사용: node --experimental-transform-types --no-warnings scripts/example-screens.ts
 * PC의 크롬으로 사진을 찍습니다. 크롬 위치가 다르면 CHROME 환경변수로 알려 주세요.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = new URL("..", import.meta.url).href.replace(/\/$/, "");
const out = fileURLToPath(new URL("../docs/examples/screens", import.meta.url));
mkdirSync(out, { recursive: true });
const fmt = await import(`${repo}/src/core/formatter.ts`);
const { parseDraft, updateDraft } = await import(`${repo}/src/core/models.ts`);
const { chat, RECORD_EXAMPLE } = await import(`${repo}/src/pages/chat.ts`);
const { GUIDE_CSS } = await import(`${repo}/src/pages/layout.ts`);

const BTN = ["✅ 기록", "✏️ 수정", "❌ 취소"];
const PAYERS = ["철수", "영희"];

const page = (n: string, title: string, sub: string, body: string, extra = "") => `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; }
body { margin:0; font-family: "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; background: linear-gradient(160deg,#eaf1ff,#f7f9ff 60%,#fff); }
.wrap { width: 420px; margin: 0 auto; padding: 22px 16px 26px; }
.head { text-align:center; margin-bottom: 14px; } .head .n { display:inline-block; padding: 0 12px; height:30px; line-height:30px; border-radius:15px; background:#2f6fed; color:#fff; font-weight:700; font-size: 14px; }
.head h1 { font-size: 22px; margin: 8px 0 4px; } .head p { margin:0; color:#555; font-size:14px; }
.phone { background:#fff; border-radius: 28px; padding: 14px 10px; box-shadow: 0 10px 30px rgba(20,40,90,.15); }
.bar { display:flex; align-items:center; gap:8px; padding: 2px 8px 10px; border-bottom:1px solid #eee; margin-bottom:6px; font-weight:700; }
.bar .av { width:30px; height:30px; border-radius:50%; background:#2f6fed; color:#fff; display:flex; align-items:center; justify-content:center; }
.bar small { display:block; font-weight:400; color:#888; font-size:11px; }
.chat { margin: 0 !important; } .chat .cap { display:none; }
.receipt { width: 220px; display:block; border-radius: 6px; border: 1px solid #ddd; }
.label { margin: 18px 4px 8px; font-weight: 700; font-size: 15px; } .label:first-of-type { margin-top: 0; }
.label small { display:block; font-weight:400; color:#666; font-size: 12px; margin-top: 2px; }
.label.bad { color: #c5221f; } .label.good { color: #188038; }
.note { background:#fff8e1; border:1px solid #f3d27a; border-radius: 12px; padding: 10px 12px; font-size: 13px; line-height: 1.5; margin-top: 12px; }
.foot { text-align:center; color:#777; font-size: 12px; margin-top: 12px; }
${GUIDE_CSS}
${extra}
</style><script>addEventListener("load",()=>{document.title=String(document.querySelector(".wrap").offsetHeight)})</script></head><body><div class="wrap"><div class="head"><span class="n">${n}</span><h1>${title}</h1><p>${sub}</p></div>${body}<p class="foot">공동가계부 · 텔레그램 가계부 봇</p></div></body></html>`;

const phone = (inner: string) => `<div class="phone"><div class="bar"><span class="av">💰</span><span>우리집 가계부<small>철수, 영희, ${fmt.SERVICE_NAME}</small></span></div>${inner}</div>`;

// 예시 1: 카드 결제 문자 (사용 안내 페이지의 대화 예시와 같은 것)
writeFileSync(
	`${out}/ex1-card.html`,
	page("예시 1", "카드 결제 문자 → 기록", "금액·날짜·가게는 규칙으로 읽고, AI는 분류만 골라요", phone(chat(RECORD_EXAMPLE, "ko"))),
);

// 예시 2: 영수증 사진 (테스트 샘플 receipt_happy_mart.png와 그 정답)
const RECEIPT_DAY = "2025-11-30";
const mart = parseDraft({
	is_expense: true, date: RECEIPT_DAY, time: "17:42", merchant: "행복마트", items: ["딸기 1팩", "우유 900ml"], amount: 7800,
	payment_method: "cash", category: "장보기",
	evidence: { amount: "합계 7,800", payment_method: "현금 7,800", merchant: "행복마트", date: "2025-11-30 17:42" },
});
const photo = readFileSync(new URL("../samples/receipt_happy_mart.png", import.meta.url)).toString("base64");
const receiptChat = chat({
	caption: { ko: "영수증", en: "" },
	lines: [
		{ me: true, text: "[[PHOTO]]" },
		{ text: fmt.READING_RECEIPT },
		{ text: fmt.confirmCard(mart, "철수", RECEIPT_DAY), kb: [BTN], on: BTN[0] },
		{ press: BTN[0] },
		{
			text: `${fmt.RECORDED}\n${fmt.dailyTotalText({ day: RECEIPT_DAY, total: 7800, byPayer: { 철수: 7800 }, count: 1 }, PAYERS)}`,
			kb: [[fmt.UNDO_LABEL]],
		},
	],
}, "ko").replace("[[PHOTO]]", `<img class="receipt" src="data:image/png;base64,${photo}" alt="영수증">`);
writeFileSync(
	`${out}/ex2-receipt.html`,
	page("예시 2", "영수증 사진 → 기록", "사진은 AI(Workers AI)가 가게·품목·금액·날짜를 모두 읽어요", phone(receiptChat)),
);

// 예시 3: 한계 사례 — 직접 쓴 수입 문장. 고치기 전(12/11 실제 AI 점검)과 지금
const TODAY = "2026-12-12";
const SALARY = "월급 380만원 들어왔어 🎉";
const salary = parseDraft({
	is_expense: true, kind: "income", date: null, amount: 3800000, payment_method: "unknown", category: "급여",
	evidence: { amount: "380만원" },
});
const salaryToday = updateDraft(salary, { date: TODAY, evidence: { ...salary.evidence, date: "오늘" } });
const before = chat({ caption: { ko: "고치기 전", en: "" }, lines: [{ me: true, text: SALARY }, { text: fmt.NOT_EXPENSE }] }, "ko");
const after = chat({
	caption: { ko: "지금", en: "" },
	lines: [
		{ me: true, text: SALARY },
		{ text: fmt.askField("date", salary, "철수", TODAY) },
		{ me: true, text: "오늘" },
		{ text: fmt.confirmCard(salaryToday, "철수", TODAY), kb: [BTN], on: BTN[0] },
		{ press: BTN[0] },
		{
			text: `${fmt.RECORDED_INCOME}\n${fmt.monthIncomeText({ day: TODAY.slice(0, 7), total: 3800000, byPayer: { 철수: 3800000 }, count: 1 }, PAYERS, TODAY)}`,
			kb: [[fmt.UNDO_LABEL]],
		},
	],
}, "ko");
const limitBody = `<p class="label bad">❌ 고치기 전 (12/11 실제 AI 점검)<small>AI가 "수입은 지출이 아니다"라고 보고 3번 모두 거절 → 기록하지 않고 안내만 (잘못된 기록은 없음)</small></p>
${phone(before)}
<p class="label good">✅ 지금 (수입+금액이면 기록 대상, 프롬프트 보강)<small>날짜는 추측하지 않고 물어본 뒤, 확인 카드 → 수입내역 탭에 기록</small></p>
${phone(after)}
<div class="note">🔁 이 문장은 테스트 샘플로 고정해 같은 실수가 다시 생기면 바로 알 수 있어요. 그래도 잘못 읽으면 [✏️ 수정]으로 말로 고치거나 [🙋 잘못 읽었어요]로 운영자에게 형식을 보낼 수 있어요.</div>`;
writeFileSync(
	`${out}/ex3-limit.html`,
	page("예시 3", "한계 사례: 직접 쓴 수입 문장", "AI가 잘못 판단해도 틀린 기록은 남기지 않아요", limitBody),
);

// 크롬으로 페이지 높이를 재고(제목에 적어 둠) 그 높이로 2배 해상도 사진을 찍음. HTML은 지움
const chrome = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profile = `${out}/.chrome-profile`;
for (const name of ["ex1-card", "ex2-receipt", "ex3-limit"]) {
	const width = 452;
	const url = `file:///${out.replaceAll("\\", "/")}/${name}.html`;
	const base = ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${profile}`];
	const dom = execFileSync(chrome, [...base, `--window-size=${width},1000`, "--dump-dom", url], { encoding: "utf-8" });
	const height = Number(/<title>(\d+)<\/title>/.exec(dom)?.[1] ?? 1200);
	execFileSync(chrome, [...base, "--force-device-scale-factor=2", `--window-size=${width},${height}`, `--screenshot=${out}/${name}.png`, url], { stdio: "ignore" });
	rmSync(`${out}/${name}.html`);
	console.log(`${name}.png (${width}×${height})`);
}
rmSync(profile, { recursive: true, force: true });
