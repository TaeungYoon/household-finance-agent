/** 텔레그램 창구: 버튼 배치, 사진 고르기, 업데이트 변환, webhook 비밀 토큰, 버튼 카드 표시, Bot API 호출 */
import { describe, expect, it } from "vite-plus/test";
import type { QueuedMessage } from "../src/chat/processor.ts";
import {
	botIdOf,
	GROUP_HELLO,
	handleWebhook,
	sameSecret,
	keyboard,
	pickPhoto,
	pressedLabel,
	TelegramApi,
	TelegramChannel,
	type TgUpdate,
	toQueued,
} from "../src/telegram.ts";

const SECRET = "s3cret-token";

/** 가짜 Bot API: 호출을 기록하고 정해진 결과를 돌려줌 */
function fakeBot(results: Record<string, unknown> = {}) {
	const calls: { method: string; body: Record<string, unknown> }[] = [];
	let nextId = 500;
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.includes("/file/bot")) return new Response(new Uint8Array([1, 2, 3]));
		const method = url.split("/").pop()!;
		const body = JSON.parse(String(init?.body ?? "{}"));
		calls.push({ method, body });
		const result =
			method in results
				? results[method]
				: method === "sendMessage"
					? { message_id: nextId++ }
					: true;
		return Response.json({ ok: true, result });
	}) as typeof fetch;
	return { api: new TelegramApi("TOKEN123", fetcher), calls };
}

function webhook(update: TgUpdate, secret = SECRET) {
	return new Request("https://gachi.example/telegram/webhook", {
		method: "POST",
		headers: { "x-telegram-bot-api-secret-token": secret },
		body: JSON.stringify(update),
	});
}

const msg = (o: Partial<NonNullable<TgUpdate["message"]>>, from = 111) => ({
	update_id: 1,
	message: { message_id: 10, chat: { id: -100 }, from: { id: from }, ...o },
});

describe("변환", () => {
	it("버튼: 짧은 건 3개씩, 기록·수정·취소와 긴 건 한 줄씩", () => {
		const names = ["장보기", "외식", "육아", "생활용품", "교통"];
		const k = keyboard([
			...names.map((n, i) => ({ label: n, action: `cat:x:${i}` })),
			{ label: "❌ 취소", action: "cancel:x" },
		])!;
		expect(k.inline_keyboard.map((r) => r.map((b) => b.text))).toEqual([
			["장보기", "외식", "육아"],
			["생활용품", "교통"],
			["❌ 취소"],
		]);
		expect(
			keyboard([
				{ label: "✅ 기록", action: "a" },
				{ label: "✏️ 수정", action: "b" },
			])!.inline_keyboard.map((r) => r.length),
		).toEqual([1, 1]);
		expect(keyboard([])).toBeUndefined();
	});
	it("링크·복사 버튼은 맨 위에 한 줄씩, 버튼마다 종류 하나 (G4)", () => {
		const k = keyboard(
			[{ label: "❌ 취소", action: "cancel:x" }],
			[
				{ label: "📄 사본", url: "https://docs.google.com/spreadsheets/d/T/copy" },
				{ label: "📋 복사", copy: "bot@x" },
			],
		)!;
		expect(k.inline_keyboard).toEqual([
			[{ text: "📄 사본", url: "https://docs.google.com/spreadsheets/d/T/copy" }],
			[{ text: "📋 복사", copy_text: { text: "bot@x" } }],
			[{ text: "❌ 취소", callback_data: "cancel:x" }],
		]);
		expect(keyboard(undefined, [{ label: "📋 복사", copy: "a" }])!.inline_keyboard).toHaveLength(1);
	});
	it("버튼 동작 값은 텔레그램 한도(64바이트) 안", () => {
		for (const a of ["confirm:abcdef", "cat:abcdef:12", "dupdiff:abcdef", "onboard:relink"])
			expect(new TextEncoder().encode(a).length).toBeLessThanOrEqual(64);
	});
	it("사진: 긴 변 1280 이하 중 가장 큰 것", () => {
		const sizes = [
			{ file_id: "s", width: 90, height: 120 },
			{ file_id: "m", width: 960, height: 1280 },
			{ file_id: "l", width: 1920, height: 2560 },
		];
		expect(pickPhoto(sizes)!.file_id).toBe("m");
		expect(pickPhoto([{ file_id: "huge", width: 3000, height: 4000 }])!.file_id).toBe("huge");
	});
	it("메시지 → 줄에 넣을 입력", () => {
		const base = { message_id: 1, chat: { id: -100 }, from: { id: 111 } };
		expect(toQueued({ ...base, text: "/start@my_gachi_bot" })).toEqual({
			chatKey: "telegram:-100",
			userKey: "telegram:111",
			command: "start",
		});
		expect(toQueued({ ...base, text: "/report" })).toMatchObject({ command: "report" });
		expect(toQueued({ ...base, text: "/delete" })).toMatchObject({ command: "delete" }); // F1
		expect(toQueued({ ...base, text: "/weekly" })).toMatchObject({ command: "weekly" }); // F2
		expect(toQueued({ ...base, text: "/unknown" })).toBeNull();
		// G2-2: 명령 뒤 글자, 초대 링크, 이름·단톡방
		expect(toQueued({ ...base, text: "/name  영희 " })).toMatchObject({
			command: "name",
			args: "영희",
		});
		expect(toQueued({ ...base, text: "/start join_abc123" })).toMatchObject({
			command: "start",
			args: "join_abc123",
		});
		expect(toQueued({ ...base, text: "/invite@my_gachi_bot" })).toMatchObject({
			command: "invite",
		});
		expect(
			toQueued({
				...base,
				chat: { id: -5, type: "supergroup" },
				from: { id: 7, first_name: "영희" },
				text: "hi",
			}),
		).toEqual({
			chatKey: "telegram:-5",
			userKey: "telegram:7",
			userName: "영희",
			group: true,
			text: "hi",
		});
		expect(toQueued({ ...base, text: "11/30 맥도날드" })).toMatchObject({ text: "11/30 맥도날드" });
		expect(toQueued({ ...base, photo: [{ file_id: "p", width: 800, height: 600 }] })).toMatchObject(
			{ imageRef: "p" },
		);
		expect(
			toQueued({ ...base, document: { file_id: "d", mime_type: "image/jpeg", file_size: 1000 } }),
		).toMatchObject({ imageRef: "d" });
		expect(
			toQueued({ ...base, document: { file_id: "d", mime_type: "image/jpeg", file_size: 9e6 } }),
		).toHaveProperty("notice");
		expect(
			toQueued({ ...base, document: { file_id: "d", mime_type: "application/pdf" } }),
		).toBeNull();
	});
	it("누른 버튼 글자", () => {
		const markup = { inline_keyboard: [[{ text: "✅ 기록", callback_data: "confirm:a" }]] };
		expect(pressedLabel(markup, "confirm:a")).toBe("✅ 기록");
		expect(pressedLabel(undefined, "x")).toBeUndefined();
	});
});

