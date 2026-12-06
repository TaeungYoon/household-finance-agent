/**
 * 대화 흐름: 창구와 무관한 에이전트 본체 (요구사항 FR-01~21, EX-01~11). Python agent.py를 옮김.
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
 */
import { parseAmountAnswer, parseDateAnswer } from "./answers.ts";
import { parseCardMessage } from "./cardParser.ts";
import { UNKNOWN_CATEGORY } from "./categories.ts";
import { nowIn } from "./dates.ts";
import { type Extractor, normalize } from "./extractor.ts";
import * as fmt from "./formatter.ts";
import { SheetError, type SheetsApi } from "./google.ts";
import type { LedgerRecord } from "./ledger.ts";
import { LLMError } from "./llm/base.ts";
import {
	DraftNotReady,
	type ExpenseDraft,
	ledgerRowFromDraft,
	parseDraft,
	updateDraft,
} from "./models.ts";
import { OUTPUT_CONFIG_TAB, OutputSheet } from "./output.ts";
import { dailyTotalOf, ensureTemplate, LedgerSheet, parseSheetId } from "./sheets.ts";
import type { Choice, IncomingMessage, Reply } from "./types.ts";
import { buildReport, type DraftTrace, finishedEvent, type UsageLog } from "./usage.ts";

export interface ChatLink {
	sheetId: string;
	ledgerTab: string;
	linkedBy: string;
	linkedAt: string;
}

export interface PendingDraft {
	draftId: string;
	payer: string;
	draft: ExpenseDraft;
	categories: string[]; // 분류 버튼 번호 → 이름
	duplicateChecked: boolean; // EX-06 질문에 "다른 결제예요"라고 답함
	cancelTarget: LedgerRecord | null; // EX-05 지울 수 있는 원래 결제 기록
	trace: DraftTrace | null; // 사용 기록용 (결제 내용 없음)
	createdAt?: number; // 만든 시각(ms). 오래된 초안 정리용 (예전에 저장된 초안에는 없음)
}

/** 확인 대기 초안을 남겨 두는 기간. 지나면 정리하고, 그 카드의 버튼은 "만료된 요청" (EX-10) */
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 채팅방 하나의 저장 상태 */
export interface ChatData {
	link: ChatLink | null;
	awaitingSheetUrl: boolean;
	awaitingCorrection: string | null; // 자유 수정 내용을 기다리는 초안 ID
	awaitingField: [string, "amount" | "date" | "category"] | null; // 답을 기다리는 초안 ID와 값
	drafts: Record<string, PendingDraft>;
}

export const emptyChat = (): ChatData => ({
	link: null,
	awaitingSheetUrl: false,
	awaitingCorrection: null,
	awaitingField: null,
	drafts: {},
});

export interface AgentDeps {
	allowedUsers: Record<string, string>; // "telegram:111" → "웅이"
	timezone: string;
	serviceEmail: string;
	extractor: Extractor;
	sheetsApi: SheetsApi;
	usage: UsageLog;
	now?: () => Date;
	newId?: () => string;
}

const ONBOARD_CHOICES: Choice[] = [
	{ label: "📄 있어요, 연결할게요", action: "onboard:have" },
	{ label: "✨ 없어요, 새로 만들래요", action: "onboard:new" },
];
const ASK_ORDER = ["amount", "date", "category"] as const;

export class Agent {
	private readonly payers: string[];
	private readonly now: () => Date;
	private readonly newId: () => string;

