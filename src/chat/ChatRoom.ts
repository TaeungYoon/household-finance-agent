/**
 * 채팅방 하나 = Durable Object 하나 (요구사항 v2.0 §9.2).
 *
 * - receive(): Worker(텔레그램 webhook 입구)가 입력을 넘기면 줄에 넣고 알람을 겁니다. 바로 돌아가므로
 *   Worker는 텔레그램에 빨리 응답할 수 있습니다.
 * - alarm(): 줄에 있는 입력을 순서대로 처리합니다 (FR-21). 알람은 시간 제한이 넉넉해 영수증 처리에도 충분합니다.
 *   주간 보고서도 같은 알람으로 보냅니다 (G3-2b): 줄이 비면 다음 일요일 보고서 시각으로 알람을 다시 겁니다.
 *   객체 하나에 알람은 하나뿐이라, 입력이 오면 미래로 걸린 알람을 지금으로 당깁니다.
 * - 운영자 공지(G6-2)도 같은 알람으로 20곳씩 1초 간격으로 보냅니다.
 * - 채팅방 상태와 줄은 이 객체의 저장소(SQLite)에 남아서 재배포·재시작 후에도 이어집니다 (NFR-07).
 *
 */
import { DurableObject } from "cloudflare:workers";
import { buildAgent, buildAlerts } from "../app.ts";
import type { Env } from "../env.ts";
import { TelegramApi, TelegramChannel } from "../telegram.ts";
import { type Channel, ChatProcessor, type QueuedMessage } from "./processor.ts";

/** 창구 만들기: 텔레그램 (테스트에서는 setChannelFactory로 바꿔 끼움) */
let createChannel = (env: Env): Channel => {
	if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN 비밀값이 없어요");
	return new TelegramChannel(new TelegramApi(env.TELEGRAM_BOT_TOKEN));
};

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
				alert: (kind, detail) => buildAlerts(this.env).raise(kind, detail),
			},
		);
		return this.processor;
	}

	/** 입력을 줄에 넣고, 처리 알람을 겁니다 (주간 보고서 알람이 미래에 걸려 있으면 지금으로 당김) */
	async receive(item: QueuedMessage): Promise<void> {
		await (await this.getProcessor()).receive(item);
		const alarm = await this.ctx.storage.getAlarm();
		if (alarm == null || alarm > Date.now()) await this.ctx.storage.setAlarm(Date.now());
	}

	/** 지운 가구의 채팅방 상태 비우기 (G6-1). 걸린 주간 보고서 알람은 깨어나도 보낼 곳이 없어 멈춤 */
	async forget(): Promise<void> {
		await (await this.getProcessor()).forget();
	}

	async alarm(): Promise<void> {
		const processor = await this.getProcessor();
		await processor.drain();
		const sending = await processor.outboxTick(); // 공지 (G6-2)
		const weekly = await processor.weeklyTick(Date.now());
		// 보내는 동안 들어온 입력이 있으면 바로 다시, 공지가 남았으면 1초 뒤, 아니면 다음 보고서 시각에
		if (await processor.hasQueued()) await this.ctx.storage.setAlarm(Date.now());
		else if (sending) await this.ctx.storage.setAlarm(Date.now() + 1000);
		else if (weekly != null) await this.ctx.storage.setAlarm(weekly);
	}
}
