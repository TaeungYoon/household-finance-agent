// 같이장부 Worker 입구. C5단계에서 텔레그램 webhook을 받도록 바뀝니다.
import { type DevEnv, handleDev } from "./dev.ts";

export { ChatRoom } from "./chat/ChatRoom.ts";

interface Env extends DevEnv {
	DEV_ROUTES: string;
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname.startsWith("/dev/")) {
			if (env.DEV_ROUTES !== "on") return new Response("Not found", { status: 404 });
			return handleDev(request, env);
		}
		return new Response("같이장부가 동작하고 있어요.", {
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	},
} satisfies ExportedHandler<Env>;
