/**
 * 공개 페이지 공통 틀: 언어(한국어 /…, 영어 /en/…), 메뉴, 언어 전환, 안내용 작은 부품.
 * 스크립트·이미지 없이 HTML·CSS만 씁니다 (응답의 content-security-policy가 막음).
 */

export type Lang = "ko" | "en";

/** 페이지 이름 (주소의 마지막 부분) */
export type PageName = "quickstart" | "guide" | "about" | "privacy" | "terms";

/** 주소에 쓰는 페이지 이름들 (pages.ts의 주소 나누기) */
export const PAGE_NAMES: readonly PageName[] = ["quickstart", "guide", "about", "privacy", "terms"];

export const SERVICE: Record<Lang, string> = { ko: "공동가계부", en: "Joint Household Budget" };

const MENU: Record<Lang, [PageName, string][]> = {
	ko: [
		["quickstart", "빠른 시작"],
		["guide", "사용 안내"],
		["about", "소개"],
		["privacy", "개인정보 처리방침"],
		["terms", "이용약관"],
	],
	en: [
		["quickstart", "Quick start"],
		["guide", "User guide"],
		["about", "About"],
		["privacy", "Privacy"],
		["terms", "Terms"],
	],
};

/** 그 언어의 페이지 주소: ko → /guide, en → /en/guide */
export const pagePath = (lang: Lang, page: PageName) =>
	lang === "en" ? `/en/${page}` : `/${page}`;

