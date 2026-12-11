/** 설정으로 Agent를 조립합니다. 모든 채팅방(Durable Object)이 같은 방법으로 만듭니다. */
import { parseAllowedUsers } from "./config.ts";
import { Agent } from "./core/agent.ts";
import { Extractor } from "./core/extractor.ts";
import { GoogleSheetsApi, parseServiceAccount } from "./core/google.ts";
import { createLlms } from "./core/llm/factory.ts";
import { D1HouseholdStore } from "./chat/households.ts";
import { D1UsageLog } from "./core/usage.ts";
import type { Env } from "./env.ts";

export async function buildAgent(env: Env): Promise<Agent> {
	const account = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT);
	const [llm, textLlm] = await createLlms(env);
	return new Agent({
		allowedUsers: parseAllowedUsers(env.ALLOWED_USERS),
		households: new D1HouseholdStore(env.USAGE_DB),
		timezone: env.TIMEZONE,
		serviceEmail: account.client_email,
		extractor: new Extractor(llm, { textLlm }),
		commentLlm: textLlm,
		sheetsApi: new GoogleSheetsApi(account),
		usage: new D1UsageLog(env.USAGE_DB),
		log: (message) => console.error(message),
	});
}
