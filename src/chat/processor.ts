/**
 * 채팅방 처리기: 받은 입력을 줄 세우고 하나씩 처리합니다 (FR-16, FR-21). Durable Object(ChatRoom)가 사용합니다.
 *
 * - receive(): 입력을 저장소의 줄에 넣고, 처리 중이면 "순서대로 처리할게요", 영수증이면 "읽는 중"을 바로 보냅니다.
 * - drain(): 줄의 입력을 순서대로 처리합니다. 오래 걸리면 "읽는 중" 메시지를 30초마다 갱신하고,
 *   결과가 나오면 그 메시지를 결과로 바꿉니다.
 * - 채팅방 상태(ChatData)는 입력 하나를 처리할 때마다 저장합니다 (재시작해도 남음, NFR-07).
 * - 처리를 시작할 때 줄의 입력에 "시작함" 표시를 남깁니다. 처리 도중 객체가 재시작되어 같은 입력이 다시
 *   오면, 시트에 이미 기록됐을 수 있으므로 다시 처리하지 않고 확인을 부탁합니다 (중복 기록 방지).
 *
 * - weeklyTick(): 주간 보고서 알람 (G3-2b). 시트가 연결된 채팅방은 다음 일요일 9:00~9:10(채팅방마다 정해진
 *   시각)에 스스로 깨어나 보고서를 보냅니다. 예약 실행이 모든 채팅방을 한꺼번에 부르지 않으므로
 *   채팅방 수에 제한이 없고, 구글 시트 요청도 10분에 나뉩니다. 보내는 곳은 가구당 한 곳(단톡방 먼저).
 *
 * 창구(텔레그램)와 저장소(Durable Object storage)는 인터페이스로 받아서 테스트에서 가짜로 바꿔 끼웁니다.
 */
import { type Agent, type ChatData, emptyChat, migrateChat } from "../core/agent.ts";
import type { LLMImage } from "../core/llm/base.ts";
import * as fmt from "../core/formatter.ts";
import type { IncomingMessage, Reply } from "../core/types.ts";
import { nextWeeklyAt } from "../core/weekly.ts";

/** 줄에 넣는 입력. 사진은 크기가 커서 저장하지 않고, 창구의 파일 참조만 저장합니다. */
export type QueuedMessage = Omit<IncomingMessage, "image"> & {
	imageRef?: string;
	progressRef?: string;
	/** 처리를 시작함 (처리 도중 재시작되면 남아 있음) */
	started?: boolean;
};

export interface Channel {
	/** 새 메시지를 보내고, 나중에 고칠 수 있는 참조를 돌려줍니다 */
	send(chatKey: string, reply: Reply): Promise<string | null>;
	/** 보낸 메시지를 고칩니다. 실패하면 false */
	edit(chatKey: string, ref: string, reply: Reply): Promise<boolean>;
	/** 파일 참조 → 사진 바이트 (메모리로만, 디스크·저장소에 남기지 않음) */
	loadImage(ref: string): Promise<LLMImage>;
	/** '입력 중…' 표시 (선택) */
	typing?(chatKey: string): Promise<void>;
}

export interface KeyValue {
	get<T>(key: string): Promise<T | undefined>;
	put<T>(key: string, value: T): Promise<void>;
}

const QUEUE = "queue";
const CHAT = "chat";
const PROCESSING = "processing";
const CHAT_KEY = "chatKey"; // 이 채팅방의 키. 시트가 연결된 뒤에 저장 (주간 보고서 알람, G3-2b)
const WEEKLY_AT = "weeklyAt"; // 다음 주간 보고서 시각 (ms)
const WEEKLY_SENT = "weeklySent"; // 마지막으로 보낸 주간 보고서의 주(토요일 날짜)

export class ChatProcessor {
	constructor(
		private readonly agent: Agent,
		private readonly channel: Channel,
		private readonly storage: KeyValue,
		private readonly options: {
			progressEveryMs?: number;
			log?: (message: string) => void;
			/** 운영자 오류 알림 (G6-2) */
			alert?: (kind: string, detail?: string) => Promise<void>;
			/** 공지를 한 번에 몇 곳씩 보낼지 (G6-2) */
			outboxBatch?: number;
		} = {},
	) {}

