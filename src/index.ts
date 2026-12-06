/**
 * 같이장부 Worker 입구 (요구사항 v2.0 §9.2).
 * - POST /telegram/webhook: 텔레그램 업데이트 → 비밀 토큰 확인 → 채팅방 Durable Object 줄에 넣고 바로 응답
 * - /dev/...: PC 개발 서버 전용 (DEV_ROUTES=on일 때만)
 */
import { ChatRoom } from "./chat/ChatRoom.ts";
import type { QueuedMessage } from "./chat/processor.ts";
import { parseAllowedUsers } from "./config.ts";
import { handleDev } from "./dev.ts";
import type { Env } from "./env.ts";
import { handleWebhook, TelegramApi } from "./telegram.ts";

export { ChatRoom };

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (request.method === "POST" && url.pathname === "/telegram/webhook") {
			if (!env.TELEGRAM_BOT_TOKEN) return new Response("not configured", { status: 503 });
			return handleWebhook(request, {
				secret: env.TELEGRAM_WEBHOOK_SECRET,
				allowedUsers: parseAllowedUsers(env.ALLOWED_USERS),
				api: new TelegramApi(env.TELEGRAM_BOT_TOKEN),
				enqueue: async (item: QueuedMessage) => {
					const room = env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName(item.chatKey)) as unknown as {
						receive(item: QueuedMessage): Promise<void>;
					};
					await room.receive(item);
				},
				log: (message) => console.log(message),
			});
		}
		if (url.pathname.startsWith("/dev/")) {
			if (env.DEV_ROUTES !== "on") return new Response("Not found", { status: 404 });
			return handleDev(request, env);
		}
		return new Response("같이장부가 동작하고 있어요.", {
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	},
} satisfies ExportedHandler<Env>;
