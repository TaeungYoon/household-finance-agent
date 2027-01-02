/**
 * 텔레그램 창구 (C5단계). 텔레그램 ↔ 공통 형식 변환만 담당합니다 (NFR-03).
 *
 * - webhook: 텔레그램이 보낸 업데이트를 비밀 토큰으로 확인하고, 채팅방 Durable Object의 줄에 넣은 뒤 바로 응답합니다.
 * - 버튼을 누르면: 로딩 표시를 끄고, 누른 카드에서 버튼을 없애 "👉 철수: ✅ 기록"처럼 남깁니다 (같은 버튼 다시 누르기 방지).
 * - 사진: 여러 크기 중 긴 변 1280px 이하에서 가장 큰 것을 고릅니다 (텔레그램 사진은 이미 회전되어 있음).
 *   사진은 파일 참조(file_id)만 줄에 넣고, 처리할 때 메모리로만 받습니다 (§5.5 ⑦).
 * - 누가 쓸 수 있는지(가구 멤버·승인·베타 명단)는 core가 정합니다 (G2-2). 여기서는 이름·단톡방 여부만 넘깁니다.
 * - 봇이 단톡방에 초대되면 "가계부 전용 방" 안내를 보냅니다 (단톡방의 모든 메시지를 읽기 때문).
 */
import type { Channel, QueuedMessage } from "./chat/processor.ts";
import type { LLMImage } from "./core/llm/base.ts";
import type { Choice, LinkButton, Reply } from "./core/types.ts";

const MAX_PHOTO_SIDE = 1280;
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const LONG_LABEL = 12; // 이보다 긴 버튼은 한 줄에 하나

// ── 텔레그램 업데이트 형식 (쓰는 부분만) ─────────────────────────────
interface TgUser {
	id: number;
	first_name?: string;
}
interface TgPhoto {
	file_id: string;
	width: number;
	height: number;
}
interface TgMessage {
	message_id: number;
	chat: { id: number; type?: string };
	from?: TgUser;
	new_chat_members?: TgUser[];
	text?: string;
	photo?: TgPhoto[];
	document?: { file_id: string; mime_type?: string; file_size?: number };
	reply_markup?: { inline_keyboard: TgButton[][] };
}
export interface TgUpdate {
	update_id: number;
	message?: TgMessage;
	callback_query?: { id: string; from: TgUser; data?: string; message?: TgMessage };
}
/** 인라인 버튼: 텔레그램 규칙상 callback_data·url·copy_text 중 정확히 하나 */
type TgButton = {
	text: string;
	callback_data?: string;
	url?: string;
	copy_text?: { text: string };
};
type InlineKeyboard = { inline_keyboard: TgButton[][] };

// ── 변환 (순수 함수) ─────────────────────────────────────────────
/**
 * 선택지 → 인라인 버튼. 짧은 버튼(분류 등)은 한 줄에 3개, 긴 버튼·기록/수정/취소는 한 줄에 하나.
 * 링크·복사 버튼(G4)은 맨 위에 한 줄에 하나씩.
 */
export function keyboard(
	choices: Choice[] | undefined,
	links: LinkButton[] = [],
): InlineKeyboard | undefined {
	if (!choices?.length && !links.length) return undefined;
	const rows: TgButton[][] = links.map((l) => [
		l.url ? { text: l.label, url: l.url } : { text: l.label, copy_text: { text: l.copy ?? "" } },
	]);
	let short: TgButton[] = [];
	for (const c of choices ?? []) {
		const button = { text: c.label, callback_data: c.action };
		if ([...c.label].length > LONG_LABEL || /^(✅|❌|✏️)/.test(c.label)) {
			if (short.length) rows.push(short);
			short = [];
			rows.push([button]);
		} else {
			short.push(button);
			if (short.length === 3) {
				rows.push(short);
				short = [];
			}
		}
	}
	if (short.length) rows.push(short);
	return { inline_keyboard: rows };
}

/** 긴 변 1280px 이하 중 가장 큰 사진 (모두 크면 가장 작은 것) */
export function pickPhoto(photos: TgPhoto[]): TgPhoto | undefined {
	const sorted = [...photos].sort((a, b) => a.width * a.height - b.width * b.height);
	const fit = sorted.filter((p) => Math.max(p.width, p.height) <= MAX_PHOTO_SIDE);
	return fit.at(-1) ?? sorted[0];
}

export function pressedLabel(
	markup: TgMessage["reply_markup"],
	action: string,
): string | undefined {
	for (const row of markup?.inline_keyboard ?? [])
		for (const b of row) if (b.callback_data === action) return b.text;
	return undefined;
}

