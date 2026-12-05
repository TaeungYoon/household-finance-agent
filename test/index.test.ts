import { SELF } from "cloudflare:test";
import { expect, it } from "vite-plus/test";

it("Worker가 응답함", async () => {
	const response = await SELF.fetch("https://example.com/");
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("같이장부가 동작하고 있어요.");
});
