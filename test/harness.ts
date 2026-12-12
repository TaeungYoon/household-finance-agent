/** 대화 흐름 테스트 도구: 가짜 LLM + 가짜 시트 + 고정 시각 */
import { Agent, type AgentDeps, type ChatData, emptyChat } from "../src/core/agent.ts";
import { Extractor } from "../src/core/extractor.ts";
import type { LLMClient, LLMImage } from "../src/core/llm/base.ts";
import { FakeLLM, loadSampleExpectations } from "./fakeLlm.ts";
import { LEDGER_TAB } from "../src/core/sheets.ts";
import type { Reply } from "../src/core/types.ts";
import { MemoryHouseholdStore } from "../src/core/households.ts";
import { MemoryUsageLog } from "../src/core/usage.ts";
import { type Limits, MemoryQuotaStore } from "../src/core/quota.ts";
import { FakeSheetsApi } from "./fakeSheetsApi.ts";

export const SHEET_URL =
	"https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit";
export const SHEET_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
export const CHAT = "telegram:-100";
export const CHEOLSU = "telegram:111";
export const YEONGHUI = "telegram:222";
export const STRANGER = "telegram:999";
/** 2025-11-30 18:05 (서울) */
export const NOW = new Date("2025-11-30T09:05:00Z");

const texts = import.meta.glob<string>("../samples/*.txt", {
	eager: true,
	query: "?raw",
	import: "default",
});
const images = import.meta.glob<string>("../samples/*.png", {
	eager: true,
	query: "?inline",
	import: "default",
});
export const sample = (name: string) => texts[`../samples/${name}`];
export const photo = (name: string): LLMImage => ({
	data: Uint8Array.from(atob(images[`../samples/${name}`].split(",")[1]), (c) => c.charCodeAt(0)),
	mediaType: "image/png",
});

export class Harness {
	api = new FakeSheetsApi({ "일일 가계부": [["기존", "가계부"]] });
	usage = new MemoryUsageLog();
	households = new MemoryHouseholdStore();
	quota = new MemoryQuotaStore();
	data: ChatData = emptyChat();
	/** 지금 시각 (테스트에서 바꿔 시간이 흐른 것처럼) */
	at: Date = NOW;
	agent!: Agent;
	llm!: LLMClient;
	private id = 0;

	static async create(llm?: LLMClient): Promise<Harness> {
		const h = new Harness();
		h.llm = llm ?? new FakeLLM(await loadSampleExpectations());
		h.agent = h.makeAgent(h.llm);
		return h;
	}

	/** allowedUsers: 베타 명단 (비우면 누구나 새 가계부) */
	makeAgent(
		llm: LLMClient,
		allowedUsers: Record<string, string> = { [CHEOLSU]: "철수", [YEONGHUI]: "영희" },
		guard: { limits?: Partial<Limits>; paused?: boolean } = {},
		templateSheetId?: string,
		/** 그 밖의 의존성 (예: 받은 편지함·운영자 알림, G5-1) */
		extra: Partial<AgentDeps> = {},
	): Agent {
		return new Agent({
			allowedUsers,
			admins: [CHEOLSU],
			timezone: "Asia/Seoul",
			serviceEmail: "bot@example.iam.gserviceaccount.com",
			templateSheetId,
			extractor: new Extractor(llm),
			commentLlm: llm,
			sheetsApi: this.api,
			usage: this.usage,
			households: this.households,
			quota: this.quota,
			...guard,
			now: () => this.at,
			newId: () => `d${++this.id}`,
			...extra,
		});
	}

	async send(
		msg: {
			text?: string;
			image?: LLMImage;
			action?: string;
			command?: string;
			args?: string;
			userName?: string;
		},
		user = CHEOLSU,
	): Promise<Reply[]> {
		// 실제처럼 매번 저장했다가 다시 불러옴 (Durable Object 저장을 흉내)
		this.data = JSON.parse(JSON.stringify(this.data));
		return this.agent.handle({ chatKey: CHAT, userKey: user, group: true, ...msg }, this.data);
	}

	async say(
		msg:
			| string
			| {
					text?: string;
					image?: LLMImage;
					command?: string;
					args?: string;
					userName?: string;
					group?: boolean;
			  },
		user = CHEOLSU,
	): Promise<Reply> {
		const replies = await this.send(typeof msg === "string" ? { text: msg } : msg, user);
		if (replies.length !== 1) throw new Error(`답장 ${replies.length}개`);
		return replies[0];
	}

	async press(reply: Reply, labelStart: string, user = CHEOLSU): Promise<Reply> {
		const choice = reply.choices?.find((c) => c.label.startsWith(labelStart));
		if (!choice)
			throw new Error(
				`버튼 없음: ${labelStart} / ${reply.choices?.map((c) => c.label).join(", ")}`,
			);
		const replies = await this.send({ action: choice.action }, user);
		return replies[0];
	}

	async link(): Promise<void> {
		await this.press(await this.say({ command: "start" }), "✨");
		const done = await this.say(SHEET_URL);
		if (!done.text.includes("준비 완료")) throw new Error(done.text);
		// 부부 가구: 영희가 단톡방에서 말하고 철수가 [멤버로 추가]를 누른 상태 (G2-2)
		const ask = await this.say({ text: "안녕", userName: "영희" }, YEONGHUI);
		const added = await this.press(ask, "✅ 멤버로 추가");
		if (!added.text.includes("멤버가 됐어요")) throw new Error(added.text);
	}

	ledgerRows(): string[][] {
		return this.api.tab(LEDGER_TAB).grid.slice(1);
	}
}
