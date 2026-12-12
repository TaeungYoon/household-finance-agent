/**
 * 공개 페이지 (G6-1, FR-29·33): 빠른 시작·사용 안내·소개·개인정보 처리방침·이용약관.
 * 한국어는 /quickstart, /guide, /about, /privacy, /terms, 영어는 같은 이름 앞에 /en (예: /en/guide).
 * 내용은 src/pages/ko.ts·en.ts, 공통 틀은 layout.ts, 대화 예시는 chat.ts, 시행일은 dates.ts.
 * 운영자 연락처는 비밀값 OPERATOR_CONTACT (저장소에 넣지 않음). 비어 있으면 봇의 /feedback 안내.
 * 내용을 바꾸면 시행일도 바꾸고, 크게 바뀌면 봇 사용자에게 알림 (G6-2 /announce).
 */
import * as en from "./pages/en.ts";
import * as ko from "./pages/ko.ts";
import { contactHtml, type Lang, PAGE_NAMES, type PageName } from "./pages/layout.ts";

export { contactHtml } from "./pages/layout.ts";
export { PRIVACY_DATE, TERMS_DATE } from "./pages/dates.ts";

/** contact: 연락처 HTML, bot: 봇 아이디(사용 안내의 "텔레그램에서 열기" 링크, 모르면 없음) */
const PAGES: Record<Lang, Record<PageName, (contact: string, bot?: string) => string>> = {
	ko,
	en,
};

/** 주소 → 언어·페이지. 모르는 주소면 null */
function route(pathname: string): { lang: Lang; page: PageName } | null {
	const m = new RegExp(`^(/en)?/(${PAGE_NAMES.join("|")})/*$`).exec(pathname);
	return m ? { lang: m[1] ? "en" : "ko", page: m[2] as PageName } : null;
}

/** 공개 페이지 주소인지 (봇 아이디를 물어보기 전에 확인) */
export const isPagePath = (pathname: string) => route(pathname) != null;

/** 공개 페이지 주소면 HTML 응답, 아니면 null. botUsername은 텔레그램 getMe로 알아낸 봇 아이디 */
export function pageResponse(
	pathname: string,
	operatorContact: string | undefined,
	botUsername?: string,
): Response | null {
	const found = route(pathname);
	if (!found) return null;
	const bot = botUsername && /^\w{5,32}$/.test(botUsername) ? botUsername : undefined;
	const html = PAGES[found.lang][found.page](contactHtml(operatorContact, found.lang), bot);
	return new Response(html, {
		headers: {
			"content-type": "text/html; charset=utf-8",
			"content-language": found.lang,
			"cache-control": "public, max-age=300",
			"x-content-type-options": "nosniff",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
		},
	});
}
