/**
 * 채팅방 하나 = Durable Object 하나 (요구사항 v2.0 §9.2).
 *
 * - receive(): Worker(텔레그램 webhook 입구)가 입력을 넘기면 줄에 넣고 알람을 겁니다. 바로 돌아가므로
 *   Worker는 텔레그램에 빨리 응답할 수 있습니다.
 * - alarm(): 줄에 있는 입력을 순서대로 처리합니다 (FR-21). 알람은 시간 제한이 넉넉해 영수증 처리에도 충분합니다.
 * - 채팅방 상태와 줄은 이 객체의 저장소(SQLite)에 남아서 재배포·재시작 후에도 이어집니다 (NFR-07).
 *
 * 텔레그램으로 답장을 보내는 창구(Channel)는 C5단계에서 연결합니다.
 */
import { DurableObject } from "cloudflare:workers";
import { buildAgent } from "../app.ts";
import type { Env } from "../env.ts";
import { type Channel, ChatProcessor, type QueuedMessage } from "./processor.ts";

/** 창구 만들기. C5단계에서 텔레그램 창구로 바꿉니다. */
export let createChannel = (_env: Env): Channel => ({
	async send() {
		throw new Error("텔레그램 창구가 아직 연결되지 않았어요 (C5단계)");
	},
	async edit() {
		return false;
	},
	async loadImage() {
		throw new Error("텔레그램 창구가 아직 연결되지 않았어요 (C5단계)");
	},
});

/** 테스트에서 창구를 바꿔 끼우기 위한 함수 */
export function setChannelFactory(factory: (env: Env) => Channel): void {
	createChannel = factory;
}

export class ChatRoom extends DurableObject<Env> {
	private processor: ChatProcessor | null = null;

	private async getProcessor(): Promise<ChatProcessor> {
		this.processor ??= new ChatProcessor(
			await buildAgent(this.env),
			createChannel(this.env),
			this.ctx.storage,
			{
				log: (message) => console.error(message),
			},
		);
		return this.processor;
	}

	/** 입력을 줄에 넣고, 처리 알람을 겁니다 */
	async receive(item: QueuedMessage): Promise<void> {
		await (await this.getProcessor()).receive(item);
		if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now());
	}

	async alarm(): Promise<void> {
		await (await this.getProcessor()).drain();
	}
}