const COMMANDS = new Set([
	"start",
	"sheet",
	"report",
	"sync",
	"delete",
	"weekly",
	"budget",
	"invite",
	"name",
	"feedback",
	"inbox",
	"help",
	"leave",
	"announce",
]);

const isGroup = (chat: TgMessage["chat"]) => chat.type === "group" || chat.type === "supergroup";

/** 보낸 사람 정보 (core에 넘기는 공통 칸) */
function sender(chat: TgMessage["chat"], from: TgUser) {
	return {
		chatKey: `telegram:${chat.id}`,
		userKey: `telegram:${from.id}`,
		...(from.first_name ? { userName: from.first_name } : {}),
		...(isGroup(chat) ? { group: true } : {}),
	};
}

/** 메시지 → 줄에 넣을 입력. 처리할 수 없는 메시지면 이유(안내 문구)를 돌려줌 */
export function toQueued(message: TgMessage): QueuedMessage | { notice: string } | null {
	if (!message.from) return null;
	const base = sender(message.chat, message.from);
	if (message.text != null) {
		const cmd = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(message.text.trim());
		if (cmd) {
			const command = cmd[1].toLowerCase();
			if (!COMMANDS.has(command)) return null;
			const args = cmd[2]?.trim();
			return { ...base, command, ...(args ? { args } : {}) };
		}
		return { ...base, text: message.text };
	}
	if (message.photo?.length) return { ...base, imageRef: pickPhoto(message.photo)!.file_id };
	if (message.document?.mime_type?.startsWith("image/")) {
		if ((message.document.file_size ?? 0) > MAX_DOCUMENT_BYTES)
			return { notice: "사진 파일이 너무 커요. 파일 대신 '사진'으로 보내 주세요." };
		return { ...base, imageRef: message.document.file_id };
	}
	return null;
}

// ── Bot API ──────────────────────────────────────────────────────
type Fetch = typeof fetch;

export class TelegramApi {
	constructor(
		private readonly token: string,
		private readonly fetcher: Fetch = (...args) => fetch(...args),
	) {}

	private async call<T>(method: string, body: Record<string, unknown>): Promise<T> {
		const res = await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
		// 오류 메시지에 토큰(주소)은 넣지 않습니다 (NFR-04)
		if (!json.ok) throw new Error(`텔레그램 ${method} 실패: ${json.description ?? res.status}`);
		return json.result as T;
	}

	async sendMessage(chatId: number, text: string, markup?: InlineKeyboard): Promise<number> {
		const msg = await this.call<{ message_id: number }>("sendMessage", {
			chat_id: chatId,
			text,
			reply_markup: markup,
		});
		return msg.message_id;
	}

	async editMessageText(
		chatId: number,
		messageId: number,
		text: string,
		markup?: InlineKeyboard,
	): Promise<void> {
		await this.call("editMessageText", {
			chat_id: chatId,
			message_id: messageId,
			text,
			reply_markup: markup ?? { inline_keyboard: [] },
		});
	}

	async answerCallbackQuery(id: string): Promise<void> {
		await this.call("answerCallbackQuery", { callback_query_id: id });
	}

	/** 봇 정보 (초대 링크 t.me/<아이디> 만들 때) */
	async getMe(): Promise<{ id: number; username?: string }> {
		return this.call("getMe", {});
	}

	async sendChatAction(chatId: number): Promise<void> {
		await this.call("sendChatAction", { chat_id: chatId, action: "typing" });
	}

	async downloadFile(fileId: string): Promise<Uint8Array> {
		const file = await this.call<{ file_path: string }>("getFile", { file_id: fileId });
		const res = await this.fetcher(
			`https://api.telegram.org/file/bot${this.token}/${file.file_path}`,
		);
		if (!res.ok) throw new Error(`텔레그램 파일 받기 실패: ${res.status}`);
		return new Uint8Array(await res.arrayBuffer());
	}
}

const chatIdOf = (chatKey: string) => Number(chatKey.replace(/^telegram:/, ""));

/** Durable Object가 답장을 보낼 때 쓰는 창구 */
export class TelegramChannel implements Channel {
	constructor(private readonly api: TelegramApi) {}

	async send(chatKey: string, reply: Reply): Promise<string | null> {
		return String(
			await this.api.sendMessage(
				chatIdOf(chatKey),
				reply.text,
				keyboard(reply.choices, reply.links),
			),
		);
	}

	async edit(chatKey: string, ref: string, reply: Reply): Promise<boolean> {
		try {
			await this.api.editMessageText(
				chatIdOf(chatKey),
				Number(ref),
				reply.text,
				keyboard(reply.choices, reply.links),
			);
			return true;
		} catch {
			return false;
		}
	}

