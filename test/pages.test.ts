/** 공개 페이지 (G6-1): 소개·개인정보 처리방침·이용약관 */
import { describe, expect, it } from "vite-plus/test";
import { contactHtml, pageResponse } from "../src/pages.ts";

describe("공개 페이지", () => {
	it("/about, /privacy, /terms는 HTML, 다른 주소는 null", async () => {
		for (const path of ["/about", "/privacy", "/terms", "/privacy/"]) {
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

	it("연락처: 이메일은 메일 링크, 그 밖의 글자는 HTML을 막음", () => {
		expect(contactHtml("ops@example.com")).toContain('href="mailto:ops@example.com"');
		expect(contactHtml("<script>alert(1)</script>")).toContain("&lt;script&gt;");
		expect(contactHtml("  ")).toContain("/feedback");
	});
});