	constructor(private readonly deps: AgentDeps) {
		this.payers = [...new Set(Object.values(deps.allowedUsers))];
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

	// ── 입구 ────────────────────────────────────────────────────
	async handle(msg: IncomingMessage, data: ChatData): Promise<Reply[]> {
		const payer = this.deps.allowedUsers[msg.userKey];
		if (!payer) return []; // 허용되지 않은 사용자는 무시 (FR-17)
		this.pruneDrafts(data);

		if (msg.command === "start") return [this.welcome(data)];
		if (msg.command === "sheet") return [this.sheetInfo(data)];
		if (msg.command === "report") return [await this.report()];
		if (msg.command === "sync") return [await this.syncCommand(data)];
		if (msg.action) return [await this.onAction(msg, payer, data)];

		if (data.awaitingSheetUrl) return [await this.linkSheet(msg, payer, data)];
		if (!data.link) return [this.welcome(data)]; // 시트가 없으면 첫 메시지에 온보딩 (FR-01)

		const isNewExpense =
			msg.image != null ||
			(msg.text != null && parseCardMessage(msg.text, this.clock().date) != null);
		if (!isNewExpense && msg.text) {
			if (data.awaitingField) return [await this.answerField(msg.text, data)];
			if (data.awaitingCorrection) return [await this.correct(msg.text, data)];
		}
		data.awaitingField = null; // 답을 기다리는 중에 새 결제 문자·사진이 오면 새 지출로 처리
		data.awaitingCorrection = null;
		return [await this.extract(msg, payer, data)];
	}

	/** 오래된 확인 대기 초안을 저장소에서 지웁니다 (누르지 않고 둔 카드가 쌓이지 않게) */
	private pruneDrafts(data: ChatData): void {
		const now = this.now().getTime();
		for (const [id, pending] of Object.entries(data.drafts)) {
			pending.createdAt ??= now; // 예전에 저장된 초안은 지금부터 계산
			if (now - pending.createdAt <= DRAFT_TTL_MS) continue;
			delete data.drafts[id];
			if (data.awaitingCorrection === id) data.awaitingCorrection = null;
			if (data.awaitingField?.[0] === id) data.awaitingField = null;
		}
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

	// ── 온보딩 (FR-01~06) ────────────────────────────────────────
	private welcome(data: ChatData): Reply {
		data.awaitingSheetUrl = false;
		return { text: fmt.WELCOME, choices: ONBOARD_CHOICES };
	}

	private sheetInfo(data: ChatData): Reply {
		if (!data.link) return this.welcome(data);
		return {
			text: `지금 연결된 가계부예요: https://docs.google.com/spreadsheets/d/${data.link.sheetId}/edit\n(기록 탭: ${data.link.ledgerTab})`,
			choices: [{ label: "🔄 다른 시트로 바꾸기", action: "onboard:relink" }],
		};
	}

	private startLinking(data: ChatData, newSheet: boolean): Reply {
		data.awaitingSheetUrl = true;
		const preview = newSheet ? fmt.templatePreview() + "\n\n" : "";
		return { text: preview + fmt.shareSteps(this.deps.serviceEmail, newSheet) };
	}

	private async linkSheet(msg: IncomingMessage, payer: string, data: ChatData): Promise<Reply> {
		if (!msg.text)
			return {
				text: "시트 주소를 글로 붙여 넣어 주세요. (https://docs.google.com/spreadsheets/d/…)",
			};
		try {
			const sheetId = parseSheetId(msg.text);
			const result = await ensureTemplate(this.deps.sheetsApi, sheetId);
			data.link = {
				sheetId,
				ledgerTab: result.ledgerTab,
				linkedBy: payer,
				linkedAt: this.clock().stamp,
			};
		} catch (error) {
			if (error instanceof SheetError) return { text: error.message }; // EX-07: 안내하고 다시 기다림
			throw error;
		}
		data.awaitingSheetUrl = false;
		return { text: fmt.linkedText(data.link.ledgerTab) };
	}

	/** 출력 탭(예: 일일 가계부)을 지출내역 기준으로 다시 씀 (D1). 실패해도 기록은 그대로라 안내 문구만 돌려줌 */
	private async syncOutput(data: ChatData, records?: LedgerRecord[]): Promise<string> {
		if (!data.link) return "";
		try {
			await new OutputSheet(this.deps.sheetsApi, data.link.sheetId, this.sheet(data)).sync(records);
			return "";
		} catch (error) {
			if (!(error instanceof SheetError)) console.log(`출력 반영 실패: ${String(error)}`);
			const why = error instanceof SheetError ? error.message : "알 수 없는 오류";
			return `\n⚠️ 일일 가계부 반영은 실패했어요 (${why}). 지출내역에는 기록됐어요. /sync 로 다시 해 주세요`;
		}
	}

	private async syncCommand(data: ChatData): Promise<Reply> {
		if (!data.link) return this.welcome(data);
		try {
			const result = await new OutputSheet(
				this.deps.sheetsApi,
				data.link.sheetId,
				this.sheet(data),
			).sync();
			if (!result)
				return {
					text: `'${OUTPUT_CONFIG_TAB}' 탭이 없어서 지출내역에만 기록하고 있어요. 출력 가계부를 쓰려면 '${OUTPUT_CONFIG_TAB}' 탭을 만들어 주세요`,
				};
			const cleared = result.cleared ? ` (지워진 기록 ${result.cleared}줄 정리)` : "";
			return {
				text: `'${result.tab}' 탭에 지출내역 ${result.written}건을 다시 반영했어요 ✅${cleared}`,
			};
		} catch (error) {
			if (error instanceof SheetError) return { text: `⚠️ ${error.message}` };
			throw error;
		}
	}

	private async report(): Promise<Reply> {
		return { text: buildReport(await this.deps.usage.read(), this.clock().date) };
	}

	// ── 추출 ────────────────────────────────────────────────────
	private async extract(msg: IncomingMessage, payer: string, data: ChatData): Promise<Reply> {
		if (msg.text == null && msg.image == null) return { text: fmt.NOT_EXPENSE };
		const clock = this.clock();
		let categories: string[];
		try {
			categories = await this.sheet(data).categories();
		} catch (error) {
			if (error instanceof SheetError) return { text: error.message };
			throw error;
		}
		let source: DraftTrace["source"] = msg.image ? "receipt" : "text";
		const startedAt = new Date(clock.ms).toISOString();
		let result;
		try {
			result = msg.image
				? await this.deps.extractor.extract({ today: clock.date, categories, image: msg.image })
				: await this.deps.extractor.extract({ today: clock.date, categories, text: msg.text });
		} catch (error) {
			if (!(error instanceof LLMError)) throw error;
			await this.early(msg.chatKey, "llm_failed", source, 0, "");
			return { text: fmt.LLM_FAILED }; // EX-08
		}
		// 규칙으로 읽은 카드 문자만 card_text (금액 없는 글도 "규칙"으로 처리되지만 지출이 아니므로 text)
		if (source === "text" && result.model.startsWith("규칙") && result.draft.is_expense)
			source = "card_text";
		if (!result.draft.is_expense) {
			await this.early(msg.chatKey, "not_expense", source, result.elapsedSeconds, result.model);
			return { text: fmt.NOT_EXPENSE }; // EX-01
		}
		const pending: PendingDraft = {
			draftId: this.newId(),
			payer,
			draft: result.draft,
			categories,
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
		const pending = data.drafts[draftId];
		if (!pending) return;
		delete data.drafts[draftId];
		if (data.awaitingCorrection === draftId) data.awaitingCorrection = null;
		if (data.awaitingField?.[0] === draftId) data.awaitingField = null;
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
				pending.draft = normalize(
					updateDraft(pending.draft, { category: t.category }),
					pending.categories,
				);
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
					? pending.categories.map((name, i) => ({ label: name, action: `cat:${id}:${i}` }))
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
			if (error instanceof SheetError) return null;
			throw error;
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
		// 분류: 분류표 이름 그대로면 바로, 아니면 LLM에 물어봄 ("아이 실내화" → 육아)
		if (pending.categories.includes(text.trim()))
			return this.update(pending, data, { category: text.trim() });
		data.awaitingField = null;
		let category: string;
		try {
			const result = await this.deps.extractor.revise(pending.draft, `구매한 것: ${text}`, {
				today,
				categories: pending.categories,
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
		pending.draft = normalize(updateDraft(pending.draft, changes), pending.categories);
		return this.nextStep(pending, data);
	}

	// ── 버튼 ─────────────────────────────────────────────────────
	private async onAction(msg: IncomingMessage, payer: string, data: ChatData): Promise<Reply> {
		const [kind, draftId = "", extra = ""] = (msg.action ?? "").split(":");
		if (kind === "onboard") return this.startLinking(data, draftId === "new");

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
				if (Number.isInteger(index) && index >= 0 && index < pending.categories.length) {
					return this.update(pending, data, { category: pending.categories[index] });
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
		let total;
		let records: LedgerRecord[];
		try {
			const sheet = this.sheet(data);
			if (draft.transaction_type === "approval" && !pending.duplicateChecked) {
				const similar = await sheet.similar(draft.date!, draft.amount!);
				if (similar.length) {
					// EX-06: 중복인지는 사용자가 정함
					if (pending.trace) pending.trace.duplicateAsked = true;
					return {
						text: fmt.duplicateQuestion(similar, clock.date),
						choices: [
							{ label: "같은 결제예요 → 기록 안 함", action: `dupsame:${pending.draftId}` },
							{ label: "다른 결제예요 → 기록", action: `dupdiff:${pending.draftId}` },
						],
					};
				}
			}
			await sheet.append(row);
			records = await sheet.records(); // 한 번 읽어 오늘 합계와 출력 반영에 같이 씀
			total = dailyTotalOf(records, clock.date);
		} catch (error) {
			if (!(error instanceof SheetError)) throw error;
			return {
				text: `${error.message}\n(아직 기록하지 않았어요. 다시 눌러 주세요)`,
				choices: [{ label: "✅ 기록", action: `confirm:${pending.draftId}` }],
			};
		}
		await this.finish(data, msg.chatKey, pending.draftId, "recorded");
		const outputNote = await this.syncOutput(data, records);
		let done = "기록했어요 ✅";
		if (draft.date !== clock.date) done += ` (${fmt.shortDay(draft.date, clock.date)} 지출로 기록)`;
		return { text: `${done}\n${fmt.dailyTotalText(total, this.payers)}${outputNote}` };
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
			if (error instanceof SheetError) return { text: error.message };
			throw error;
		}
		await this.finish(data, msg.chatKey, pending.draftId, "deleted_original");
		const outputNote = await this.syncOutput(data, records);
		return {
			text:
				`원래 내역(${fmt.shortDay(target.date, today)} ${target.merchantItems} ${fmt.won(target.amount)})을 지웠어요 🗑\n` +
				fmt.dailyTotalText(total, this.payers) +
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
			});
		} catch (error) {
			if (!(error instanceof LLMError)) throw error;
			data.awaitingCorrection = draftId;
			return { text: fmt.LLM_FAILED };
		}
		if (pending.trace) {
			const fields = [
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
		pending.draft = parseDraft(result.draft);
		pending.duplicateChecked = false;
		return this.nextStep(pending, data);
	}
}