export function escapeHtml(text: string): string {
	return text.replace(
		/[&<>"']/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
	);
}

/** 연락처 한 줄: 이메일이면 메일 링크, 그 밖의 글자는 그대로, 없으면 /feedback 안내 */
export function contactHtml(contact: string | undefined, lang: Lang = "ko"): string {
	const value = contact?.trim();
	const feedback =
		lang === "en" ? "send <code>/feedback</code> to the bot" : "봇의 <code>/feedback</code>";
	if (!value)
		return lang === "en"
			? "Send it to the bot with the <code>/feedback</code> command."
			: "봇에게 <code>/feedback</code> 명령으로 보내 주세요.";
	const or = lang === "en" ? " or " : " 또는 ";
	if (/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(value))
		return `<a href="mailto:${escapeHtml(value)}">${escapeHtml(value)}</a>${or}${feedback}`;
	return `${escapeHtml(value)}${or}${feedback}`;
}

const BASE_CSS = `
body { font-family: system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  max-width: 42rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; line-height: 1.7; color: #222; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
table { border-collapse: collapse; width: 100%; font-size: .95rem; }
th, td { border: 1px solid #ccc; padding: .4rem .5rem; text-align: left; vertical-align: top; }
nav { display: flex; flex-wrap: wrap; gap: .25rem 1rem; align-items: center; }
nav .lang { margin-left: auto; font-size: .9rem; }
code { background: #f2f2f2; padding: 0 .25rem; border-radius: 3px; }
.small { color: #666; font-size: .9rem; }`;

/** 페이지 한 장. extraCss: 그 페이지만 쓰는 모양 (사용 안내) */
export function layout(
	lang: Lang,
	page: PageName,
	title: string,
	body: string,
	extraCss = "",
	/** false면 기본 제목(<h1>)을 쓰지 않음: 빠른 시작이 자기 큰 제목을 씀 */
	showTitle = true,
): string {
	const other: Lang = lang === "ko" ? "en" : "ko";
	const menu = MENU[lang]
		.map(([p, label]) => `<a href="${pagePath(lang, p)}">${label}</a>`)
		.join("");
	const switcher = `<a class="lang" href="${pagePath(other, page)}" hreflang="${other}">${
		other === "en" ? "English" : "한국어"
	}</a>`;
	return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · ${SERVICE[lang]}</title>
<link rel="alternate" hreflang="${other}" href="${pagePath(other, page)}">
<style>${BASE_CSS}${extraCss}
</style>
</head>
<body>
<nav>${menu}${switcher}</nav>
${showTitle ? `<h1>${escapeHtml(title)}</h1>` : ""}
${body}
</body>
</html>`;
}

// ── 사용 안내용 부품 ─────────────────────────────────────────────
/** 봇의 버튼 이름: [✅ 기록]. en이면 뒤에 영어 뜻을 작게 붙임 (봇 화면은 한국어) */
export const btn = (label: string, meaning?: string) =>
	`<span class="btn">${escapeHtml(label)}</span>${meaning ? ` <span class="small">(${meaning})</span>` : ""}`;

/** 번호 단계 목록 */
export const steps = (items: string[]) =>
	`<ol class="steps">${items.map((s) => `<li>${s}</li>`).join("")}</ol>`;

/** 팁·주의 상자 */
export const note = (kind: "tip" | "warn", title: string, body: string) =>
	`<div class="note ${kind}"><b>${title}</b><p>${body}</p></div>`;

/** 자주 묻는 질문 한 개 (눌러서 펼침, 스크립트 없이 동작) */
export const faq = (q: string, a: string) =>
	`<details><summary>${q}</summary><p>${a}</p></details>`;

/** 사용 안내 전용 모양 (카드·번호 단계·버튼 표시·대화 예시) */
export const GUIDE_CSS = `
.lead { font-size: 1.05rem; color: #444; }
.open { display: inline-block; padding: .7rem 1.2rem; border-radius: 12px; background: #2f6fed; color: #fff;
  font-weight: 700; text-decoration: none; }
.quick { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: .75rem; margin: 1.25rem 0 .5rem; }
.card { background: #f5f6f8; border-radius: 14px; padding: .9rem 1rem; }
.card .num { display: inline-block; width: 1.6rem; height: 1.6rem; line-height: 1.6rem; text-align: center;
  border-radius: 50%; background: #2f6fed; color: #fff; font-weight: 700; font-size: .9rem; margin-bottom: .3rem; }
.card h3 { font-size: 1rem; margin: .1rem 0 .2rem; } .card p { margin: 0; font-size: .92rem; color: #555; }
.toc { display: flex; flex-wrap: wrap; gap: .4rem; margin: 1.25rem 0; padding: 0; list-style: none; }
.toc a { display: inline-block; padding: .3rem .75rem; border-radius: 999px; background: #eef2fb;
  color: #2f6fed; text-decoration: none; font-size: .9rem; }
section { border-top: 1px solid #e5e7eb; margin-top: 2rem; padding-top: .5rem; }
section > h2 { font-size: 1.3rem; } h3 { font-size: 1.05rem; margin: 1.25rem 0 .4rem; }
.steps { counter-reset: step; list-style: none; padding: 0; }
.steps li { counter-increment: step; position: relative; padding: 0 0 .9rem 2.4rem; }
.steps li::before { content: counter(step); position: absolute; left: 0; top: .05rem; width: 1.7rem; height: 1.7rem;
  line-height: 1.7rem; text-align: center; border-radius: 50%; background: #2f6fed; color: #fff; font-weight: 700; font-size: .9rem; }
.btn { display: inline-block; padding: 0 .45rem; border: 1px solid #c9d3e6; border-radius: 6px; background: #fff;
  font-size: .92em; white-space: nowrap; }
.note { border-radius: 12px; padding: .75rem 1rem; margin: 1rem 0; }
.note p { margin: .25rem 0 0; } .note.tip { background: #eef6ee; } .note.warn { background: #fff5e6; }
details { border: 1px solid #e5e7eb; border-radius: 10px; padding: .6rem .9rem; margin: .5rem 0; }
summary { cursor: pointer; font-weight: 600; } details p { margin: .5rem 0 0; }
td:first-child { white-space: nowrap; }
.chat { background: #e9eef3; border-radius: 16px; padding: 1rem .8rem; margin: 1rem 0; font-size: .93rem; }
.chat .cap { text-align: center; color: #667; font-size: .8rem; margin: 0 0 .6rem; }
.msg { display: flex; margin: .45rem 0; } .msg.me { justify-content: flex-end; }
.bubble { max-width: 85%; padding: .5rem .75rem; border-radius: 14px; background: #fff;
  white-space: pre-wrap; word-break: keep-all; box-shadow: 0 1px 1px rgba(0,0,0,.06); }
.msg.me .bubble { background: #d9f2c6; }
.msg .who { display: block; font-size: .75rem; font-weight: 700; color: #2f6fed; margin-bottom: .15rem; }
.kb { display: grid; gap: .3rem; margin-top: .35rem; }
.kb div { display: flex; gap: .3rem; }
.kb span { flex: 1; text-align: center; background: rgba(255,255,255,.75); border-radius: 8px;
  padding: .3rem .4rem; font-size: .85rem; color: #2f6fed; }
.kb span.on { outline: 2px solid #2f6fed; }
.tr { display: block; color: #667; font-size: .8rem; margin-top: .3rem; white-space: normal; }
.press { text-align: center; font-size: .78rem; color: #556; margin: .3rem 0; }
.hero { text-align: center; background: linear-gradient(160deg, #eaf1ff, #f7f9ff 60%, #fff);
  border-radius: 20px; padding: 2rem 1rem 1.5rem; margin: 1rem 0 1.5rem; }
.hero h1 { font-size: 2rem; line-height: 1.3; margin: 0 0 .6rem; word-break: keep-all; }
.hero .sub { color: #555; font-size: 1.05rem; margin: 0 0 1.25rem; word-break: keep-all; }
.cta { display: block; max-width: 22rem; margin: 0 auto; padding: .95rem 1rem; border-radius: 14px;
  background: #2f6fed; color: #fff; font-size: 1.1rem; font-weight: 700; text-decoration: none;
  box-shadow: 0 6px 16px rgba(47,111,237,.3); }
.cta.ghost { background: #fff; color: #2f6fed; border: 2px solid #2f6fed; box-shadow: none; }
.need { color: #667; font-size: .88rem; margin: .8rem 0 0; }
.closing { text-align: center; background: #f5f6f8; border-radius: 20px; padding: 1.5rem 1rem; margin-top: 2rem; }
.closing h2 { margin-top: 0; }
`;

/** 큰 시작 버튼 (빠른 시작). 봇 아이디를 알면 t.me 링크, 모르면 같은 페이지의 시작 방법(#how)으로 */
export const startButton = (bot: string | undefined, label: string, fallback: string) =>
	bot
		? `<a class="cta" href="https://t.me/${bot}">${label}</a>`
		: `<a class="cta ghost" href="#how">${fallback}</a>`;
