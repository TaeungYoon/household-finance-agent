/**
 * 채팅방 처리기: 받은 입력을 줄 세우고 하나씩 처리합니다 (FR-16, FR-21). Durable Object(ChatRoom)가 사용합니다.
 *
 * - receive(): 입력을 저장소의 줄에 넣고, 처리 중이면 "순서대로 처리할게요", 영수증이면 "읽는 중"을 바로 보냅니다.
 * - drain(): 줄의 입력을 순서대로 처리합니다. 오래 걸리면 "읽는 중" 메시지를 30초마다 갱신하고,
 *   결과가 나오면 그 메시지를 결과로 바꿉니다.
 * - 채팅방 상태(ChatData)는 입력 하나를 처리할 때마다 저장합니다 (재시작해도 남음, NFR-07).
 *
 * 창구(텔레그램)와 저장소(Durable Object storage)는 인터페이스로 받아서 테스트에서 가짜로 바꿔 끼웁니다.
 */
import { type Agent, type ChatData, emptyChat } from "../core/agent.ts";
import type { LLMImage } from "../core/llm/base.ts";
import type { IncomingMessage, Reply } from "../core/types.ts";

/** 줄에 넣는 입력. 사진은 크기가 커서 저장하지 않고, 창구의 파일 참조만 저장합니다. */
export type QueuedMessage = Omit<IncomingMessage, "image"> & {
	imageRef?: string;
	progressRef?: string;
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

export class ChatProcessor {
	constructor(
		private readonly agent: Agent,
		private readonly channel: Channel,
		private readonly storage: KeyValue,
		private readonly options: { progressEveryMs?: number; log?: (message: string) => void } = {},
	) {}

	async loadChat(): Promise<ChatData> {
		return (await this.storage.get<ChatData>(CHAT)) ?? emptyChat();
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
				await this.process(item);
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
			const { imageRef: _imageRef, progressRef: _progressRef, ...rest } = item;
			const message: IncomingMessage = { ...rest };
			if (item.imageRef) message.image = await this.channel.loadImage(item.imageRef);
			const chat = await this.loadChat();
			replies = await this.agent.handle(message, chat);
			await this.storage.put(CHAT, chat);
		} catch (error) {
			// 예상하지 못한 오류: 원인 종류만 남기고(결제 내용 없음) 사용자에게는 안내
			this.options.log?.(
				`처리 중 오류: ${(error as Error).name}: ${(error as Error).message.slice(0, 200)}`,
			);
			replies = [{ text: "처리하다가 문제가 생겼어요. 잠시 후 다시 보내주세요." }];
		} finally {
			if (timer) clearInterval(timer);
		}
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
