/**
 * 텔레그램 창구 (C5단계, Python channels/telegram.py를 옮김). 텔레그램 ↔ 공통 형식 변환만 담당합니다 (NFR-03).
 *
 * - webhook: 텔레그램이 보낸 업데이트를 비밀 토큰으로 확인하고, 채팅방 Durable Object의 줄에 넣은 뒤 바로 응답합니다.
 * - 버튼을 누르면: 로딩 표시를 끄고, 누른 카드에서 버튼을 없애 "👉 웅이: ✅ 기록"처럼 남깁니다 (같은 버튼 다시 누르기 방지).
 * - 사진: 여러 크기 중 긴 변 1280px 이하에서 가장 큰 것을 고릅니다 (텔레그램 사진은 이미 회전되어 있음).
 *   사진은 파일 참조(file_id)만 줄에 넣고, 처리할 때 메모리로만 받습니다 (§5.5 ⑦).
 * - 허용되지 않은 사용자: 답하지 않고, 등록할 수 있게 실행 기록에 ID만 남깁니다 (FR-17).
 */
import type { Channel, QueuedMessage } from "./chat/processor.ts";
import type { LLMImage } from "./core/llm/base.ts";
import type { Choice, Reply } from "./core/types.ts";

const MAX_PHOTO_SIDE = 1280;
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const LONG_LABEL = 12; // 이보다 긴 버튼은 한 줄에 하나

// ── 텔레그램 업데이트 형식 (쓰는 부분만) ─────────────────────────────
interface TgUser {
	id: number;
}
interface TgPhoto {
	file_id: string;
	width: number;
	height: number;
}
interface TgMessage {
	message_id: number;
	chat: { id: number };
	from?: TgUser;
	text?: string;
	photo?: TgPhoto[];
	document?: { file_id: string; mime_type?: string; file_size?: number };
	reply_markup?: { inline_keyboard: { text: string; callback_data?: string }[][] };
}
export interface TgUpdate {
	update_id: number;
	message?: TgMessage;
	callback_query?: { id: string; from: TgUser; data?: string; message?: TgMessage };
}
type InlineKeyboard = { inline_keyboard: { text: string; callback_data: string }[][] };

// ── 변환 (순수 함수) ─────────────────────────────────────────────
/** 선택지 → 인라인 버튼. 짧은 버튼(분류 등)은 한 줄에 3개, 긴 버튼·기록/수정/취소는 한 줄에 하나 */
export function keyboard(choices: Choice[] | undefined): InlineKeyboard | undefined {
	if (!choices?.length) return undefined;
	const rows: { text: string; callback_data: string }[][] = [];
	let short: { text: string; callback_data: string }[] = [];
	for (const c of choices) {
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

const COMMANDS = new Set(["start", "sheet", "report", "sync"]);

/** 메시지 → 줄에 넣을 입력. 처리할 수 없는 메시지면 이유(안내 문구)를 돌려줌 */
export function toQueued(message: TgMessage): QueuedMessage | { notice: string } | null {
	if (!message.from) return null;
	const base = { chatKey: `telegram:${message.chat.id}`, userKey: `telegram:${message.from.id}` };
	if (message.text != null) {
		const cmd = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i.exec(message.text.trim());
		if (cmd)
			return COMMANDS.has(cmd[1].toLowerCase()) ? { ...base, command: cmd[1].toLowerCase() } : null;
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
			await this.api.sendMessage(chatIdOf(chatKey), reply.text, keyboard(reply.choices)),
		);
	}

	async edit(chatKey: string, ref: string, reply: Reply): Promise<boolean> {
		try {
			await this.api.editMessageText(
				chatIdOf(chatKey),
				Number(ref),
				reply.text,
				keyboard(reply.choices),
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
export interface WebhookDeps {
	secret: string | undefined;
	allowedUsers: Record<string, string>;
	api: TelegramApi;
	enqueue: (item: QueuedMessage) => Promise<void>;
	log?: (message: string) => void;
}

/** 텔레그램 webhook 처리. 빨리 응답하기 위해 실제 처리는 채팅방 Durable Object의 줄에 맡깁니다. */
export async function handleWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
	if (!deps.secret || request.headers.get("x-telegram-bot-api-secret-token") !== deps.secret) {
		return new Response("forbidden", { status: 403 });
	}
	const update = (await request.json()) as TgUpdate;

	if (update.callback_query) {
		const q = update.callback_query;
		await deps.api.answerCallbackQuery(q.id).catch(() => undefined); // 버튼 로딩 표시 끄기
		const userKey = `telegram:${q.from.id}`;
		const name = deps.allowedUsers[userKey];
		if (!name || !q.message || !q.data) {
			if (!name) deps.log?.(`허용되지 않은 사용자의 버튼 누름을 무시함: ${userKey}`);
			return new Response("ok");
		}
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
		await deps.enqueue({ chatKey: `telegram:${q.message.chat.id}`, userKey, action: q.data });
		return new Response("ok");
	}

	if (update.message) {
		const queued = toQueued(update.message);
		if (!queued) return new Response("ok");
		const userKey = `telegram:${update.message.from?.id}`;
		if (!deps.allowedUsers[userKey]) {
			deps.log?.(
				`허용되지 않은 사용자의 메시지를 무시함: ${userKey} (등록하려면 ALLOWED_USERS에 추가)`,
			);
			return new Response("ok");
		}
		if ("notice" in queued) {
			await deps.api.sendMessage(update.message.chat.id, queued.notice).catch(() => undefined);
			return new Response("ok");
		}
		await deps.enqueue(queued);
	}
	return new Response("ok");
}
