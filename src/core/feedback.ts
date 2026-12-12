/**
 * 운영자에게 보내는 것들 (G5-1): 잘못 읽은 문자의 "가린 형식"과 사용자 의견(/feedback).
 *
 * - 잘못 읽은 문자는 원문을 저장하지 않습니다. 숫자는 모두 0, 형식을 알려 주는 낱말(승인·일시불·누적·
 *   카드사·은행 이름 등)만 남기고 나머지 글자(이름·가게·메모)는 ○로 바꾼 것만 저장합니다.
 *   사용자가 그 결과를 보고 [보내기]를 눌렀을 때만 저장합니다. 영수증 사진은 받지 않습니다.
 * - 저장은 `InboxStore` 뒤에 숨깁니다. 배포본은 D1(`src/chat/inbox.ts`), 테스트는 `MemoryInboxStore`.
 *   채팅방·사용자 ID는 저장하지 않습니다.
 */
import { ISSUERS } from "./cardParser.ts";
import type { ChatData } from "./chatData.ts";
import { BANKS } from "./depositParser.ts";
import * as fmt from "./formatter.ts";
import type { Choice, IncomingMessage, Reply } from "./types.ts";

/** 형식을 알려 주는 낱말 (그대로 둠). 긴 것부터 맞춤 */
const KEEP = [
	...ISSUERS.map(([label]) => label),
	...BANKS.map(([label]) => label.replace(/[[\]]/g, "")),
	"Web발신",
	"web발신",
	"승인",
	"취소",
	"거절",
	"일시불",
	"할부",
	"개월",
	"누적",
	"잔액",
	"한도",
	"포인트",
	"적립",
	"입금",
	"출금",
	"이체",
	"결제",
	"사용",
	"해외",
	"체크",
	"신용",
	"카드",
	"은행",
	"뱅크",
	"계좌",
	"통장",
	"입출금",
	"USD",
	"원",
	"님",
]
	.filter((w, i, all) => w && all.indexOf(w) === i)
	.sort((a, b) => b.length - a.length);

/** 뒤에만 붙는 낱말 (앞에서 떼면 "원할머니" → "원○○○"처럼 이름 첫 글자가 남음) */
const SUFFIX_ONLY = new Set(["원", "님"]);

/** 낱말 하나: 앞·뒤로 형식 낱말을 떼어 내고 남은 가운데만 ○로 */
function maskWord(word: string): string {
	if (KEEP.some((k) => k.toLowerCase() === word.toLowerCase())) return word;
	let head = "";
	let rest = word;
	for (let found = true; found && rest;) {
		found = false;
		for (const k of KEEP)
			if (!SUFFIX_ONLY.has(k) && rest.toLowerCase().startsWith(k.toLowerCase())) {
				head += rest.slice(0, k.length);
				rest = rest.slice(k.length);
				found = true;
				break;
			}
	}
	let tail = "";
	for (let found = true; found && rest;) {
		found = false;
		for (const k of KEEP)
			if (rest.toLowerCase().endsWith(k.toLowerCase()) && rest.length > k.length) {
				tail = rest.slice(-k.length) + tail;
				rest = rest.slice(0, -k.length);
				found = true;
				break;
			}
	}
	return head + "○".repeat(rest.length) + tail; // 한글·영문만 들어옴 (글자 하나 = 길이 1)
}

/**
 * 문자 → 가린 형식. 숫자는 0, 형식 낱말이 아닌 한글·영문은 ○ (글자 수는 유지), 기호·줄바꿈은 그대로.
 * 예: "삼성1234승인 홍길동\n10,000원 일시불" → "삼성0000승인 ○○○\n00,000원 일시불"
 */
export function maskFormat(text: string): string {
	return text
		.replace(/\d/g, "0")
		.replace(/[가-힣A-Za-z]+/g, (word) => maskWord(word))
		.slice(0, 1000);
}

/** 문자처럼 보이는지 (숫자가 있음). 잡담에는 [잘못 읽었어요]를 보이지 않음 */
export const looksLikeMessage = (text: string | undefined): text is string =>
	text != null && /\d/.test(text);

export interface InboxItem {
	at: string; // "YYYY-MM-DD HH:MM" (서울)
	kind: "format" | "opinion";
	/** format: 어떤 문제였는지(못 알아들음·고친 값 등), opinion: 보낸 사람 이름 */
	note: string;
	text: string;
}

