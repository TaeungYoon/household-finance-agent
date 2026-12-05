import { SELF } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import worker from "../src/index.ts";

it("Worker가 응답함", async () => {
	const response = await SELF.fetch("https://example.com/");
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("같이장부가 동작하고 있어요.");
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
