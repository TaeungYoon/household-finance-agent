/**
 * 같이장부 Worker 입구 (요구사항 v2.0 §9.2).
 * - POST /telegram/webhook: 텔레그램 업데이트 → 비밀 토큰 확인 → 채팅방 Durable Object 줄에 넣고 바로 응답
 * - GET /guide, /about, /privacy, /terms (영어는 /en/…): 사용 안내·소개·처리방침·약관 (src/pages.ts)
 * - /dev/...: PC 개발 서버 전용 (DEV_ROUTES=on일 때만)
 * - 예약 실행(일요일 0시 UTC = 서울 9시): 등록된 채팅방마다 주간 보고서 (F2), 오래된 하루 한도 숫자 정리 (G3)
 */
import { ChatRoom } from "./chat/ChatRoom.ts";
import type { QueuedMessage } from "./chat/processor.ts";
import { ConfigError, parseAdmins, parseAllowedUsers, parseLimit } from "./config.ts";
import { handleDev } from "./dev.ts";
import type { Env } from "./env.ts";
import { D1QuotaStore } from "./chat/quota.ts";
import { nowIn } from "./core/dates.ts";
import { isPagePath, pageResponse } from "./pages.ts";
import { botIdOf, botUsernameOf, handleWebhook, TelegramApi } from "./telegram.ts";

export { ChatRoom };

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (request.method === "POST" && url.pathname === "/telegram/webhook") {
			if (!env.TELEGRAM_BOT_TOKEN) return new Response("not configured", { status: 503 });
			try {
				// 설정 확인만 (누가 쓸 수 있는지는 채팅방에서 정함, G2-2)
				parseAdmins(env.ADMIN_USERS);
				parseAllowedUsers(env.ALLOWED_USERS);
				parseLimit(env.AI_DAILY_LIMIT, "AI_DAILY_LIMIT");
			} catch (error) {
				if (!(error instanceof ConfigError)) throw error;
				// 설정이 잘못되면 오류(5xx)로 답하지 않음: 텔레그램이 같은 메시지를 계속 다시 보내기 때문.
				// 실행 기록에 남기고 메시지는 버림 (비밀값 고친 뒤 다시 보내면 됨)
				console.error(error.message);
				return new Response("ok");
			}
			return handleWebhook(request, {
				secret: env.TELEGRAM_WEBHOOK_SECRET,
				api: new TelegramApi(env.TELEGRAM_BOT_TOKEN),
				botId: botIdOf(env.TELEGRAM_BOT_TOKEN),
				enqueue: async (item: QueuedMessage) => {
					await env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName(item.chatKey)).receive(item);
				},
				log: (message) => console.log(message),
			});
		}
		if (request.method === "GET" && isPagePath(url.pathname)) {
			const bot = await botUsernameOf(env.TELEGRAM_BOT_TOKEN); // 사용 안내의 "텔레그램에서 열기" 링크
			const page = pageResponse(url.pathname, env.OPERATOR_CONTACT, bot);
			if (page) return page;
		}
		if (url.pathname.startsWith("/dev/")) {
			if (env.DEV_ROUTES !== "on") return new Response("Not found", { status: 404 });
			return handleDev(request, env);
		}
		const stage = env.STAGE === "staging" ? " (시험용)" : "";
		return new Response(`공동가계부가 동작하고 있어요.${stage}`, {
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	},
	async scheduled(_controller, env) {
		// 주간 보고서는 채팅방마다 스스로 알람으로 보냄 (G3-2b, ChatRoom.alarm)
		// 하루 한도 숫자는 8일 넘은 것부터 지움 (G3)
		const weekAgo = nowIn(env.TIMEZONE, new Date(Date.now() - 8 * 86_400_000)).date;
		await new D1QuotaStore(env.USAGE_DB)
			.prune(weekAgo)
			.catch((error: Error) => console.error(`한도 기록 정리 실패: ${error.name}`));
	},
} satisfies ExportedHandler<Env>;