describe("webhook", () => {
	const setup = () => {
		const bot = fakeBot();
		const queued: QueuedMessage[] = [];
		const logs: string[] = [];
		const deps = {
			secret: SECRET,
			api: bot.api,
			botId: 4242,
			enqueue: async (q: QueuedMessage) => void queued.push(q),
			log: (m: string) => logs.push(m),
		};
		return { ...bot, queued, logs, deps };
	};

	it("비밀 토큰이 틀리거나 없으면 403", async () => {
		const { deps, queued } = setup();
		expect((await handleWebhook(webhook(msg({ text: "hi" }), "wrong"), deps)).status).toBe(403);
		expect(
			(await handleWebhook(webhook(msg({ text: "hi" })), { ...deps, secret: undefined })).status,
		).toBe(403);
		expect(queued).toEqual([]);
	});
	it("비밀 토큰 비교 (G6-3): 길이·앞부분만 같은 값은 통과하지 못함", () => {
		expect(sameSecret(SECRET, SECRET)).toBe(true);
		expect(sameSecret(`${SECRET}x`, SECRET)).toBe(false);
		expect(sameSecret(SECRET.slice(0, -1), SECRET)).toBe(false);
		expect(sameSecret("", SECRET)).toBe(false);
		expect(sameSecret(null, SECRET)).toBe(false);
	});
	it("읽을 수 없는 내용은 200으로 받고 버림 (텔레그램이 다시 보내지 않게, G6-3)", async () => {
		const { deps, queued, logs } = setup();
		const res = await handleWebhook(
			new Request("https://gachi.example/telegram/webhook", {
				method: "POST",
				headers: { "x-telegram-bot-api-secret-token": SECRET },
				body: "{not json",
			}),
			deps,
		);
		expect(res.status).toBe(200);
		expect(queued).toEqual([]);
		expect(logs).toContain("읽을 수 없는 webhook 내용을 버림");
	});
	it("메시지는 줄에 넣고 바로 200 (누가 쓸 수 있는지는 채팅방에서 정함)", async () => {
		const { deps, queued } = setup();
		const res = await handleWebhook(webhook(msg({ text: "삼성1234승인 10,000원" })), deps);
		expect(res.status).toBe(200);
		expect(queued).toEqual([
			{ chatKey: "telegram:-100", userKey: "telegram:111", text: "삼성1234승인 10,000원" },
		]);
	});
	it("봇이 단톡방에 초대되면 '가계부 전용 방' 안내만", async () => {
		const { deps, queued, calls } = setup();
		await handleWebhook(webhook(msg({ new_chat_members: [{ id: 4242 }] })), deps);
		expect(queued).toEqual([]);
		expect(calls).toEqual([
			{
				method: "sendMessage",
				body: expect.objectContaining({ chat_id: -100, text: GROUP_HELLO }),
			},
		]);
	});
	it("봇 ID: 토큰 앞부분", () => {
		expect(botIdOf("123456:ABC-def")).toBe(123456);
		expect(botIdOf("잘못됨")).toBeUndefined();
	});
	it("큰 사진 파일은 안내만", async () => {
		const { deps, queued, calls } = setup();
		await handleWebhook(
			webhook(msg({ document: { file_id: "d", mime_type: "image/png", file_size: 9e6 } })),
			deps,
		);
		expect(queued).toEqual([]);
		expect(calls[0]).toMatchObject({ method: "sendMessage", body: { chat_id: -100 } });
	});
	it("버튼: 로딩 끄기, 카드에서 버튼 없애고 누른 사람 표시, 줄에 넣기", async () => {
		const { deps, queued, calls } = setup();
		const update: TgUpdate = {
			update_id: 2,
			callback_query: {
				id: "cb1",
				from: { id: 111, first_name: "철수" },
				data: "confirm:d1",
				message: {
					message_id: 77,
					chat: { id: -100 },
					text: "이렇게 기록할까요?",
					reply_markup: { inline_keyboard: [[{ text: "✅ 기록", callback_data: "confirm:d1" }]] },
				},
			},
		};
		await handleWebhook(webhook(update), deps);
		expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery", "editMessageText"]);
		expect(calls[1].body).toMatchObject({
			message_id: 77,
			text: "이렇게 기록할까요?\n\n👉 철수: ✅ 기록",
			reply_markup: { inline_keyboard: [] },
		});
		expect(queued).toEqual([
			{
				chatKey: "telegram:-100",
				userKey: "telegram:111",
				userName: "철수",
				action: "confirm:d1",
			},
		]);
	});
	it("카드 정보가 없는 버튼은 로딩만 끄고 무시", async () => {
		const { deps, queued, calls } = setup();
		await handleWebhook(
			webhook({
				update_id: 3,
				callback_query: { id: "cb", from: { id: 999 }, data: "confirm:d1" },
			}),
			deps,
		);
		expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
		expect(queued).toEqual([]);
	});
});

