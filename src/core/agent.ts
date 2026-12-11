/**
 * 대화 흐름: 창구와 무관한 에이전트 본체 (요구사항 FR-01~21, EX-01~11).
 *
 * Agent.handle(메시지, 채팅방 데이터) → 답장 목록.
 * 채팅방 데이터(ChatData)는 호출하는 쪽(Durable Object)이 불러와 넘기고, 끝나면 저장합니다.
 * 그래서 확인 대기 초안과 답 대기 상태가 재시작해도 남습니다 (NFR-07).
 *
 * 흐름
 *   허용 사용자 확인 → (시트 미연결이면) 온보딩 → 추출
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
import { type Household, type HouseholdStore, uniqueName } from "./households.ts";
import { linkSheet, sheetInfo, startLinking, welcome } from "./onboarding.ts";
import { syncAfterChange, syncCommand } from "./outputSync.ts";
import { dailyTotalOf, ensureIncomeTab, INCOME_TAB, LedgerSheet, monthTotalOf } from "./sheets.ts";
import type { Choice, IncomingMessage, Reply } from "./types.ts";
import { buildReport, type DraftTrace, finishedEvent, type UsageLog } from "./usage.ts";
import { lastWeek, summarizeWeek, weeklyComment } from "./weekly.ts";

export type { ChatData, ChatLink, PendingDraft } from "./chatData.ts";
export { DRAFT_TTL_MS, emptyChat, migrateChat } from "./chatData.ts";

export interface AgentDeps {
	allowedUsers: Record<string, string>; // "telegram:111" → "철수"
	/** 가구(시트·멤버) 저장소 (G2) */
	households: HouseholdStore;
	timezone: string;
	serviceEmail: string;
	extractor: Extractor;
	sheetsApi: SheetsApi;
	usage: UsageLog;
	/** 주간 보고서 AI 한마디용 (F2). 없으면 한마디 없이 보냄 */
	commentLlm?: LLMClient;
	now?: () => Date;
	newId?: () => string;
	/** 예상하지 못한 오류 기록 (결제 내용은 넣지 않음) */
	log?: (message: string) => void;
}

const ASK_ORDER = ["amount", "date", "category"] as const;

/** 수입 분류 (예전에 저장된 초안에는 없음 → 기본) */
const incomeOf = (p: PendingDraft) => p.incomeCategories ?? [...DEFAULT_INCOME_CATEGORIES];
/** 이 초안의 분류 버튼 목록: 지출이면 지출 분류, 수입이면 수입 분류 */
const choicesOf = (p: PendingDraft) => (p.draft.kind === "income" ? incomeOf(p) : p.categories);
/** 사용자 수정 반영 뒤 정리 (지출·수입 분류표 기준) */
const tidy = (p: PendingDraft, d: ExpenseDraft) => normalize(d, p.categories, incomeOf(p));

export class Agent {
	private readonly now: () => Date;
	private readonly newId: () => string;

