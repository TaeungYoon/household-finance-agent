/** 공개 페이지 (G6-1): 소개·개인정보 처리방침·이용약관·사용 안내 */
import { describe, expect, it } from "vite-plus/test";
import { guideUrlOf } from "../src/config.ts";
import * as fmt from "../src/core/formatter.ts";
import { contactHtml, pageResponse } from "../src/pages.ts";

describe("공개 페이지", () => {
	it("/about, /privacy, /terms, /guide는 HTML, 다른 주소는 null", async () => {
		for (const path of ["/about", "/privacy", "/terms", "/guide", "/privacy/"]) {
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
