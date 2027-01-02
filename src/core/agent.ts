/**
 * 대화 흐름: 창구와 무관한 에이전트 본체 (요구사항 FR-01~21, EX-01~11).
 *
 * Agent.handle(메시지, 채팅방 데이터) → 답장 목록.
 * 채팅방 데이터(ChatData)는 호출하는 쪽(Durable Object)이 불러와 넘기고, 끝나면 저장합니다.
 * 그래서 확인 대기 초안과 답 대기 상태가 재시작해도 남습니다 (NFR-07).
 *
 * 흐름
 *   가구·멤버 확인 → (시트 미연결이면) 온보딩 → (비상 스위치·하루 한도, G3) → 추출
 *   → 빠진 값을 하나씩 묻기 (금액 → 날짜 → 분류, EX-02·EX-03)
 *   → 확인 카드 (날짜·금액 확인 안내 EX-04·EX-11, 승인취소는 처리 방법 선택 EX-05)
 *   → [기록] 누르면 중복 후보 확인 (EX-06) → 시트에 기록 → 오늘 총지출
 * 수입(E2): 입금 문자·"월급 380만원 들어왔어" → 같은 흐름 → `수입내역` 탭에 기록 → 그 달 수입 합계
 */
import { parseAmountAnswer, parseDateAnswer } from "./answers.ts";
import {
	addRemoval,
	type ChatData,
	dropDraft,
	type PendingDraft,
	pruneDrafts,
	type Removal,
} from "./chatData.ts";
import {
	budgetCommand,
	budgetCrossed,
	type BudgetSummary,
	type BudgetValues,
	readBudget,
} from "./budget.ts";
import { parseCardMessage } from "./cardParser.ts";
import { DEFAULT_INCOME_CATEGORIES, UNKNOWN_CATEGORY } from "./categories.ts";
import { nowIn } from "./dates.ts";
import { parseDepositMessage } from "./depositParser.ts";
import { type Extractor, normalize } from "./extractor.ts";
import * as fmt from "./formatter.ts";
import { SheetError, sheetFailure, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { LLMError, type LLMClient } from "./llm/base.ts";
import {
	DraftNotReady,
	type ExpenseDraft,
	ledgerRowFromDraft,
	parseDraft,
	updateDraft,
} from "./models.ts";
import { Feedback, type InboxStore, looksLikeMessage, maskFormat } from "./feedback.ts";
import type { HouseholdStore } from "./households.ts";
import { Membership } from "./members.ts";
import { type FunnelStore, funnelReport } from "./metrics.ts";
import { type AiKind, DEFAULT_LIMITS, type Limits, type QuotaStore, takeQuota } from "./quota.ts";
import { linkSheet, sheetInfo, startLinking, welcome } from "./onboarding.ts";
import { readAndSync, syncCommand } from "./outputSync.ts";
import { dailyTotalOf, ensureIncomeTab, INCOME_TAB, LedgerSheet, monthTotalOf } from "./sheets.ts";
import type { Choice, IncomingMessage, Reply } from "./types.ts";
import { buildReport, type DraftTrace, finishedEvent, type UsageLog } from "./usage.ts";
import { lastWeek, summarizeWeek, weeklyComment } from "./weekly.ts";

export type { ChatData, ChatLink, PendingDraft } from "./chatData.ts";
export { DRAFT_TTL_MS, emptyChat, migrateChat } from "./chatData.ts";

export interface AgentDeps {
	/** 새 가계부를 만들 수 있는 사람(베타 명단, G2-2) "telegram:111" → "철수"(이름은 없어도 됨). 비어 있으면 누구나 */
	allowedUsers: Record<string, string>;
	/** 운영자 (/report) */
	admins: string[];
	/** 가구(시트·멤버) 저장소 (G2) */
	households: HouseholdStore;
	/** 초대 코드 → 초대 링크 (G2-2) */
	inviteLink?: (code: string) => Promise<string>;
	timezone: string;
	serviceEmail: string;
	/** [새로 만들기]에서 사본을 만들 템플릿 시트 ID (G4). 없으면 빈 시트를 만들라고 안내 */
	templateSheetId?: string;
	/** 사용 안내 페이지 주소 (/guide). 있으면 /help·첫 인사에 [📖 사용 안내] 버튼 */
	guideUrl?: string;
	extractor: Extractor;
	sheetsApi: SheetsApi;
	usage: UsageLog;
	/** 하루 한도 세기 (G3) */
	quota: QuotaStore;
	/** 하루 한도 (없으면 DEFAULT_LIMITS) */
	limits?: Partial<Limits>;
	/** 비상 스위치 (G3): 켜면 AI를 부르지 않음. 버튼·명령은 그대로 */
	paused?: boolean;
	/** 주간 보고서 AI 한마디용 (F2). 없으면 한마디 없이 보냄 */
	commentLlm?: LLMClient;
	/** 운영자 받은 편지함: 가린 문자 형식·의견 (G5-1). 없으면 [잘못 읽었어요]·/feedback 안 됨 */
	inbox?: InboxStore;
	/** 운영자 1:1 알림 (G5-1, 창구가 정함) */
	notify?: (userKey: string, text: string) => Promise<void>;
	/** 지운 가구의 다른 채팅방 상태 비우기 (G6-1, 플랫폼이 정함). 확인 대기 카드의 결제 내용까지 지움 */
	forgetChats?: (chatKeys: string[]) => Promise<void>;
	/** 운영자 오류 알림 (G6-2, `Alerts.raise`). 같은 종류는 1시간에 한 번 */
	alert?: (kind: string, detail?: string) => Promise<void>;
	/** 공개 지표 (G6-2): 시작 → 연결 → 첫 기록 → 7일 뒤에도 기록 */
	funnel?: FunnelStore;
	now?: () => Date;
	newId?: () => string;
	/** 예상하지 못한 오류 기록 (결제 내용은 넣지 않음) */
	log?: (message: string) => void;
}

/** AI에 보낼 수 있는 글 길이 (G6-3) */
export const MAX_TEXT = 1000;

const ASK_ORDER = ["amount", "date", "category"] as const;

/** 수입 분류 (예전에 저장된 초안에는 없음 → 기본) */
const incomeOf = (p: PendingDraft) => p.incomeCategories ?? [...DEFAULT_INCOME_CATEGORIES];
/** 이 초안의 분류 버튼 목록: 지출이면 지출 분류, 수입이면 수입 분류 */
const choicesOf = (p: PendingDraft) => (p.draft.kind === "income" ? incomeOf(p) : p.categories);
/** 운영자에게 보낼 메모용 입력 종류 (G5-1) */
const sourceName = (p: PendingDraft) =>
	({ card_text: "카드 문자", deposit_text: "입금 문자", text: "그 밖의 글", receipt: "사진" })[
		p.trace?.source ?? "text"
	];
/** 사용자 수정 반영 뒤 정리 (지출·수입 분류표 기준) */
const tidy = (p: PendingDraft, d: ExpenseDraft) => normalize(d, p.categories, incomeOf(p));

export class Agent {
	private readonly now: () => Date;
	private readonly newId: () => string;
	private readonly members: Membership;
	private readonly limits: Limits;
	private readonly feedback: Feedback;

	constructor(private readonly deps: AgentDeps) {
		this.now = deps.now ?? (() => new Date());
		this.newId = deps.newId ?? (() => crypto.randomUUID().replace(/-/g, "").slice(0, 6));
		this.limits = { ...DEFAULT_LIMITS, ...deps.limits };
		this.members = new Membership({
			households: deps.households,
			betaUsers: deps.allowedUsers,
			inviteLink: deps.inviteLink,
			now: this.now,
			log: deps.log,
		});
		this.feedback = new Feedback({
			inbox: deps.inbox,
			notify: deps.notify,
			admins: deps.admins,
			now: () => this.clock(),
			newId: () => this.newId(),
			log: deps.log,
		});
	}

	private clock() {
		const at = this.now();
		return { ...nowIn(this.deps.timezone, at), ms: at.getTime() };
	}

	private sheet(data: ChatData): LedgerSheet {
		if (!data.link)
			throw new SheetError("가계부 시트가 연결되어 있지 않아요. /start 로 연결해 주세요");
		return new LedgerSheet(this.deps.sheetsApi, data.link.sheetId, data.link.ledgerTab);
	}

	/** `수입내역` 탭 (없으면 새로 만듦, E2) */
	private async incomeSheet(data: ChatData): Promise<LedgerSheet> {
		const id = this.sheet(data).spreadsheetId;
		await ensureIncomeTab(this.deps.sheetsApi, id);
		return new LedgerSheet(this.deps.sheetsApi, id, INCOME_TAB);
	}

	/**
	 * AI를 부르기 전 확인 (G3): 비상 스위치, 가구별·전체 하루 한도.
	 * 막히면 안내 문구 (사용 기록에는 결과만 남김), 써도 되면 null
	 */
	private async aiBlocked(
		chat: string,
		household: string,
		kind: AiKind,
		source: string,
	): Promise<string | null> {
		if (this.deps.paused) {
			await this.early(chat, "paused", source, 0, "");
			return fmt.PAUSED;
		}
		const r = await takeQuota(this.deps.quota, this.limits, household, this.clock().date, kind);
		if (r.ok) return null;
		await this.early(chat, "limited", source, 0, "");
		return r.reason === "total" ? fmt.SERVICE_BUSY : fmt.dailyLimitText(kind, this.limits[kind]);
	}

	/** 결제자 목록 (가구 멤버 이름, 오늘 총지출의 사람별 합계 등) */
	private payersOf(data: ChatData): string[] {
		return [...new Set(Object.values(data.members ?? {}))];
	}

	/** [📖 사용 안내] 링크 버튼 (/help·첫 인사). 주소가 없으면 아무것도 붙이지 않음 */
	private guideLinks(): Pick<Reply, "links"> {
		const url = this.deps.guideUrl;
		return url ? { links: [{ label: fmt.GUIDE_LABEL, url }] } : {};
	}

	/**
	 * 가구가 연결되지 않은 채팅방의 첫 안내: 내가 멤버인 가구를 여기서 쓰기 버튼 +
	 * (새 가계부를 만들 수 있으면) 시트 연결 안내. 둘 다 없으면 베타 안내 (명령이 아니면 한 번만)
	 */
	private async welcome(msg: IncomingMessage, data: ChatData): Promise<Reply[]> {
		const current = data.link ? `use:${(await this.deps.households.byChat(msg.chatKey))?.id}` : "";
		const use = (await this.members.useChoices(msg.userKey)).filter((c) => c.action !== current);
		if (this.members.canCreate(msg.userKey)) {
			const reply = welcome(data);
			return [{ ...reply, choices: [...use, ...(reply.choices ?? [])], ...this.guideLinks() }];
		}
		if (use.length) return [{ text: fmt.CHOOSE_HOUSEHOLD, choices: use }];
		if (msg.command !== "start" && data.closedNoticeSent) return [];
		data.closedNoticeSent = true;
		// 베타 명단에 넣을 때 쓰도록 ID만 남김 (이름·내용은 남기지 않음)
		this.deps.log?.(`베타 명단에 없는 사용자: ${msg.userKey} (넣으려면 ALLOWED_USERS에 추가)`);
		// 1:1 대화에서는 본인 ID와 복사 버튼을 보여 줌: 운영자에게 보내면 베타 명단에 넣음 (G7). 단톡방에는 안 보임
		if (msg.group) return [{ text: fmt.BETA_CLOSED }];
		return [
			{
				text: `${fmt.BETA_CLOSED}\n\n${fmt.betaIdText(msg.userKey)}`,
				links: [{ label: fmt.COPY_ID_LABEL, copy: msg.userKey }],
			},
		];
	}

	// ── 입구 ────────────────────────────────────────────────────
	async handle(msg: IncomingMessage, data: ChatData): Promise<Reply[]> {
		let h = await this.members.resolve(msg.chatKey, data, msg.userKey);
		pruneDrafts(data, this.now().getTime());
		if (h && msg.group && !data.groupMarked) {
			// 주간 보고서는 단톡방 먼저 (G3-2b). 채팅방마다 한 번만 기록
			await this.deps.households.markGroup(msg.chatKey);
			data.groupMarked = true;
		}
		const [kind = "", target = ""] = (msg.action ?? "").split(/:(.*)/s);

		// 초대 링크 (/start join_코드)
		if (msg.command === "start" && msg.args?.startsWith("join_"))
			return [await this.members.join(msg, h, data, msg.args.slice("join_".length))];
		// 나간 멤버의 1:1 대화(G6-1): 가구에서 떼고 처음처럼
		if (h && !msg.group && msg.userKey !== h.owner && !(msg.userKey in h.members)) {
			await this.members.detachStranger(msg, data);
			h = null;
		}
		// 가구가 있는 채팅방(단톡방)에서 멤버가 아닌 사람: owner에게 승인을 물음 (처리하지 않음)
		if (h && !(msg.userKey in h.members)) return this.members.stranger(msg, h, data);
		if (h && (kind === "joinok" || kind === "joinno"))
			return [await this.members.decide(msg, h, data, kind === "joinok", target)];
		if (kind === "use") return [await this.members.use(msg, data, target)];
		const payer = h?.members[msg.userKey] ?? this.members.newcomerName(msg);

		if (msg.command === "start" && !data.funnelId) {
			data.funnelId = crypto.randomUUID();
			await this.metric((f) => f.mark(data.funnelId!, "start", this.clock().date));
		}
		if (msg.command === "report")
			return [
				this.deps.admins.includes(msg.userKey) ? await this.report() : { text: fmt.ADMIN_ONLY },
			];
		// 운영자 공지 (G6-2)
		if (msg.command === "announce") return [await this.announceAsk(msg, data)];
		if (kind === "ann") return [await this.announceSend(msg, data, target)];
		// 도움말 (G5-2): 가계부 연결 전에도 됨
		if (msg.command === "help")
			return [
				{
					text: fmt.HELP,
					choices: [{ label: fmt.HELP_MORE_LABEL, action: "help:more" }],
					...this.guideLinks(),
				},
			];
		if (kind === "help") return [{ text: fmt.helpMore(this.deps.admins.includes(msg.userKey)) }];
		// 운영자에게 보내기 (G5-1): 가계부 연결 전에도 됨
		if (msg.command && msg.command !== "feedback") data.awaitingFeedback = false;
		if (msg.command === "inbox") return [await this.feedback.list(msg.userKey)];
		if (msg.command === "feedback") return [await this.feedback.command(msg, payer, data)];
		if (kind === "fb" || kind === "fbok" || kind === "fbno") {
			if (kind === "fbno") data.awaitingFeedback = false;
			return [await this.feedback.onAction(kind, target, data)];
		}
		if (data.awaitingFeedback && msg.text && !msg.action)
			return [await this.feedback.opinion(msg.text, payer, data)];
		// 그만 쓰기 (G6-1): 시트 연결이 끊긴 가구도 지울 수 있게 연결 확인 전에
		if (msg.command === "leave")
			return [h ? this.members.leaveQuestion(msg, h) : { text: fmt.NOTHING_TO_LEAVE }];
		if (kind === "leave" || kind === "quit") return [await this.leave(msg, h, data, kind, target)];
		if (!h || !data.link) {
			// 가구가 없는 채팅방: 연결 안내·시트 주소 받기만
			if (kind === "onboard") {
				if (!this.members.canCreate(msg.userKey)) return this.welcome(msg, data);
				return [await this.onAction(msg, payer, data)];
			}
			if (data.awaitingSheetUrl && !msg.command && this.members.canCreate(msg.userKey))
				return [await this.linkSheet(msg, payer, h, data)];
			return this.welcome(msg, data);
		}

		if (msg.command === "start") return this.welcome(msg, data);
		if (msg.command === "sheet") return [sheetInfo(data)];
		if (msg.command === "sync")
			return [await syncCommand(this.deps.sheetsApi, this.sheet(data), this.payersOf(data))];
		if (msg.command === "delete") return [await this.removalList(data)];
		if (msg.command === "weekly")
			return [(await this.weeklyReport(msg.chatKey, data))?.reply ?? welcome(data)];
		if (msg.command === "budget")
			return [await budgetCommand(this.deps.sheetsApi, this.sheet(data), this.clock().date)];
		if (msg.command === "invite") return [await this.members.invite(msg, h)];
		if (msg.command === "name") return [await this.members.rename(msg, h, data)];
		if (kind === "onboard" && msg.userKey !== h.owner) return [{ text: fmt.OWNER_ONLY }]; // 다른 시트로 바꾸기
		if (msg.action) return [await this.onAction(msg, payer, data)];
		if (data.awaitingSheetUrl) return [await this.linkSheet(msg, payer, h, data)];

		// 너무 긴 글은 AI에 보내지 않음 (비용 보호, G6-3). 결제 문자·영수증 설명은 훨씬 짧음
		if (msg.text && msg.text.length > MAX_TEXT) return [{ text: fmt.TOO_LONG }];
		const today = this.clock().date;
		const isNewExpense =
			msg.image != null ||
			(msg.text != null &&
				(parseCardMessage(msg.text, today) != null ||
					parseDepositMessage(msg.text, today) != null));
		if (!isNewExpense && msg.text) {
			if (data.awaitingField) return [await this.answerField(msg, h.id, data)];
			if (data.awaitingCorrection) return [await this.correct(msg, h.id, data)];
		}
		data.awaitingField = null; // 답을 기다리는 중에 새 결제 문자·사진이 오면 새 지출로 처리
		data.awaitingCorrection = null;
		return [await this.extract(msg, h.id, payer, data)];
	}

	/**
	 * [🗑 가계부 지우기]/[👋 나가기] (G6-1). 만든 사람이면 가구를 지운 뒤 사용 기록에서 채팅방을 지우고
	 * 다른 채팅방 상태도 비움. 구글 시트는 지우지 않고, 공유는 직접 끊도록 안내
	 */
	private async leave(
		msg: IncomingMessage,
		h: Awaited<ReturnType<Membership["resolve"]>>,
		data: ChatData,
		kind: "leave" | "quit",
		target: string,
	): Promise<Reply> {
		if (target === "no") return { text: fmt.LEAVE_KEPT };
		if (!h || target !== h.id) return { text: fmt.EXPIRED };
		const owner = msg.userKey === h.owner;
		if (kind === "leave" && !owner) return { text: fmt.OWNER_ONLY };
		if (kind === "quit" && owner) return { text: fmt.EXPIRED };
		const ownerLabel = h.members[h.owner] || "가계부를 만든 분";
		const chats = await this.members.leave(msg, h, data);
		this.deps.log?.(owner ? "가구를 지움" : "멤버가 가구에서 나감");
		if (!owner) return { text: fmt.leftText(ownerLabel) };
		await this.deps.usage.forget(chats);
		const others = chats.filter((chat) => chat !== msg.chatKey);
		if (others.length && this.deps.forgetChats)
			await this.deps.forgetChats(others).catch((error: Error) => {
				// 남은 채팅방은 다음 처리 때 연결을 비움 (ChatData.inHousehold)
				this.deps.log?.(`다른 채팅방 상태 비우기 실패: ${error.name}`);
				return this.deps.alert?.("다른 채팅방 상태 비우기 실패", error.name);
			});
		return { text: fmt.householdDeletedText(this.deps.serviceEmail) };
	}

	/** 시트 주소를 받아 연결하고 가구에 저장 (FR-02~04, G2) */
	private async linkSheet(
		msg: IncomingMessage,
		payer: string,
		h: Awaited<ReturnType<Membership["resolve"]>>,
		data: ChatData,
	): Promise<Reply> {
		const reply = await linkSheet(
			msg.text,
			data,
			{ payer, stamp: this.clock().stamp },
			this.deps.sheetsApi,
			(sheetId) => this.members.sheetTaken(sheetId, h, msg.userKey),
		);
		if (!data.awaitingSheetUrl) {
			// 연결 성공
			await this.members.saveLink(msg, h, data);
			const id = data.householdId;
			if (id) await this.metric((f) => f.mark(id, "linked", this.clock().date));
		}
		return reply;
	}

	/**
	 * 주간 보고서 (F2): 지난 일~토 7일 지출 요약. 시트가 연결되지 않았으면 null.
	 * week: 보고한 주의 마지막 날(토). 같은 주를 두 번 보내지 않는 데 씀
	 */
	async weeklyReport(
		chatKey: string,
		data: ChatData,
	): Promise<{ reply: Reply; week: string } | null> {
		await this.members.resolve(chatKey, data);
		if (!data.link) return null;
		return this.buildWeekly(data);
	}

	/**
	 * 일요일 알람의 주간 보고서 (G3-2b). 가구당 한 곳(단톡방 먼저)에만 보냅니다.
	 * 시트가 없거나, 이 가구의 보고서 채팅방이 아니거나, lastSent(마지막으로 보낸 주)와 같은 주면 null.
	 * 시트를 읽기 전에 확인하므로 보내지 않는 채팅방은 시트 요청을 쓰지 않습니다.
	 */
	async scheduledWeeklyReport(
		chatKey: string,
		data: ChatData,
		lastSent?: string,
	): Promise<{ reply: Reply; week: string } | null> {
		if (lastWeek(this.clock().date).end === lastSent) return null; // 알람 재시도
		const h = await this.members.resolve(chatKey, data);
		if (!h || !data.link) return null;
		if ((await this.deps.households.reportChat(h.id)) !== chatKey) return null;
		return this.buildWeekly(data);
	}

	private async buildWeekly(data: ChatData): Promise<{ reply: Reply; week: string }> {
		const today = this.clock().date;
		const range = lastWeek(today);
		let records: LedgerRecord[];
		let budget: BudgetSummary | null;
		try {
			const read = await readBudget(this.deps.sheetsApi, this.sheet(data));
			records = read.records;
			budget = read.summarize(range.end, range.end); // 보고서와 같은 토요일까지 (B4)
		} catch (error) {
			return {
				reply: { text: `주간 보고서를 만들지 못했어요. ${sheetFailure(error).message}` },
				week: range.end,
			};
		}
		const summary = summarizeWeek(records, range);
		const comment =
			summary.count && this.deps.commentLlm && !this.deps.paused // 쉬는 중이면 AI 한마디 없이
				? await weeklyComment(this.deps.commentLlm, summary)
				: null;
		return {
			reply: { text: fmt.weeklyReportText(summary, today, comment, budget) },
			week: range.end,
		};
	}

	/** 처리 전에 먼저 보여 줄 문구 (FR-16, FR-21). busy: 앞의 입력을 처리 중인지 */
	progressText(msg: IncomingMessage, data: ChatData, busy: boolean): string | null {
		if (!data.members?.[msg.userKey]) return null; // 멤버가 아니면 아무것도 보내지 않음 (G2-2)
		if (!data.link || data.awaitingSheetUrl || msg.action || msg.command) return null;
		if (msg.image == null && msg.text == null) return null;
		if (busy) return fmt.QUEUED;
		if (msg.image != null) return fmt.READING_RECEIPT;
		return null;
	}

	/** 기록·삭제 뒤: 바뀐 탭을 다시 읽고(records) 출력 가계부에 반영 (D1, G3-2). 읽기 실패는 예외,
	 *  출력 실패는 기록은 그대로 두고 안내 문구(note)만. date: 기록·삭제한 결제 날짜 (월별 탭이면 그 달만, D2) */
	private afterChange(
		data: ChatData,
		kind: Removal["kind"],
		date: string,
	): Promise<{ records: LedgerRecord[]; note: string; budget: BudgetValues }> {
		return readAndSync(
			this.deps.sheetsApi,
			this.sheet(data),
			kind,
			date,
			this.payersOf(data),
			this.deps.log,
			this.deps.alert,
		);
	}

	private async report(): Promise<Reply> {
		const today = this.clock().date;
		let text = buildReport(await this.deps.usage.read(), today);
		if (this.deps.funnel) text += funnelReport(await this.deps.funnel.summary(today));
		return { text };
	}

	/** 지표 남기기 (G6-2). 실패해도 사용자 처리는 그대로 */
	private async metric(write: (funnel: FunnelStore) => Promise<void>): Promise<void> {
		if (!this.deps.funnel) return;
		await write(this.deps.funnel).catch((error: Error) => {
			this.deps.log?.(`지표 기록 실패: ${error.name}`);
		});
	}

	// ── 운영자 공지 (G6-2) ──────────────────────────────────────
	/** /announce 내용 → 미리보기와 [📢 N곳에 보내기] */
	private async announceAsk(msg: IncomingMessage, data: ChatData): Promise<Reply> {
		if (!this.deps.admins.includes(msg.userKey)) return { text: fmt.ADMIN_ONLY };
		const text = msg.args?.trim();
		if (!text) return { text: fmt.ANNOUNCE_USAGE };
		if (data.outbox) return { text: fmt.ANNOUNCE_BUSY };
		const count = (await this.deps.households.allReportChats()).length;
		const id = this.newId();
		data.announceDraft = { id, text };
		return {
			text: fmt.announcePreview(text, count),
			choices: [
				{ label: fmt.announceSendLabel(count), action: `ann:${id}` },
				{ label: "그만두기", action: "ann:no" },
			],
		};
	}

	/** [📢 보내기]: 받을 곳을 다시 모아 보낼 함에 넣음. 실제로 보내는 건 채팅방 알람 (몇 곳씩 나눠서) */
	private async announceSend(msg: IncomingMessage, data: ChatData, target: string): Promise<Reply> {
		if (!this.deps.admins.includes(msg.userKey)) return { text: fmt.ADMIN_ONLY };
		const draft = data.announceDraft;
		if (target === "no") {
			delete data.announceDraft;
			return { text: fmt.ANNOUNCE_KEPT };
		}
		if (!draft || draft.id !== target) return { text: fmt.EXPIRED };
		if (data.outbox) return { text: fmt.ANNOUNCE_BUSY };
		delete data.announceDraft;
		const chats = await this.deps.households.allReportChats();
		if (chats.length)
			data.outbox = {
				text: fmt.announcement(draft.text),
				chats,
				next: 0,
				failed: 0,
				from: msg.chatKey,
			};
		this.deps.log?.(`공지 보내기 시작: ${chats.length}곳`);
		return { text: fmt.announceStarted(chats.length) };
	}

	// ── 추출 ────────────────────────────────────────────────────
	private async extract(
		msg: IncomingMessage,
		household: string,
		payer: string,
		data: ChatData,
	): Promise<Reply> {
		if (msg.text == null && msg.image == null) return { text: fmt.NOT_EXPENSE };
		const blocked = await this.aiBlocked(
			msg.chatKey,
			household,
			msg.image ? "photo" : "text",
			msg.image ? "receipt" : "text",
		);
		if (blocked) return { text: blocked };
		const clock = this.clock();
		let categories: string[];
		let incomeCategories: string[];
		try {
			({ expense: categories, income: incomeCategories } = await this.sheet(data).categorySets());
		} catch (error) {
			return { text: sheetFailure(error).message };
		}
		let source: DraftTrace["source"] = msg.image ? "receipt" : "text";
		const startedAt = new Date(clock.ms).toISOString();
		let result;
		try {
			const input = { today: clock.date, categories, incomeCategories };
			result = msg.image
				? await this.deps.extractor.extract({ ...input, image: msg.image })
				: await this.deps.extractor.extract({ ...input, text: msg.text });
		} catch (error) {
			if (!(error instanceof LLMError)) throw error;
			await this.deps.alert?.("AI 읽기 실패", (error as Error).message);
			await this.early(msg.chatKey, "llm_failed", source, 0, "");
			return { text: fmt.LLM_FAILED }; // EX-08
		}
		// 규칙으로 읽은 카드·입금 문자만 card_text·deposit_text (금액 없는 글도 "규칙"으로 처리되지만 지출이 아니므로 text)
		if (source === "text" && result.model.startsWith("규칙") && result.draft.is_expense)
			source = result.draft.kind === "income" ? "deposit_text" : "card_text";
		const masked = looksLikeMessage(msg.text) ? maskFormat(msg.text) : undefined; // G5-1, 원문은 안 남김
		if (!result.draft.is_expense) {
			await this.early(msg.chatKey, "not_expense", source, result.elapsedSeconds, result.model);
			// EX-01. 숫자가 있는 글(문자처럼 보임)이면 [잘못 읽었어요]
			return { text: fmt.NOT_EXPENSE, choices: this.feedback.offer(data, masked, "못 알아들음") };
		}
		const pending: PendingDraft = {
			draftId: this.newId(),
			payer,
			draft: result.draft,
			categories,
			incomeCategories,
			duplicateChecked: false,
			cancelTarget: null,
			createdAt: clock.ms,
			trace: {
				source,
				model: result.model,
				extractSeconds: result.elapsedSeconds,
				startedAt,
				asked: [],
				touched: [],
				duplicateAsked: false,
				inputTokens: result.inputTokens,
				outputTokens: result.outputTokens,
			},
			masked,
		};
		data.drafts[pending.draftId] = pending;
		return this.nextStep(pending, data);
	}

	private async early(
		chat: string,
		outcome: string,
		source: string,
		seconds: number,
		model: string,
	) {
		const c = this.clock();
		await this.deps.usage.write({
			at: `${c.date}T${c.time}`,
			chat,
			outcome,
			source,
			model,
			extractSeconds: Math.round(seconds * 10) / 10,
			asked: [],
			touched: [],
			duplicateAsked: false,
		});
	}

	private async finish(data: ChatData, chat: string, draftId: string, outcome: string) {
		const pending = dropDraft(data, draftId);
		if (!pending) return;
		if (pending.trace) {
			const c = this.clock();
			await this.deps.usage.write(
				finishedEvent(chat, pending.trace, outcome, `${c.date}T${c.time}`, c.ms),
			);
		}
	}

	// ── 다음 할 일: 빠진 값 질문 → 확인 카드 ─────────────────────
	private async nextStep(pending: PendingDraft, data: ChatData): Promise<Reply> {
		const today = this.clock().date;
		const id = pending.draftId;
		const cancel: Choice = { label: "❌ 취소", action: `cancel:${id}` };

		if (pending.draft.transaction_type === "cancel") {
			// EX-05: 원래 결제 기록이 있으면 그 분류를 그대로 씀
			pending.cancelTarget = await this.findOriginal(pending, data);
			const t = pending.cancelTarget;
			if (
				t &&
				pending.draft.category === UNKNOWN_CATEGORY &&
				pending.categories.includes(t.category)
			) {
				pending.draft = tidy(pending, updateDraft(pending.draft, { category: t.category }));
			}
		}
		const draft = pending.draft;
		const missing = {
			amount: draft.amount == null,
			date: draft.date == null,
			category: draft.category === UNKNOWN_CATEGORY,
		};
		for (const field of ASK_ORDER) {
			if (!missing[field]) continue;
			data.awaitingField = [id, field];
			if (pending.trace && !pending.trace.asked.includes(field)) pending.trace.asked.push(field);
			const choices: Choice[] =
				field === "category"
					? choicesOf(pending).map((name, i) => ({ label: name, action: `cat:${id}:${i}` }))
					: [];
			return {
				text: fmt.askField(field, draft, pending.payer, today),
				choices: [...choices, cancel],
			};
		}
		if (data.awaitingField?.[0] === id) data.awaitingField = null;

		if (draft.transaction_type === "cancel") {
			const minus: Choice = {
				label: `➖ -${fmt.won(draft.amount!)}으로 기록`,
				action: `confirm:${id}`,
			};
			const keep: Choice = { label: "❌ 그냥 두기", action: `cancel:${id}` };
			const choices = pending.cancelTarget
				? [{ label: "🗑 원래 내역 삭제", action: `undo:${id}` }, minus, keep]
				: [minus, keep];
			return {
				text: fmt.cancelQuestion(draft, pending.payer, today, pending.cancelTarget),
				choices,
			};
		}
		const label = draft.date === today ? "✅ 기록" : `✅ ${fmt.shortDay(draft.date, today)}로 기록`; // EX-04
		return {
			text: fmt.confirmCard(draft, pending.payer, today),
			choices: [
				{ label, action: `confirm:${id}` },
				{ label: "✏️ 수정", action: `edit:${id}` },
				cancel,
			],
		};
	}

	/** 승인취소 문자의 원래 결제 기록: 같은 금액·같은 가맹점, 취소 날짜 이전 중 가장 최근 */
	private async findOriginal(pending: PendingDraft, data: ChatData): Promise<LedgerRecord | null> {
		const d = pending.draft;
		let records: LedgerRecord[];
		try {
			records = await this.sheet(data).records();
		} catch (error) {
			sheetFailure(error); // 원래 기록을 못 찾아도 마이너스 기록은 할 수 있음
			return null;
		}
		const merchant = (d.merchant ?? "").replace(/\s/g, "");
		const candidates = records.filter(
			(r) =>
				r.amount === d.amount &&
				merchant &&
				r.merchantItems.replace(/\s/g, "").includes(merchant) &&
				(d.date == null || r.date <= d.date),
		);
		candidates.sort((a, b) =>
			a.date === b.date ? a.rowNumber - b.rowNumber : a.date < b.date ? -1 : 1,
		);
		return candidates.at(-1) ?? null;
	}

	// ── 빠진 값 답 받기 (EX-02, EX-03) ─────────────────────────────
	private async answerField(
		msg: IncomingMessage,
		household: string,
		data: ChatData,
	): Promise<Reply> {
		const text = msg.text!;
		const [draftId, field] = data.awaitingField!;
		const pending = data.drafts[draftId];
		if (!pending) {
			data.awaitingField = null;
			return { text: fmt.EXPIRED };
		}
		const today = this.clock().date;
		const cancel = [{ label: "❌ 취소", action: `cancel:${draftId}` }];
		if (field === "amount") {
			const amount = parseAmountAnswer(text);
			if (amount == null) return { text: fmt.retryField("amount"), choices: cancel };
			return this.update(pending, data, { amount }, ["amount", `직접 입력: ${text.trim()}`]);
		}
		if (field === "date") {
			const date = parseDateAnswer(text, today);
			if (date == null) return { text: fmt.retryField("date"), choices: cancel };
			return this.update(pending, data, { date });
		}
		// 분류: 분류표 이름 그대로면 바로, 아니면 LLM에 물어봄 ("아이 실내화" → 육아, "월급" → 급여)
		if (choicesOf(pending).includes(text.trim()))
			return this.update(pending, data, { category: text.trim() });
		const blocked = await this.aiBlocked(msg.chatKey, household, "text", "text");
		if (blocked) return { text: blocked, choices: cancel }; // 분류 버튼은 그대로 쓸 수 있음
		data.awaitingField = null;
		let category: string;
		const what = pending.draft.kind === "income" ? "수입 내용" : "구매한 것";
		try {
			const result = await this.deps.extractor.revise(pending.draft, `${what}: ${text}`, {
				today,
				categories: pending.categories,
				incomeCategories: incomeOf(pending),
			});
			category = result.draft.category;
		} catch (error) {
			if (!(error instanceof LLMError)) throw error;
			await this.deps.alert?.("AI 읽기 실패", (error as Error).message);
			data.awaitingField = [draftId, field];
			return { text: fmt.LLM_FAILED };
		}
		if (category === UNKNOWN_CATEGORY) {
			const again = await this.nextStep(pending, data); // 다시 분류 버튼으로 묻기
			return { text: fmt.retryField("category") + "\n\n" + again.text, choices: again.choices };
		}
		return this.update(pending, data, { category });
	}

	private async update(
		pending: PendingDraft,
		data: ChatData,
		values: Partial<ExpenseDraft>,
		evidence?: [string, string],
	): Promise<Reply> {
		const keys = Object.keys(values);
		if (pending.trace) pending.trace.touched = [...new Set([...pending.trace.touched, ...keys])];
		const changes: Partial<ExpenseDraft> = {
			...values,
			missing_fields: pending.draft.missing_fields.filter((f) => !keys.includes(f)),
		};
		if (evidence) changes.evidence = { ...pending.draft.evidence, [evidence[0]]: evidence[1] };
		pending.draft = tidy(pending, updateDraft(pending.draft, changes));
		return this.nextStep(pending, data);
	}

	// ── 버튼 ─────────────────────────────────────────────────────
	private async onAction(msg: IncomingMessage, payer: string, data: ChatData): Promise<Reply> {
		const [kind, draftId = "", extra = ""] = (msg.action ?? "").split(":");
		if (kind === "onboard")
			return startLinking(
				data,
				draftId === "new",
				this.deps.serviceEmail,
				this.deps.templateSheetId,
			);
		if (kind === "rm" || kind === "rmok" || kind === "rmno")
			return this.onRemoval(kind, draftId, data);

		const pending = data.drafts[draftId];
		if (!pending) return { text: fmt.EXPIRED }; // EX-10
		switch (kind) {
			case "confirm":
				return this.confirm(msg, payer, pending, data);
			case "dupdiff": // "다른 결제예요" → 기록
				pending.duplicateChecked = true;
				return this.confirm(msg, payer, pending, data);
			case "dupsame": // "같은 결제예요" → 기록 안 함
				await this.finish(data, msg.chatKey, draftId, "cancelled");
				return { text: "이미 기록된 내역이라 기록하지 않았어요." };
			case "undo":
				return this.deleteOriginal(msg, pending, data);
			case "cat": {
				const index = Number(extra);
				const names = choicesOf(pending);
				if (Number.isInteger(index) && index >= 0 && index < names.length) {
					return this.update(pending, data, { category: names[index] });
				}
				return { text: fmt.EXPIRED };
			}
			case "edit":
				data.awaitingField = null;
				data.awaitingCorrection = draftId;
				return {
					text: fmt.ASK_CORRECTION,
					choices: [{ label: "❌ 취소", action: `cancel:${draftId}` }],
				};
			case "cancel":
				await this.finish(data, msg.chatKey, draftId, "cancelled");
				return {
					text: fmt.CANCELLED,
					choices: this.feedback.offer(
						data,
						pending.masked,
						`확인 카드 취소 (${sourceName(pending)})`,
					),
				};
			default:
				return { text: fmt.EXPIRED };
		}
	}

	private async confirm(
		msg: IncomingMessage,
		payer: string,
		pending: PendingDraft,
		data: ChatData,
	): Promise<Reply> {
		const clock = this.clock();
		const draft = pending.draft;
		let row;
		try {
			row = ledgerRowFromDraft(draft, {
				payer: pending.payer,
				enteredBy: payer, // 확인 버튼을 누른 사람 (§5.1 입력자)
				enteredAt: clock.stamp,
				asNegative: draft.transaction_type === "cancel",
			});
		} catch (error) {
			if (error instanceof DraftNotReady) return this.nextStep(pending, data); // 모르는 값이 남아 있으면 기록하지 않음
			throw error;
		}
		const income = draft.kind === "income";
		const kind = income ? "income" : "expense";
		let rowNumber: number;
		try {
			const sheet = income ? await this.incomeSheet(data) : this.sheet(data);
			if (draft.transaction_type === "approval" && !pending.duplicateChecked) {
				const similar = await sheet.similar(draft.date!, draft.amount!);
				if (similar.length) {
					// EX-06: 중복인지는 사용자가 정함
					if (pending.trace) pending.trace.duplicateAsked = true;
					return {
						text: fmt.duplicateQuestion(similar, clock.date, income),
						choices: [
							{
								label: income ? "같은 입금이에요 → 기록 안 함" : "같은 결제예요 → 기록 안 함",
								action: `dupsame:${pending.draftId}`,
							},
							{
								label: income ? "다른 입금이에요 → 기록" : "다른 결제예요 → 기록",
								action: `dupdiff:${pending.draftId}`,
							},
						],
					};
				}
			}
			rowNumber = await sheet.append(row);
		} catch (error) {
			return {
				text: `${sheetFailure(error).message}\n(아직 기록하지 않았어요. 다시 눌러 주세요)`,
				choices: [{ label: "✅ 기록", action: `confirm:${pending.draftId}` }],
			};
		}
		await this.finish(data, msg.chatKey, pending.draftId, "recorded");
		const householdId = data.householdId;
		if (householdId) await this.metric((f) => f.recorded(householdId, clock.date));
		let done = income ? fmt.RECORDED_INCOME : fmt.RECORDED;
		if (draft.date !== clock.date)
			done += ` (${fmt.shortDay(draft.date, clock.date)} ${income ? "수입으로" : "지출로"} 기록)`;
		let after;
		try {
			after = await this.afterChange(data, kind, draft.date!); // 합계와 출력 반영 (E3)
		} catch (error) {
			// 기록은 됐음. 다시 누르면 두 번 기록되므로 기록 버튼은 주지 않음 (G3-2)
			return { text: `${done}\n${fmt.totalUnavailable(sheetFailure(error).message)}` };
		}
		const { records, note, budget } = after;
		const recorded = records.find((r) => r.rowNumber === rowNumber);
		const crossed =
			!income && recorded ? budgetCrossed(budget, records, recorded, clock.date) : null; // B4
		const alert = crossed ? `\n${fmt.budgetAlert(crossed)}` : "";
		const touched = pending.trace?.touched ?? [];
		const choices = [
			...this.undoChoice(data, kind, records, rowNumber),
			// 고친 값이 있으면 [잘못 읽었어요] (G5-1)
			...(touched.length
				? this.feedback.offer(
						data,
						pending.masked,
						`고친 값: ${touched.join("·")} (${sourceName(pending)})`,
					)
				: []),
		];
		const summary = income
			? fmt.monthIncomeText(
					monthTotalOf(records, draft.date!.slice(0, 7)),
					this.payersOf(data),
					clock.date,
				)
			: fmt.dailyTotalText(dailyTotalOf(records, clock.date), this.payersOf(data));
		return { text: `${done}\n${summary}${alert}${note}`, choices };
	}

	// ── 기록 삭제 (F1) ──────────────────────────────────────────
	/** 방금 기록한 줄의 [↩️ 방금 기록 취소] 버튼 (줄을 못 찾으면 버튼 없음) */
	private undoChoice(
		data: ChatData,
		kind: Removal["kind"],
		records: LedgerRecord[],
		rowNumber: number,
	): Choice[] {
		const record = records.find((r) => r.rowNumber === rowNumber);
		if (!record) return [];
		const id = addRemoval(data, this.newId(), { kind, record, createdAt: this.now().getTime() });
		return [{ label: fmt.UNDO_LABEL, action: `rm:${id}` }];
	}

	/** /delete: 지출내역·수입내역에서 최근에 기록한 10건을 버튼으로 */
	private async removalList(data: ChatData): Promise<Reply> {
		let recent: Omit<Removal, "createdAt">[];
		try {
			const expense = this.sheet(data);
			const id = expense.spreadsheetId;
			const hasIncome = (await this.deps.sheetsApi.listSheets(id)).some(
				(s) => s.title === INCOME_TAB,
			);
			const [spent, earned] = await Promise.all([
				expense.records(),
				hasIncome ? new LedgerSheet(this.deps.sheetsApi, id, INCOME_TAB).records() : [],
			]);
			recent = [
				...spent.map((record) => ({ kind: "expense" as const, record })),
				...earned.map((record) => ({ kind: "income" as const, record })),
			]
				.sort(
					(a, b) =>
						b.record.enteredAt.localeCompare(a.record.enteredAt) ||
						b.record.rowNumber - a.record.rowNumber,
				)
				.slice(0, 10);
		} catch (error) {
			return { text: sheetFailure(error).message };
		}
		if (!recent.length) return { text: fmt.NOTHING_TO_REMOVE };
		const { date: today, ms } = this.clock();
		const choices = recent.map((r) => ({
			label: fmt.removalLabel(r.kind, r.record, today),
			action: `rm:${addRemoval(data, this.newId(), { ...r, createdAt: ms })}`,
		}));
		return {
			text: fmt.REMOVE_LIST,
			choices: [...choices, { label: "❌ 그만두기", action: "rmno:" }],
		};
	}

	/** 삭제 버튼: rm → 확인 묻기, rmok → 지우기, rmno → 그대로 두기 */
	private async onRemoval(kind: string, id: string, data: ChatData): Promise<Reply> {
		const removal = data.removals?.[id];
		if (kind === "rmno") {
			if (removal) delete data.removals![id];
			return { text: fmt.REMOVE_KEPT };
		}
		if (!removal) return { text: fmt.EXPIRED };
		const today = this.clock().date;
		const { record } = removal;
		if (kind === "rm")
			return {
				text: fmt.removalQuestion(removal.kind, record, today),
				choices: [
					{ label: "🗑 지우기", action: `rmok:${id}` },
					{ label: "그대로 두기", action: `rmno:${id}` },
				],
			};
		let records: LedgerRecord[];
		let note: string;
		try {
			const expense = this.sheet(data);
			const sheet =
				removal.kind === "income"
					? new LedgerSheet(this.deps.sheetsApi, expense.spreadsheetId, INCOME_TAB)
					: expense;
			await sheet.delete(record);
			({ records, note } = await this.afterChange(data, removal.kind, record.date));
		} catch (error) {
			return { text: sheetFailure(error).message };
		}
		delete data.removals![id];
		const summary =
			removal.kind === "income"
				? fmt.monthIncomeText(
						monthTotalOf(records, record.date.slice(0, 7)),
						this.payersOf(data),
						today,
					)
				: fmt.dailyTotalText(dailyTotalOf(records, today), this.payersOf(data));
		return { text: `${fmt.removedText(removal.kind, record, today)}\n${summary}${note}` };
	}

	private async deleteOriginal(
		msg: IncomingMessage,
		pending: PendingDraft,
		data: ChatData,
	): Promise<Reply> {
		const target = pending.cancelTarget;
		if (!target) return this.nextStep(pending, data);
		const today = this.clock().date;
		let total;
		let outputNote: string;
		try {
			await this.sheet(data).delete(target);
			let records: LedgerRecord[];
			({ records, note: outputNote } = await this.afterChange(data, "expense", target.date));
			total = dailyTotalOf(records, today);
		} catch (error) {
			return { text: sheetFailure(error).message };
		}
		await this.finish(data, msg.chatKey, pending.draftId, "deleted_original");
		return {
			text:
				`원래 내역(${fmt.shortDay(target.date, today)} ${target.merchantItems} ${fmt.won(target.amount)})을 지웠어요 🗑\n` +
				fmt.dailyTotalText(total, this.payersOf(data)) +
				outputNote,
		};
	}

	private async correct(msg: IncomingMessage, household: string, data: ChatData): Promise<Reply> {
		const text = msg.text!;
		const draftId = data.awaitingCorrection!;
		const pending = data.drafts[draftId];
		if (!pending) {
			data.awaitingCorrection = null;
			return { text: fmt.EXPIRED };
		}
		const blocked = await this.aiBlocked(msg.chatKey, household, "text", "text");
		if (blocked) return { text: blocked }; // 확인 카드 버튼은 그대로 쓸 수 있음
		data.awaitingCorrection = null;
		let result;
		try {
			result = await this.deps.extractor.revise(pending.draft, text, {
				today: this.clock().date,
				categories: pending.categories,
				incomeCategories: incomeOf(pending),
			});
		} catch (error) {
			if (!(error instanceof LLMError)) throw error;
			data.awaitingCorrection = draftId;
			return { text: fmt.LLM_FAILED };
		}
		if (pending.trace) {
			const fields = [
				"kind",
				"date",
				"amount",
				"category",
				"merchant",
				"payment_method",
				"transaction_type",
			] as const;
			const changed = fields.filter((f) => pending.draft[f] !== result.draft[f]);
			pending.trace.touched = [
				...new Set([...pending.trace.touched, ...(changed.length ? changed : ["edit"])]),
			];
		}
		let revised = parseDraft(result.draft);
		if (revised.kind === "income" && pending.draft.payment_method === "card") {
			// 지출 → 수입으로 바꾸면 카드사 이름은 입금 은행이 아님
			revised = { ...revised, card_issuer: null };
		}
		pending.draft = tidy(pending, revised);
		pending.duplicateChecked = false;
		return this.nextStep(pending, data);
	}
}