	async loadChat(): Promise<ChatData> {
		return migrateChat(await this.storage.get<Partial<ChatData>>(CHAT));
	}

	/** 입력을 줄에 넣습니다. 바로 보낼 안내(순서 대기·읽는 중)가 있으면 보냅니다. */
	async receive(item: QueuedMessage): Promise<void> {
		const queue = (await this.storage.get<QueuedMessage[]>(QUEUE)) ?? [];
		const busy = queue.length > 0 || (await this.storage.get<boolean>(PROCESSING)) === true;
		const probe: IncomingMessage = {
			...item,
			image: item.imageRef ? { data: new Uint8Array(), mediaType: "" } : undefined,
		};
		const progress = this.agent.progressText(probe, await this.loadChat(), busy);
		if (progress)
			item = {
				...item,
				progressRef: (await this.channel.send(item.chatKey, { text: progress })) ?? undefined,
			};
		queue.push(item);
		await this.storage.put(QUEUE, queue);
	}

	/** 줄에 있는 입력을 순서대로 모두 처리합니다 (알람에서 호출). */
	async drain(): Promise<void> {
		await this.storage.put(PROCESSING, true);
		try {
			for (;;) {
				const queue = (await this.storage.get<QueuedMessage[]>(QUEUE)) ?? [];
				const item = queue[0];
				if (!item) break;
				if (item.started) {
					// 지난번 처리 도중 멈춤: 이미 기록됐을 수 있어 다시 처리하지 않음
					this.options.log?.("처리 도중 멈춘 입력을 다시 처리하지 않고 건너뜀");
					await this.reply(item, [{ text: fmt.INTERRUPTED }]);
				} else {
					await this.storage.put(QUEUE, [{ ...item, started: true }, ...queue.slice(1)]);
					await this.process(item);
				}
				const rest = ((await this.storage.get<QueuedMessage[]>(QUEUE)) ?? []).slice(1); // 처리 중 들어온 입력 유지
				await this.storage.put(QUEUE, rest);
			}
		} finally {
			await this.storage.put(PROCESSING, false);
		}
	}

	private async process(item: QueuedMessage): Promise<void> {
		const started = Date.now();
		let timer: ReturnType<typeof setInterval> | undefined;
		if (item.progressRef) {
			const ref = item.progressRef;
			timer = setInterval(() => {
				const seconds = Math.round((Date.now() - started) / 1000);
				void this.channel.edit(item.chatKey, ref, {
					text: `🧾 영수증 읽는 중이에요…\n⏱ 아직 읽고 있어요 (${seconds}초)`,
				});
			}, this.options.progressEveryMs ?? 30_000);
		}
		let replies: Reply[];
		await this.channel.typing?.(item.chatKey);
		try {
			const { imageRef: _imageRef, progressRef: _progressRef, started: _started, ...rest } = item;
			const message: IncomingMessage = { ...rest };
			if (item.imageRef) message.image = await this.channel.loadImage(item.imageRef);
			const chat = await this.loadChat();
			replies = await this.agent.handle(message, chat);
			await this.storage.put(CHAT, chat);
			if (chat.link && (await this.storage.get<string>(CHAT_KEY)) !== item.chatKey)
				await this.storage.put(CHAT_KEY, item.chatKey); // 이제 주간 보고서 알람을 걸 수 있음
		} catch (error) {
			// 예상하지 못한 오류: 원인 종류만 남기고(결제 내용 없음) 사용자에게는 안내
			this.options.log?.(
				`처리 중 오류: ${(error as Error).name}: ${(error as Error).message.slice(0, 200)}`,
			);
			await this.options.alert?.(
				`처리 중 오류 (${(error as Error).name})`,
				(error as Error).message,
			);
			replies = [{ text: "처리하다가 문제가 생겼어요. 잠시 후 다시 보내주세요." }];
		} finally {
			if (timer) clearInterval(timer);
		}
		await this.reply(item, replies);
	}

	/** 아직 처리하지 않은 입력이 있는지 (알람을 바로 다시 걸지 정할 때) */
	async hasQueued(): Promise<boolean> {
		return ((await this.storage.get<QueuedMessage[]>(QUEUE)) ?? []).length > 0;
	}