	async loadImage(ref: string): Promise<LLMImage> {
		return { data: await this.api.downloadFile(ref), mediaType: "image/jpeg" };
	}

	async typing(chatKey: string): Promise<void> {
		await this.api.sendChatAction(chatIdOf(chatKey)).catch(() => undefined);
	}
}

// ── webhook ──────────────────────────────────────────────────────
/** 봇이 단톡방에 초대됐을 때 (G2-2) */
export const GROUP_HELLO =
	"안녕하세요, 공동가계부예요 👋\n" +
	"이 방의 모든 메시지를 읽고 결제 문자·영수증을 찾아요. 가계부를 같이 쓰는 사람끼리만 있는 '가계부 전용 방'에서 써 주세요.\n" +
	"/start 로 가계부를 연결하고, /help 로 쓰는 법을 볼 수 있어요.";

/** 봇 토큰(`123456:ABC…`)의 앞부분 = 봇의 사용자 ID */
export function botIdOf(token: string): number | undefined {
	const id = Number(token.split(":")[0]);
	return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** 봇 아이디(`…bot`, 초대 링크·사용 안내의 t.me 주소용). 텔레그램에 한 번 물어보고 기억함 */
let botUsername: Promise<string | undefined> | null = null;

export function botUsernameOf(token: string | undefined): Promise<string | undefined> {
	if (!token) return Promise.resolve(undefined);
	botUsername ??= new TelegramApi(token)
		.getMe()
		.then((me) => (me.username && /^\w{5,32}$/.test(me.username) ? me.username : undefined))
		.catch(() => {
			botUsername = null; // 다음에 다시 시도
			return undefined;
		});
	return botUsername;
}

export interface WebhookDeps {
	secret: string | undefined;
	api: TelegramApi;
	/** 이 봇의 사용자 ID (봇 토큰의 앞부분). 봇이 단톡방에 초대됐는지 알아보는 데 씀 */
	botId?: number;
	enqueue: (item: QueuedMessage) => Promise<void>;
	log?: (message: string) => void;
}

/** 비밀 토큰 비교: 글자가 처음 다른 곳에 따라 걸리는 시간이 달라지지 않게 끝까지 비교 (G6-3) */
export function sameSecret(given: string | null, secret: string): boolean {
	if (given == null) return false;
	const a = new TextEncoder().encode(given);
	const b = new TextEncoder().encode(secret);
	let diff = a.length ^ b.length;
	for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
	return diff === 0;
}

/** 텔레그램 webhook 처리. 빨리 응답하기 위해 실제 처리는 채팅방 Durable Object의 줄에 맡깁니다. */
export async function handleWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
	if (
		!deps.secret ||
		!sameSecret(request.headers.get("x-telegram-bot-api-secret-token"), deps.secret)
	) {
		return new Response("forbidden", { status: 403 });
	}
	let update: TgUpdate;
	try {
		update = (await request.json()) as TgUpdate;
	} catch {
		// 읽을 수 없는 내용: 오류(5xx)로 답하면 텔레그램이 계속 다시 보내므로 받고 버림
		deps.log?.("읽을 수 없는 webhook 내용을 버림");
		return new Response("ok");
	}

	if (update.callback_query) {
		const q = update.callback_query;
		await deps.api.answerCallbackQuery(q.id).catch(() => undefined); // 버튼 로딩 표시 끄기
		if (!q.message || !q.data) return new Response("ok");
		const name = q.from.first_name ?? "누군가";
		// 누른 카드에서 버튼을 없애고 누가 무엇을 눌렀는지 남김 (같은 버튼 다시 누르기 방지)
		const label = pressedLabel(q.message.reply_markup, q.data);
		if (q.message.text) {
			await deps.api
				.editMessageText(
					q.message.chat.id,
					q.message.message_id,
					`${q.message.text}${label ? `\n\n👉 ${name}: ${label}` : ""}`,
				)
				.catch(() => undefined);
		}
		await deps.enqueue({ ...sender(q.message.chat, q.from), action: q.data });
		return new Response("ok");
	}

	if (update.message) {
		if (deps.botId && update.message.new_chat_members?.some((u) => u.id === deps.botId)) {
			await deps.api.sendMessage(update.message.chat.id, GROUP_HELLO).catch(() => undefined);
			return new Response("ok");
		}
		const queued = toQueued(update.message);
		if (!queued) return new Response("ok");
		if ("notice" in queued) {
			await deps.api.sendMessage(update.message.chat.id, queued.notice).catch(() => undefined);
			return new Response("ok");
		}
		await deps.enqueue(queued);
	}
	return new Response("ok");
}