describe("Bot API 창구", () => {
	it("보내기·고치기·사진 받기·입력 중", async () => {
		const { api, calls } = fakeBot({ getFile: { file_path: "photos/a.jpg" } });
		const channel = new TelegramChannel(api);
		const ref = await channel.send("telegram:-100", {
			text: "안녕",
			choices: [{ label: "✅ 기록", action: "confirm:a" }],
		});
		expect(ref).toBe("500");
		expect(calls[0].body).toEqual({
			chat_id: -100,
			text: "안녕",
			reply_markup: { inline_keyboard: [[{ text: "✅ 기록", callback_data: "confirm:a" }]] },
		});
		expect(await channel.edit("telegram:-100", "500", { text: "바뀜" })).toBe(true);
		expect(calls[1]).toMatchObject({
			method: "editMessageText",
			body: { message_id: 500, text: "바뀜" },
		});
		expect((await channel.loadImage("FILE")).data).toEqual(new Uint8Array([1, 2, 3]));
		await channel.typing("telegram:-100");
		expect(calls.at(-1)!.method).toBe("sendChatAction");
	});
	it("실패한 고치기는 false, 오류 메시지에 토큰 없음", async () => {
		const fetcher = (async () =>
			Response.json({
				ok: false,
				description: "Bad Request: message is not modified",
			})) as typeof fetch;
		const api = new TelegramApi("TOKEN123", fetcher);
		expect(await new TelegramChannel(api).edit("telegram:-100", "1", { text: "x" })).toBe(false);
		await expect(api.sendMessage(-100, "x")).rejects.toThrow(/^(?!.*TOKEN123).*sendMessage 실패/);
	});
});
