/** 공개 페이지 (G6-1): 소개·개인정보 처리방침·이용약관·사용 안내 */
import { describe, expect, it } from "vite-plus/test";
import { guideUrlOf } from "../src/config.ts";
import * as fmt from "../src/core/formatter.ts";
import { contactHtml, pageResponse } from "../src/pages.ts";

describe("공개 페이지", () => {
	it("/about, /privacy, /terms, /guide는 HTML, 다른 주소는 null", async () => {
		for (const path of ["/about", "/privacy", "/terms", "/guide", "/quickstart", "/privacy/"]) {
			const res = pageResponse(path, "ops@example.com");
			expect(res?.headers.get("content-type")).toContain("text/html");
			expect(await res!.text()).toContain("ops@example.com");
		}
		expect(pageResponse("/", "x")).toBeNull();
		expect(pageResponse("/dev/extract", "x")).toBeNull();
	});

	it("개인정보 처리방침: 항목·국외 이전 회사·삭제 방법·연락처", async () => {
		const html = await pageResponse("/privacy", undefined)!.text();
		for (const word of ["Cloudflare", "Google", "Telegram", "/leave", "만 14세", "시행일"])
			expect(html).toContain(word);
		expect(html).toContain("/feedback"); // 연락처가 없으면 봇 안내
	});

	it("사용 안내: 시작·기록·지우기·같이 쓰기·시트·그만 쓰기, 봇과 같은 버튼 이름·한도, 모든 페이지 메뉴에 링크", async () => {
		const html = await pageResponse("/guide", undefined)!.text();
		for (const word of [
			"/start",
			"/delete",
			"/invite",
			"/name",
			"/sync",
			"/weekly",
			"/budget",
			"/leave",
			"/feedback",
			"출력설정",
			"{멤버1}",
		])
			expect(html).toContain(word);
		for (const label of [
			fmt.COPY_TEMPLATE_LABEL,
			fmt.COPY_EMAIL_LABEL,
			fmt.UNDO_LABEL,
			fmt.WRONG_READ_LABEL,
		])
			expect(html).toContain(label);
		expect(html).toContain("영수증 사진 30장, 글 100건"); // quota.ts DEFAULT_LIMITS
		expect(html).toContain("1,000자");
		expect(html).toContain("/feedback</code> 명령으로"); // 연락처가 없으면 봇 안내
		for (const path of ["/about", "/privacy", "/terms"])
			expect(await pageResponse(path, undefined)!.text()).toContain('href="/guide"');
	});

	it("영어 페이지: /en/…, 한국어 ↔ English 전환 링크, 처리방침·약관은 한국어가 원본", async () => {
		for (const page of ["quickstart", "guide", "about", "privacy", "terms"]) {
			const ko = pageResponse(`/${page}`, undefined)!;
			const en = pageResponse(`/en/${page}/`, "ops@example.com")!;
			expect(ko.headers.get("content-language")).toBe("ko");
			expect(en.headers.get("content-language")).toBe("en");
			const koHtml = await ko.text();
			const enHtml = await en.text();
			expect(koHtml).toContain('<html lang="ko">');
			expect(koHtml).toContain(`href="/en/${page}" hreflang="en">English`);
			expect(enHtml).toContain('<html lang="en">');
			expect(enHtml).toContain(`href="/${page}" hreflang="ko">한국어`);
			expect(enHtml).toContain("ops@example.com");
			expect(enHtml).toContain('href="/en/guide"'); // 영어 메뉴는 영어 페이지로
		}
		for (const page of ["privacy", "terms"])
			expect(await pageResponse(`/en/${page}`, undefined)!.text()).toContain("official");
		expect(pageResponse("/en", "x")).toBeNull();
		expect(pageResponse("/en/dev", "x")).toBeNull();
		expect(contactHtml(undefined, "en")).toContain("/feedback");
	});

	it("대화 예시: 실제 봇 문구로 그림 (영어 페이지는 한국어 말풍선 + 영어 뜻)", async () => {
		const ko = await pageResponse("/guide", undefined)!.text();
		for (const text of [
			fmt.SERVICE_NAME,
			"이렇게 기록할까요?",
			fmt.RECORDED,
			"행복분식",
			"오늘 총지출: 20,500원",
		])
			expect(ko).toContain(text);
		expect(ko).toContain("안녕하세요, 공동가계부예요"); // fmt.WELCOME
		expect(ko).not.toContain("Record it like this?");
		const en = await pageResponse("/en/guide", undefined)!.text();
		expect(en).toContain("이렇게 기록할까요?");
		expect(en).toContain("Record it like this?");
		expect(en).toContain("Tap ✅ 기록");
	});

	it("봇 열기: 봇 아이디를 알면 t.me 링크, 모르면 검색 안내 (빠른 시작·사용 안내, 한국어·영어)", async () => {
		for (const path of ["/quickstart", "/guide", "/en/quickstart", "/en/guide"]) {
			const html = await pageResponse(path, undefined, "my_test_bot")!.text();
			expect(html).toContain('href="https://t.me/my_test_bot"');
			expect(html).toContain("@my_test_bot");
			expect(html).toContain("START");
			const without = await pageResponse(path, undefined)!.text();
			expect(without).not.toContain("t.me/");
			expect(without).toContain("START");
		}
		const bad = await pageResponse("/guide", undefined, 'x"><script>')!.text();
		expect(bad).not.toContain("<script>"); // 이상한 아이디는 쓰지 않음
		expect(bad).not.toContain("t.me/");
	});

	it("준비하기(텔레그램·구글 계정)와 빠른 시작(필수만 + 사용 안내 링크)", async () => {
		const guide = await pageResponse("/guide", undefined)!.text();
		for (const text of ['id="ready"', "App Store", "Play 스토어", "Start Messaging", "구글 계정"])
			expect(guide).toContain(text);
		const quick = await pageResponse("/quickstart", undefined)!.text();
		for (const text of [
			"문자 붙여 넣으면",
			'href="#how"', // 봇 아이디를 모르면 시작 방법으로
			'id="how"',
			'href="/guide#ready"',
			'href="/guide"',
			fmt.COPY_TEMPLATE_LABEL,
			fmt.RECORDED,
			"/invite",
		])
			expect(quick).toContain(text);
		expect(quick.match(/<h1>/g)).toHaveLength(1); // 기본 제목 대신 큰 제목 하나
		const bodyOf = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "").length;
		expect(bodyOf(quick)).toBeLessThan(bodyOf(guide) / 2); // 간추린 페이지 (공통 CSS는 빼고 비교)
		const withBot = await pageResponse("/quickstart", undefined, "my_test_bot")!.text();
		expect(withBot.match(/class="cta" href="https:\/\/t\.me\/my_test_bot"/g)).toHaveLength(2); // 맨 위·맨 아래
		expect(withBot).not.toContain('href="#how"');
		const quickEn = await pageResponse("/en/quickstart", undefined)!.text();
		for (const text of ["Paste a text.", 'href="/en/guide"', 'href="/en/guide#ready"', "Korean"])
			expect(quickEn).toContain(text);
		expect(quickEn.match(/<h1>/g)).toHaveLength(1);
		for (const page of ["guide", "about", "privacy", "terms"])
			expect((await pageResponse(`/${page}`, undefined)!.text()).match(/<h1>/g)).toHaveLength(1);
		for (const html of [guide, quick]) expect(html).toContain('href="/quickstart">빠른 시작');
		// 베타 기간: 봇이 보여 주는 내 ID를 초대해 준 분께 보냄 (G7)
		for (const html of [guide, quick])
			for (const t of ["베타 기간", fmt.COPY_ID_LABEL]) expect(html).toContain(t);
		for (const t of ["During the beta", fmt.COPY_ID_LABEL]) expect(quickEn).toContain(t);
	});

	it("사용 안내 주소: https 공개 주소일 때만", () => {
		expect(guideUrlOf("https://bot.example.dev")).toBe("https://bot.example.dev/guide");
		expect(guideUrlOf(" https://bot.example.dev/ ")).toBe("https://bot.example.dev/guide");
		expect(guideUrlOf(" ")).toBeUndefined(); // 비밀값을 공백 한 칸으로 둔 경우
		expect(guideUrlOf(undefined)).toBeUndefined();
		expect(guideUrlOf("http://bot.example.dev")).toBeUndefined();
		expect(guideUrlOf("https://bot.example.dev/x y")).toBeUndefined();
	});

	it("연락처: 이메일은 메일 링크, 그 밖의 글자는 HTML을 막음", () => {
		expect(contactHtml("ops@example.com")).toContain('href="mailto:ops@example.com"');
		expect(contactHtml("<script>alert(1)</script>")).toContain("&lt;script&gt;");
		expect(contactHtml("  ")).toContain("/feedback");
	});
});
