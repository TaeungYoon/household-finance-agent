/** 설정으로 Agent를 조립합니다. 모든 채팅방(Durable Object)이 같은 방법으로 만듭니다. */
import { isPaused, parseAdmins, parseAllowedUsers, parseLimit } from "./config.ts";
import { Agent } from "./core/agent.ts";
import { Extractor } from "./core/extractor.ts";
import { GoogleSheetsApi, parseServiceAccount } from "./core/google.ts";
import { createLlms } from "./core/llm/factory.ts";
import { D1HouseholdStore } from "./chat/households.ts";
import { D1QuotaStore } from "./chat/quota.ts";
import { D1UsageLog } from "./core/usage.ts";
import type { Env } from "./env.ts";
import { D1InboxStore } from "./chat/inbox.ts";
import { D1AlertStore } from "./chat/alerts.ts";
import { D1FunnelStore } from "./chat/metrics.ts";
import { Alerts } from "./core/alerts.ts";
import { TelegramApi, TelegramChannel } from "./telegram.ts";

/** 운영자에게 1:1 알림 (G5-1). 텔레그램 1:1 대화의 채팅방 ID = 사용자 ID */
function telegramNotify(token: string | undefined) {
	if (!token) return undefined;
	const channel = new TelegramChannel(new TelegramApi(token));
	return async (userKey: string, text: string) => {
		if (userKey.startsWith("telegram:")) await channel.send(userKey, { text });
	};
}

/** 봇 아이디 (초대 링크용). 텔레그램에 한 번 물어보고 기억함 */
let botUsername: Promise<string | undefined> | null = null;

function telegramInviteLink(token: string | undefined) {
	if (!token) return undefined;
	return async (code: string) => {
		botUsername ??= new TelegramApi(token)
			.getMe()
			.then((me) => me.username)
			.catch(() => {
				botUsername = null; // 다음에 다시 시도
				return undefined;
			});
		const name = await botUsername;
		return name ? `https://t.me/${name}?start=join_${code}` : `/start join_${code}`;
	};
}

/** 운영자 오류 알림 (G6-2). 같은 종류는 1시간에 한 번 (D1 `alerts`) */
export function buildAlerts(env: Env): Alerts {
	let admins: string[] = [];
	try {
		admins = parseAdmins(env.ADMIN_USERS, parseAllowedUsers(env.ALLOWED_USERS));
	} catch {
		// 설정이 잘못됐으면 알릴 사람을 모름 (실행 기록에만 남음)
	}
	return new Alerts({
		store: new D1AlertStore(env.USAGE_DB),
		notify: telegramNotify(env.TELEGRAM_BOT_TOKEN),
		admins,
		log: (message) => console.error(message),
	});
}

export async function buildAgent(env: Env): Promise<Agent> {
	const account = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT);
	const [llm, textLlm] = await createLlms(env);
	const allowedUsers = parseAllowedUsers(env.ALLOWED_USERS);
	const alerts = buildAlerts(env);
	const alert = (kind: string, detail?: string) => alerts.raise(kind, detail);
	return new Agent({
		allowedUsers,
		admins: parseAdmins(env.ADMIN_USERS, allowedUsers),
		alert,
		funnel: new D1FunnelStore(env.USAGE_DB),
		inviteLink: telegramInviteLink(env.TELEGRAM_BOT_TOKEN),
		households: new D1HouseholdStore(env.USAGE_DB),
		timezone: env.TIMEZONE,
		serviceEmail: account.client_email,
		templateSheetId: env.TEMPLATE_SHEET_ID?.trim() || undefined,
		extractor: new Extractor(llm, { textLlm }),
		commentLlm: textLlm,
		inbox: new D1InboxStore(env.USAGE_DB),
		notify: telegramNotify(env.TELEGRAM_BOT_TOKEN),
		forgetChats: async (chatKeys) => {
			await Promise.all(
				chatKeys.map((key) => env.CHAT_ROOM.get(env.CHAT_ROOM.idFromName(key)).forget()),
			);
		},
		sheetsApi: new GoogleSheetsApi(account, undefined, undefined, undefined, alert),
		usage: new D1UsageLog(env.USAGE_DB),
		quota: new D1QuotaStore(env.USAGE_DB),
		limits: { total: parseLimit(env.AI_DAILY_LIMIT, "AI_DAILY_LIMIT") },
		paused: isPaused(env.SERVICE_PAUSED),
		log: (message) => console.error(message),
	});
}
