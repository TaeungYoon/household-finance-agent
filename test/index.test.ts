import { SELF } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import worker from "../src/index.ts";

it("Worker가 응답함", async () => {
	const response = await SELF.fetch("https://example.com/");
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("공동가계부가 동작하고 있어요.");
});

it("개발 전용 경로는 DEV_ROUTES 값이 없는 배포본에서 막힘", async () => {
	const request = new Request("https://example.com/dev/extract", { method: "POST", body: "{}" });
	// 배포본에는 DEV_ROUTES 비밀값을 넣지 않음 (PC의 .dev.vars에만 있음)
	const env = { TIMEZONE: "Asia/Seoul" } as unknown as Parameters<typeof worker.fetch>[1];
	const response = await worker.fetch(
		request as unknown as Parameters<typeof worker.fetch>[0],
		env,
	);
	expect(response.status).toBe(404);
});

it("ALLOWED_USERS·ADMIN_USERS 설정이 잘못돼도 webhook은 200 (텔레그램이 같은 메시지를 계속 다시 보내지 않게)", async () => {
	const request = new Request("https://example.com/telegram/webhook", {
		method: "POST",
		headers: { "x-telegram-bot-api-secret-token": "s" },
		body: JSON.stringify({ update_id: 1 }),
	});
	const env = {
		TELEGRAM_BOT_TOKEN: "T",
		TELEGRAM_WEBHOOK_SECRET: "s",
		ALLOWED_USERS: "잘못된 형식",
		ADMIN_USERS: "123",
	} as unknown as Parameters<typeof worker.fetch>[1];
	const response = await worker.fetch(
		request as unknown as Parameters<typeof worker.fetch>[0],
		env,
	);
	expect(response.status).toBe(200);
});

it("공개 페이지: /privacy는 HTML, POST는 받지 않음 (G6-1)", async () => {
	const page = await SELF.fetch("https://example.com/privacy");
	expect(page.headers.get("content-type")).toContain("text/html");
	expect(await page.text()).toContain("개인정보 처리방침");
	const post = await SELF.fetch("https://example.com/privacy", { method: "POST" });
	expect(post.headers.get("content-type")).toContain("text/plain");
	await post.text();
});