	/**
	 * 주간 보고서 알람 (G3-2b, 알람에서 호출). 보낼 시각이 지났으면 보내고, 다음에 깨어날 시각을 돌려줍니다.
	 * 시트를 연결한 적이 없는 채팅방이면 null (알람을 걸지 않음). 처음이면 시각만 정합니다.
	 * 보내다 실패해도 다음 주 알람은 겁니다 (같은 오류로 알람이 계속 다시 실행되지 않게).
	 */
	async weeklyTick(nowMs: number): Promise<number | null> {
		const chatKey = await this.storage.get<string>(CHAT_KEY);
		if (!chatKey) return null;
		const at = await this.storage.get<number>(WEEKLY_AT);
		if (at != null && at > nowMs) return at;
		if (at != null) {
			try {
				await this.sendWeekly(chatKey);
			} catch (error) {
				await this.options.alert?.("주간 보고서 실패", (error as Error).name);
				this.options.log?.(
					`주간 보고서 실패: ${(error as Error).name}: ${String((error as Error).message).slice(0, 200)}`,
				);
			}
		}
		const next = nextWeeklyAt(chatKey, nowMs);
		await this.storage.put(WEEKLY_AT, next);
		return next;
	}

	/**
	 * 주간 보고서 보내기 (F2). 시트가 연결되지 않았거나, 가구의 보고서 채팅방이 아니거나(G3-2b),
	 * 이미 보낸 주면 보내지 않음. 보냈으면 true
	 */
	async sendWeekly(chatKey: string): Promise<boolean> {
		const report = await this.agent.scheduledWeeklyReport(
			chatKey,
			await this.loadChat(),
			await this.storage.get<string>(WEEKLY_SENT),
		);
		if (!report) return false;
		await this.channel.send(chatKey, report.reply);
		await this.storage.put(WEEKLY_SENT, report.week);
		return true;
	}

	/**
	 * 공지 보내기 (G6-2, 알람에서 호출). 운영자가 [📢 보내기]를 누른 채팅방에서 몇 곳씩 보냅니다
	 * (텔레그램은 초당 30건 정도, Cloudflare는 호출 한 번에 하위 요청 50개까지라 나눔).
	 * 더 보낼 곳이 남았으면 true. 다 보내면 결과를 운영자에게 알림. 실패한 곳(봇을 막음 등)은 세기만 함
	 */
	async outboxTick(): Promise<boolean> {
		const chat = await this.loadChat();
		const box = chat.outbox;
		if (!box) return false;
		const batch = box.chats.slice(box.next, box.next + (this.options.outboxBatch ?? 20));
		for (const key of batch) {
			try {
				await this.channel.send(key, { text: box.text });
			} catch {
				box.failed++;
			}
			box.next++;
			await this.storage.put(CHAT, chat); // 도중에 멈춰도 같은 곳에 두 번 보내지 않게
		}
		if (box.next < box.chats.length) return true;
		delete chat.outbox;
		await this.storage.put(CHAT, chat);
		this.options.log?.(`공지 보냄: ${box.chats.length - box.failed}곳, 실패 ${box.failed}곳`);
		await this.channel
			.send(box.from, { text: fmt.announceDone(box.chats.length - box.failed, box.failed) })
			.catch(() => undefined);
		return false;
	}

	/**
	 * 채팅방 상태 비우기 (G6-1, 다른 채팅방에서 가구를 지웠을 때). 시트 연결·확인 대기 카드·삭제 버튼을
	 * 처음처럼 비우고 주간 보고서 알람도 멈춤. 줄에 있는 입력은 그대로 처리함
	 */
	async forget(): Promise<void> {
		await this.storage.put(CHAT, emptyChat());
		await this.storage.put(CHAT_KEY, "");
	}

	/** 답장 보내기. 첫 답장은 "읽는 중" 메시지가 있으면 그 메시지를 바꿈 */
	private async reply(item: QueuedMessage, replies: Reply[]): Promise<void> {
		for (const [index, reply] of replies.entries()) {
			if (
				index === 0 &&
				item.progressRef &&
				(await this.channel.edit(item.chatKey, item.progressRef, reply))
			)
				continue;
			await this.channel.send(item.chatKey, reply);
		}
	}
}