export interface InboxStore {
	add(item: InboxItem): Promise<void>;
	/** 최근 것부터 limit개 */
	recent(limit: number): Promise<InboxItem[]>;
	count(): Promise<number>;
}

export class MemoryInboxStore implements InboxStore {
	items: InboxItem[] = [];
	async add(item: InboxItem) {
		this.items.push({ ...item });
	}
	async recent(limit: number) {
		return this.items.slice(-limit).reverse();
	}
	async count() {
		return this.items.length;
	}
}

/** 의견 글 길이 제한 */
export const MAX_OPINION = 1000;

// ── 대화 (Agent가 부름) ─────────────────────────────────────────

export interface FeedbackDeps {
	inbox?: InboxStore;
	/** 운영자 1:1로 알림 보내기 (창구가 정함). 실패해도 저장은 그대로 */
	notify?: (userKey: string, text: string) => Promise<void>;
	admins: string[];
	now: () => { stamp: string; ms: number };
	newId: () => string;
	log?: (message: string) => void;
}

export class Feedback {
	constructor(private readonly deps: FeedbackDeps) {}

	/** [🙋 잘못 읽었어요] 버튼. 가린 형식을 채팅방 상태에 잠시(7일) 둠. 보낼 곳이 없으면 버튼 없음 */
	offer(data: ChatData, masked: string | undefined, note: string): Choice[] {
		if (!masked || !this.deps.inbox) return [];
		const id = this.deps.newId();
		(data.reports ??= {})[id] = { masked, note, createdAt: this.deps.now().ms };
		return [{ label: fmt.WRONG_READ_LABEL, action: `fb:${id}` }];
	}

	/** fb → 가린 형식을 보여 주고 묻기, fbok → 보내기, fbno → 그만두기 */
	async onAction(kind: string, id: string, data: ChatData): Promise<Reply> {
		const report = data.reports?.[id];
		if (kind === "fbno") {
			if (report) delete data.reports![id];
			return { text: fmt.FEEDBACK_KEPT };
		}
		if (!report) return { text: fmt.EXPIRED };
		if (kind === "fb")
			return {
				text: fmt.formatReportQuestion(report.masked),
				choices: [
					{ label: "📨 보내기", action: `fbok:${id}` },
					{ label: "그만두기", action: `fbno:${id}` },
				],
			};
		delete data.reports![id];
		await this.save({ kind: "format", note: report.note, text: report.masked });
		return { text: fmt.FEEDBACK_SENT };
	}

	/** /feedback 내용 → 바로 보냄. 내용이 없으면 다음 메시지를 의견으로 받음 */
	async command(msg: IncomingMessage, name: string, data: ChatData): Promise<Reply> {
		const text = msg.args?.trim();
		if (!text) {
			data.awaitingFeedback = true;
			return { text: fmt.ASK_FEEDBACK, choices: [{ label: "그만두기", action: "fbno:" }] };
		}
		return this.opinion(text, name, data);
	}

	/** /feedback 다음에 온 글 */
	async opinion(text: string, name: string, data: ChatData): Promise<Reply> {
		data.awaitingFeedback = false;
		if (!this.deps.inbox) return { text: fmt.FEEDBACK_UNAVAILABLE };
		await this.save({ kind: "opinion", note: name, text: text.slice(0, MAX_OPINION) });
		return { text: fmt.FEEDBACK_SENT };
	}

	/** /inbox (운영자): 최근 10건 */
	async list(userKey: string): Promise<Reply> {
		if (!this.deps.admins.includes(userKey)) return { text: fmt.ADMIN_ONLY };
		if (!this.deps.inbox) return { text: fmt.FEEDBACK_UNAVAILABLE };
		return { text: fmt.inboxText(await this.deps.inbox.recent(10), await this.deps.inbox.count()) };
	}

	private async save(item: Omit<InboxItem, "at">): Promise<void> {
		const full: InboxItem = { at: this.deps.now().stamp, ...item };
		await this.deps.inbox!.add(full);
		for (const admin of this.deps.admins)
			await this.deps.notify?.(admin, fmt.inboxNotice(full)).catch((error: Error) => {
				// 운영자가 봇과 1:1 대화를 시작하지 않았으면 실패함 (/inbox로는 볼 수 있음)
				this.deps.log?.(`운영자 알림 실패: ${error.name}`);
			});
	}
}