	constructor(private readonly deps: AgentDeps) {
		this.now = deps.now ?? (() => new Date());
		this.newId = deps.newId ?? (() => crypto.randomUUID().replace(/-/g, "").slice(0, 6));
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

	/** 결제자 목록 (가구 멤버 이름, 오늘 총지출의 사람별 합계 등) */
	private payersOf(data: ChatData): string[] {
		return data.payers ?? [];
	}

	/**
	 * 이 채팅방의 가구를 찾아 시트 연결·멤버를 ChatData에 복사합니다 (G2).
	 * 가구가 없는데 시트가 연결된 예전 채팅방이면 가구로 옮깁니다. 같은 시트를 쓰는 가구가
	 * 이미 있으면(같은 부부의 1:1 대화와 단톡방) 그 가구에 합칩니다.
	 */
	private async household(
		chatKey: string,
		data: ChatData,
		userKey?: string,
	): Promise<Household | null> {
		const store = this.deps.households;
		let h = await store.byChat(chatKey);
		if (!h && data.link) {
			h = await store.bySheet(data.link.sheetId);
			if (!h) {
				const linkedBy = data.link.linkedBy;
				const owner =
					Object.keys(this.deps.allowedUsers).find(
						(key) => this.deps.allowedUsers[key] === linkedBy,
					) ??
					userKey ??
					Object.keys(this.deps.allowedUsers)[0] ??
					"";
				const link = data.link;
				// 같은 시트의 다른 채팅방이 동시에 먼저 만들었으면 그 가구를 씀 (시트 하나 = 가구 하나)
				h = await store
					.create({ owner, members: { ...this.deps.allowedUsers }, link })
					.catch(async (error: unknown) => {
						const made = await store.bySheet(link.sheetId);
						if (!made) throw error;
						return made;
					});
			}
			await store.attachChat(h.id, chatKey);
			this.deps.log?.("예전 채팅방을 가구로 옮김");
		}
		data.link = h?.link ?? null;
		data.payers = h ? [...new Set(Object.values(h.members))] : [];
		return h;
	}

	/** 허용된 사용자인데 가구 멤버가 아니면 멤버로 추가 (G2-1: ALLOWED_USERS가 곧 한 가구) */
	private async memberName(
		h: Household | null,
		userKey: string,
		data: ChatData,
	): Promise<string | null> {
		const known = h?.members[userKey];
		if (known) return known;
		const allowed = this.deps.allowedUsers[userKey];
		if (!allowed) return null;
		if (!h) return allowed;
		const name = uniqueName(h.members, userKey, allowed);
		await this.deps.households.addMember(h.id, userKey, name);
		h.members[userKey] = name;
		data.payers = [...new Set(Object.values(h.members))];
		return name;
	}

	/** 시트 연결 성공 뒤 가구에 저장: 새 가구 / 연결 바꾸기 / 그 시트를 쓰는 가구에 이 채팅방 합치기 */
	private async saveLink(msg: IncomingMessage, h: Household | null, data: ChatData): Promise<void> {
		const link = data.link;
		if (!link) return;
		const store = this.deps.households;
		const holder = await store.bySheet(link.sheetId);
		if (holder && holder.id !== h?.id) await store.attachChat(holder.id, msg.chatKey);
		else if (h) await store.setLink(h.id, link);
		else {
			const created = await store.create({
				owner: msg.userKey,
				members: { ...this.deps.allowedUsers },
				link,
			});
			await store.attachChat(created.id, msg.chatKey);
		}
		await this.household(msg.chatKey, data);
	}

	/** 다른 가구가 쓰는 시트이고 그 가구의 멤버가 아니면 연결을 막는 안내 (시트 하나 = 가구 하나) */
	private async sheetTaken(
		sheetId: string,
		h: Household | null,
		userKey: string,
	): Promise<string | null> {
		const holder = await this.deps.households.bySheet(sheetId);
		if (!holder || holder.id === h?.id || holder.members[userKey]) return null;
		return fmt.SHEET_TAKEN;
	}

	// ── 입구 ────────────────────────────────────────────────────
	async handle(msg: IncomingMessage, data: ChatData): Promise<Reply[]> {
		const h = await this.household(msg.chatKey, data, msg.userKey);
		const payer = await this.memberName(h, msg.userKey, data);
		if (!payer) return []; // 허용되지 않은 사용자는 무시 (FR-17)
		pruneDrafts(data, this.now().getTime());

		if (msg.command === "start") return [welcome(data)];
		if (msg.command === "sheet") return [sheetInfo(data)];
		if (msg.command === "report") return [await this.report()];
		if (msg.command === "sync")
			return [data.link ? await syncCommand(this.deps.sheetsApi, this.sheet(data)) : welcome(data)];
		if (msg.command === "delete") return [data.link ? await this.removalList(data) : welcome(data)];
		if (msg.command === "weekly")
			return [(await this.weeklyReport(msg.chatKey, data))?.reply ?? welcome(data)];
		if (msg.action) return [await this.onAction(msg, payer, data)];

		if (data.awaitingSheetUrl) {
			const reply = await linkSheet(
				msg.text,
				data,
				{ payer, stamp: this.clock().stamp },
				this.deps.sheetsApi,
				(sheetId) => this.sheetTaken(sheetId, h, msg.userKey),
			);
			if (!data.awaitingSheetUrl) await this.saveLink(msg, h, data); // 연결 성공
			return [reply];
		}
		if (!data.link) return [welcome(data)]; // 시트가 없으면 첫 메시지에 온보딩 (FR-01)

		const today = this.clock().date;
		const isNewExpense =
			msg.image != null ||
			(msg.text != null &&
				(parseCardMessage(msg.text, today) != null ||
					parseDepositMessage(msg.text, today) != null));
		if (!isNewExpense && msg.text) {
			if (data.awaitingField) return [await this.answerField(msg.text, data)];
			if (data.awaitingCorrection) return [await this.correct(msg.text, data)];
		}
		data.awaitingField = null; // 답을 기다리는 중에 새 결제 문자·사진이 오면 새 지출로 처리
		data.awaitingCorrection = null;
		return [await this.extract(msg, payer, data)];
	}

	/**
	 * 주간 보고서 (F2): 지난 일~토 7일 지출 요약. 시트가 연결되지 않았으면 null.
	 * week: 보고한 주의 마지막 날(토). 같은 주를 두 번 보내지 않는 데 씀
	 */
	async weeklyReport(
		chatKey: string,
		data: ChatData,
	): Promise<{ reply: Reply; week: string } | null> {
		await this.household(chatKey, data);
		if (!data.link) return null;
		const today = this.clock().date;
		const range = lastWeek(today);
		let records: LedgerRecord[];
		try {
			records = await this.sheet(data).records();
		} catch (error) {
			return {
				reply: { text: `주간 보고서를 만들지 못했어요. ${sheetFailure(error).message}` },
				week: range.end,
			};
		}
		const summary = summarizeWeek(records, range);
		const comment =
			summary.count && this.deps.commentLlm
				? await weeklyComment(this.deps.commentLlm, summary)
				: null;
		return { reply: { text: fmt.weeklyReportText(summary, today, comment) }, week: range.end };
	}

	/** 처리 전에 먼저 보여 줄 문구 (FR-16, FR-21). busy: 앞의 입력을 처리 중인지 */
	progressText(msg: IncomingMessage, data: ChatData, busy: boolean): string | null {
		if (!this.deps.allowedUsers[msg.userKey]) return null; // 허용되지 않은 사용자에게는 아무것도 보내지 않음
		if (!data.link || data.awaitingSheetUrl || msg.action || msg.command) return null;
		if (msg.image == null && msg.text == null) return null;
		if (busy) return fmt.QUEUED;
		if (msg.image != null) return fmt.READING_RECEIPT;
		return null;
	}

	/** 기록·삭제 뒤 출력 가계부 반영 (D1). 실패해도 기록은 그대로, 안내 문구만 돌려줌.
	 *  date: 기록·삭제한 결제 날짜 (월별 탭이면 그 달 탭만 다시 씀, D2) */
	private syncOutput(
		data: ChatData,
		records: LedgerRecord[],
		date: string,
		kind: "expense" | "income" = "expense",
	): Promise<string> {
		return syncAfterChange(
			this.deps.sheetsApi,
			this.sheet(data),
			records,
			date,
			this.deps.log,
			kind,
		);
	}

	private async report(): Promise<Reply> {
		return { text: buildReport(await this.deps.usage.read(), this.clock().date) };
	}

	// ── 추출 ────────────────────────────────────────────────────
	private async extract(msg: IncomingMessage, payer: string, data: ChatData): Promise<Reply> {
		if (msg.text == null && msg.image == null) return { text: fmt.NOT_EXPENSE };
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
			await this.early(msg.chatKey, "llm_failed", source, 0, "");
			return { text: fmt.LLM_FAILED }; // EX-08
		}
		// 규칙으로 읽은 카드·입금 문자만 card_text·deposit_text (금액 없는 글도 "규칙"으로 처리되지만 지출이 아니므로 text)
		if (source === "text" && result.model.startsWith("규칙") && result.draft.is_expense)
			source = result.draft.kind === "income" ? "deposit_text" : "card_text";
		if (!result.draft.is_expense) {
			await this.early(msg.chatKey, "not_expense", source, result.elapsedSeconds, result.model);
			return { text: fmt.NOT_EXPENSE }; // EX-01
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
	private async answerField(text: string, data: ChatData): Promise<Reply> {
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
		if (kind === "onboard") return startLinking(data, draftId === "new", this.deps.serviceEmail);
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
				return { text: fmt.CANCELLED };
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
		let records: LedgerRecord[];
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
			records = await sheet.records(); // 한 번 읽어 합계와 출력 반영에 같이 씀
		} catch (error) {
			return {
				text: `${sheetFailure(error).message}\n(아직 기록하지 않았어요. 다시 눌러 주세요)`,
				choices: [{ label: "✅ 기록", action: `confirm:${pending.draftId}` }],
			};
		}
		await this.finish(data, msg.chatKey, pending.draftId, "recorded");
		const choices = this.undoChoice(data, income ? "income" : "expense", records, rowNumber);
		if (income) {
			let done = "수입 기록했어요 ✅";
			if (draft.date !== clock.date)
				done += ` (${fmt.shortDay(draft.date, clock.date)} 수입으로 기록)`;
			const month = monthTotalOf(records, draft.date!.slice(0, 7));
			const note = await this.syncOutput(data, records, draft.date!, "income"); // E3
			return {
				text: `${done}\n${fmt.monthIncomeText(month, this.payersOf(data), clock.date)}${note}`,
				choices,
			};
		}
		const total = dailyTotalOf(records, clock.date);
		const outputNote = await this.syncOutput(data, records, draft.date!);
		let done = "기록했어요 ✅";
		if (draft.date !== clock.date) done += ` (${fmt.shortDay(draft.date, clock.date)} 지출로 기록)`;
		return {
			text: `${done}\n${fmt.dailyTotalText(total, this.payersOf(data))}${outputNote}`,
			choices,
		};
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
		try {
			const expense = this.sheet(data);
			const sheet =
				removal.kind === "income"
					? new LedgerSheet(this.deps.sheetsApi, expense.spreadsheetId, INCOME_TAB)
					: expense;
			await sheet.delete(record);
			records = await sheet.records();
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
		const note = await this.syncOutput(data, records, record.date, removal.kind);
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
		let records: LedgerRecord[];
		try {
			const sheet = this.sheet(data);
			await sheet.delete(target);
			records = await sheet.records();
			total = dailyTotalOf(records, today);
		} catch (error) {
			return { text: sheetFailure(error).message };
		}
		await this.finish(data, msg.chatKey, pending.draftId, "deleted_original");
		const outputNote = await this.syncOutput(data, records, target.date);
		return {
			text:
				`원래 내역(${fmt.shortDay(target.date, today)} ${target.merchantItems} ${fmt.won(target.amount)})을 지웠어요 🗑\n` +
				fmt.dailyTotalText(total, this.payersOf(data)) +
				outputNote,
		};
	}

	private async correct(text: string, data: ChatData): Promise<Reply> {
		const draftId = data.awaitingCorrection!;
		data.awaitingCorrection = null;
		const pending = data.drafts[draftId];
		if (!pending) return { text: fmt.EXPIRED };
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
