/** 대화 흐름 테스트 */
import { describe, expect, it } from "vite-plus/test";
import { DRAFT_TTL_MS } from "../src/core/agent.ts";
import { COPY_ID_LABEL } from "../src/core/formatter.ts";
import { CATEGORY_TAB, INCOME_TAB, LEDGER_TAB } from "../src/core/sheets.ts";
import {
	type LLMClient,
	type LLMRequest,
	type LLMResult,
	LLMUnavailable,
} from "../src/core/llm/base.ts";
import {
	YEONGHUI,
	CHAT,
	Harness,
	NOW,
	photo,
	sample,
	SHEET_ID,
	SHEET_URL,
	STRANGER,
	CHEOLSU,
} from "./harness.ts";

const linked = async (llm?: LLMClient) => {
	const h = await Harness.create(llm);
	await h.link();
	return h;
};

class DownLLM implements LLMClient {
	readonly name = "down";
	async generateStructured(): Promise<LLMResult> {
		throw new LLMUnavailable("꺼짐");
	}
}

/** 영수증 추출 결과를 정해 주는 LLM (빠진 값 시나리오용) */
class ScriptedDraftLLM implements LLMClient {
	readonly name = "scripted";
	constructor(private data: Record<string, unknown>) {}
	async generateStructured(request: LLMRequest): Promise<LLMResult> {
		if (request.purpose === "revise") {
			return {
				data: { ...this.data, category: request.userText.includes("실내화") ? "육아" : "모름" },
				model: this.name,
				elapsedSeconds: 0,
			};
		}
		return { data: this.data, model: this.name, elapsedSeconds: 0 };
	}
}
const BLURRY = {
	is_expense: true,
	merchant: "동네빵집",
	items: ["식빵"],
	amount: 0,
	date: "",
	payment_method: "cash",
	category: "모름",
	amount_evidence: "",
	merchant_evidence: "동네빵집",
};

describe("허용 사용자·온보딩 (FR-01~06, FR-17)", () => {
	it("베타 명단에 없는 사람: 안내는 한 번만 (/start에는 다시), AI는 부르지 않음 (G2-2)", async () => {
		const h = await Harness.create();
		expect((await h.say("안녕", STRANGER)).text).toContain("초대받은 분만");
		expect(await h.send({ text: "안녕" }, STRANGER)).toEqual([]);
		expect((await h.say({ command: "start" }, STRANGER)).text).toContain("초대받은 분만");
		expect(await h.send({ action: "onboard:new" }, STRANGER)).toEqual([]);
		expect(h.usage.events).toEqual([]);
	});

	it("베타 명단 밖: 1:1 대화에서는 내 ID와 복사 버튼, 단톡방에는 ID를 안 보임 (G7)", async () => {
		const h = await Harness.create();
		const group = await h.say({ command: "start" }, STRANGER);
		expect(group.text).not.toContain(STRANGER);
		expect(group.links).toBeUndefined();
		const solo = await h.say({ command: "start", group: false }, STRANGER);
		expect(solo.text).toContain("초대받은 분만");
		expect(solo.text).toContain(`내 ID: ${STRANGER}`);
		expect(solo.links).toEqual([{ label: COPY_ID_LABEL, copy: STRANGER }]);
	});
	it("/help: 연결 전에도, 고급 명령은 [⚙️ 더 보기], 운영자 명령은 운영자에게만 (G5-2)", async () => {
		const h = await Harness.create();
		const help = await h.say({ command: "help" });
		expect(help.text).toContain("📒 공동가계부 쓰는 법");
		expect(help.text).toContain("한국 카드사·은행 문자");
		expect(help.text).not.toContain("/sync");
		const more = await h.press(help, "⚙️");
		expect(more.text).toContain("/sync");
		expect(more.text).toContain("/report"); // 철수는 운영자
		await h.link();
		const other = await h.press(await h.say({ command: "help" }, YEONGHUI), "⚙️", YEONGHUI);
		expect(other.text).toContain("/sheet");
		expect(other.text).not.toContain("/report");
	});
	it("/help·첫 인사: 사용 안내 주소가 있으면 [📖 사용 안내] 링크, 없으면 없음", async () => {
		const h = await Harness.create();
		expect((await h.say({ command: "help" })).links).toBeUndefined();
		expect((await h.say({ command: "start" })).links).toBeUndefined();
		h.agent = h.makeAgent(h.llm, undefined, {}, undefined, {
			guideUrl: "https://bot.example.dev/guide",
		});
		const guide = [{ label: "📖 사용 안내", url: "https://bot.example.dev/guide" }];
		expect((await h.say({ command: "help" })).links).toEqual(guide);
		expect((await h.say({ command: "start" })).links).toEqual(guide);
	});
	it("첫 인사에 한국 전용 안내 (G5-2)", async () => {
		const h = await Harness.create();
		expect((await h.say({ command: "start" })).text).toContain("원화 영수증");
	});
	it("시트가 없으면 첫 메시지에 온보딩", async () => {
		const h = await Harness.create();
		const reply = await h.say("안녕");
		expect(reply.text).toContain("새로 만들까요");
		expect(reply.choices!.map((c) => c.action)).toEqual(["onboard:new", "onboard:have"]);
	});
	it("새 가계부: 템플릿 작성, 기존 탭 보존, 연결 저장", async () => {
		const h = await Harness.create();
		const guide = await h.press(await h.say({ command: "start" }), "✨");
		expect(guide.text).toContain("지출내역 탭");
		expect(guide.text).toContain("bot@example.iam.gserviceaccount.com");
		expect((await h.say(SHEET_URL)).text).toContain("준비 완료");
		expect(h.api.titles()).toEqual(["일일 가계부", CATEGORY_TAB, LEDGER_TAB]);
		expect(h.data.link).toMatchObject({
			sheetId: SHEET_ID,
			ledgerTab: LEDGER_TAB,
			linkedBy: "철수",
		});
	});
	it("새로 만들기: 템플릿이 있으면 사본 만들기 링크 + 이메일 복사 버튼 (G4)", async () => {
		const h = await Harness.create();
		h.agent = h.makeAgent(h.llm, undefined, {}, "TEMPLATE123");
		const guide = await h.press(await h.say({ command: "start" }), "✨");
		expect(guide.links).toEqual([
			{
				label: "📄 가계부 사본 만들기",
				url: "https://docs.google.com/spreadsheets/d/TEMPLATE123/copy",
			},
			{ label: "📋 공유할 이메일 복사", copy: "bot@example.iam.gserviceaccount.com" },
		]);
		expect(guide.text).toContain("[사본 만들기]");
		expect(guide.text).not.toContain("sheets.new");
		expect((await h.say(SHEET_URL)).text).toContain("준비 완료");
	});
	it("템플릿이 없으면 빈 시트 안내, 쓰던 가계부는 이메일 복사 버튼만 (G4)", async () => {
		const h = await Harness.create();
		const blank = await h.press(await h.say({ command: "start" }), "✨");
		expect(blank.text).toContain("sheets.new");
		expect(blank.links!.map((l) => l.label)).toEqual(["📋 공유할 이메일 복사"]);
		h.agent = h.makeAgent(h.llm, undefined, {}, "TEMPLATE123");
		const have = await h.press(await h.say({ command: "start" }), "📄");
		expect(have.links!.map((l) => l.label)).toEqual(["📋 공유할 이메일 복사"]);
	});
	it("기존 가계부 안내에는 템플릿 미리보기가 없음", async () => {
		const h = await Harness.create();
		const guide = await h.press(await h.say({ command: "start" }), "📄");
		expect(guide.text).not.toContain("지출내역 탭");
		expect(guide.text).toContain("공유");
	});
	it("잘못된 주소·공유 안 된 시트는 안내하고 계속 기다림 (EX-07)", async () => {
		const h = await Harness.create();
		await h.press(await h.say({ command: "start" }), "✨");
		expect((await h.say("가계부 여기 있어")).text).toContain("주소가 아닌 것 같아요");
		const original = h.api.listSheets.bind(h.api);
		h.api.listSheets = async () => {
			throw new (await import("../src/core/google.ts")).SheetAccessDenied(
				"시트를 열 수 없어요. 공유해 주세요",
			);
		};
		expect((await h.say(SHEET_URL)).text).toContain("공유");
		h.api.listSheets = original;
		expect((await h.say(SHEET_URL)).text).toContain("준비 완료");
	});
	it("/sheet: 연결된 시트와 다시 연결", async () => {
		const h = await linked();
		const info = await h.say({ command: "sheet" });
		expect(info.text).toContain(SHEET_ID);
		expect((await h.press(info, "🔄")).text).toContain("공유");
	});
	it("저장했다 다시 불러와도 이어짐 (재시작)", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		h.agent = h.makeAgent(new DownLLM()); // 프로그램 재시작
		expect((await h.press(card, "✅")).text).toContain("기록했어요");
	});
});

describe("기본 흐름 (시나리오 ②③)", () => {
	it("카드 문자 → 확인 카드 → 기록 → 오늘 총지출", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		expect(card.text).toContain("이렇게 기록할까요");
		expect(card.text).toContain('근거: "10,000원"');
		expect(card.choices!.map((c) => c.label)).toEqual(["✅ 기록", "✏️ 수정", "❌ 취소"]);
		expect((await h.press(card, "✅")).text).toBe(
			"기록했어요 ✅\n오늘 총지출: 10,000원 (철수 10,000 / 영희 0)",
		);
		expect(h.ledgerRows()).toEqual([
			[
				"2025-11-30",
				"철수",
				"카드(삼성1234)",
				"맥도날드",
				"외식",
				"10,000",
				"10,000원 / 11/30 18:00 / 맥도날드",
				"2025-11-30 18:05",
				"철수",
			],
		]);
	});
	it("영희의 영수증 사진, 결제자별 합계", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const card = await h.say({ image: photo("receipt_happy_mart.png") }, YEONGHUI);
		expect(card.text).toContain("👤 영희");
		expect(card.text).toContain("💵 현금");
		expect((await h.press(card, "✅", YEONGHUI)).text).toContain(
			"오늘 총지출: 17,800원 (철수 10,000 / 영희 7,800)",
		);
	});
	it("누가 눌러도 되고 입력자는 누른 사람", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt"), CHEOLSU), "✅", YEONGHUI);
		const row = h.ledgerRows()[0];
		expect([row[1], row[8]]).toEqual(["철수", "영희"]);
	});
	it("취소 버튼·두 번 누르기·지출 아님·카드 둘 독립", async () => {
		const h = await linked();
		expect((await h.press(await h.say(sample("card_mcdonalds.txt")), "❌")).text).toBe(
			"기록하지 않았어요.",
		);
		const card = await h.say(sample("card_mcdonalds.txt"));
		await h.press(card, "✅");
		expect((await h.press(card, "✅")).text).toContain("만료된 요청");
		expect((await h.say("오늘 저녁 뭐 먹지?")).text).toContain("지출 내역이 아닌 것 같아요");
		const first = await h.say(sample("card_mcdonalds.txt"));
		const second = await h.say(sample("kakao_shinhan_kidsmall.txt"));
		await h.press(second, "✅");
		await h.press(first, "❌");
		expect(h.ledgerRows().map((r) => r[3])).toEqual(["맥도날드", "아이옷몰"]);
	});
	it("기록한 뒤 시트를 다시 읽지 못하면: 기록했다고 알리고 [기록] 버튼은 주지 않음 (G3-2)", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		const { SheetError } = await import("../src/core/google.ts");
		h.api.batchGetValues = async () => {
			throw new SheetError("지금 구글 시트 요청이 많아서 잠시 막혔어요");
		};
		const done = await h.press(card, "✅");
		expect(done.text).toContain("기록했어요 ✅");
		expect(done.text).toContain("합계는 못 보여 드려요");
		expect(done.choices ?? []).toEqual([]);
		expect(h.ledgerRows()).toHaveLength(1);
		expect((await h.press(card, "✅")).text).toContain("만료된 요청"); // 두 번 기록되지 않음
	});
});

describe("빠진 값·수정 (EX-02, EX-03, FR-13)", () => {
	it("금액 → 날짜 → 분류를 하나씩 묻고, 지난 날짜 확인 (EX-04)", async () => {
		const h = await linked(new ScriptedDraftLLM(BLURRY));
		expect((await h.say({ image: photo("receipt_happy_mart.png") })).text).toContain(
			"금액을 못 읽었어요",
		);
		expect((await h.say("몰라")).text).toContain("금액을 알아듣지 못했어요");
		expect((await h.say("4,500원")).text).toContain("날짜를 못 읽었어요");
		expect((await h.say("어제")).text).toContain("품목(분류)을 잘 모르겠어요");
		const confirm = await h.say("아이 실내화");
		expect(confirm.text).toContain("🏷 육아");
		expect(confirm.text).toContain("📌 오늘이 아닌 11/29 지출이에요");
		expect(confirm.choices![0].label).toBe("✅ 11/29로 기록");
		expect((await h.press(confirm, "✅")).text).toContain("11/29 지출로 기록");
		const row = h.ledgerRows()[0];
		expect([row[0], row[4], row[5], row[6]]).toEqual([
			"2025-11-29",
			"육아",
			"4,500",
			"동네빵집 / 직접 입력: 4,500원",
		]);
	});
	it("분류 버튼, 분류 이름 직접 입력, 다시 묻기", async () => {
		const h = await linked();
		const ask = await h.say(sample("card_coupang.txt")); // 쿠팡 → 분류 모름
		expect(ask.choices!.map((c) => c.label)).not.toContain("✅ 기록");
		const confirm = await h.press(ask, "육아");
		expect(confirm.choices!.map((c) => c.label)).toEqual(["✅ 기록", "✏️ 수정", "❌ 취소"]);
		await h.say(sample("card_coupang.txt"));
		expect((await h.say("생활용품")).text).toContain("🏷 생활용품");
		const h2 = await linked(new ScriptedDraftLLM({ ...BLURRY, amount: 4500, date: "2025-11-30" }));
		await h2.say({ image: photo("receipt_happy_mart.png") });
		expect((await h2.say("그냥 이것저것")).text).toContain("어떤 분류인지 모르겠어요");
	});
	it("자유 수정, 수정 대기 중 새 카드 문자는 새 지출", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✏️");
		const revised = await h.say("분류는 육아야");
		expect(revised.text).toContain("🏷 육아");
		await h.press(revised, "✏️");
		const fresh = await h.say(sample("card_mcdonalds.txt"));
		expect(fresh.text).toContain("맥도날드");
	});
	it("묻는 중 취소하면 더 기다리지 않음", async () => {
		const h = await linked();
		expect((await h.press(await h.say(sample("card_coupang.txt")), "❌")).text).toBe(
			"기록하지 않았어요.",
		);
		expect((await h.say("생활용품")).text).toContain("지출 내역이 아닌");
	});
});

describe("중복·승인취소·금액 확인 (EX-05, EX-06, EX-11)", () => {
	it("같은 결제 두 번 → 사용자가 정함", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const q = await h.press(await h.say(sample("card_mcdonalds.txt"), YEONGHUI), "✅", YEONGHUI);
		expect(q.text).toContain("맥도날드 10,000원 · 철수 기록(18:05)");
		expect((await h.press(q, "같은 결제예요", YEONGHUI)).text).toContain("이미 기록된 내역이라");
		const q2 = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect((await h.press(q2, "다른 결제예요")).text).toContain("오늘 총지출: 20,000원");
	});
	it("승인취소: 원래 분류 이어받고 원래 내역 삭제", async () => {
		const h = await linked();
		await h.press(await h.press(await h.say(sample("card_coupang.txt")), "생활용품"), "✅");
		const q = await h.say(sample("card_coupang_cancel.txt"));
		expect(q.text).toContain("🏷 생활용품");
		expect(q.text).toContain("원래 결제 기록: 11/30 쿠팡 32,000원 (2번째 줄)");
		expect(q.choices!.map((c) => c.label)).toEqual([
			"🗑 원래 내역 삭제",
			"➖ -32,000원으로 기록",
			"❌ 그냥 두기",
		]);
		expect((await h.press(q, "🗑")).text).toContain("원래 내역(11/30 쿠팡 32,000원)을 지웠어요");
		expect(h.ledgerRows()).toEqual([]);
	});
	it("승인취소: 마이너스 기록, 중복으로 보지 않음 / 원래 기록 없음", async () => {
		const h = await linked();
		await h.press(await h.press(await h.say(sample("card_coupang.txt")), "생활용품"), "✅");
		const done = await h.press(await h.say(sample("card_coupang_cancel.txt")), "➖");
		expect(done.text).toContain("오늘 총지출: 0원");
		expect(h.ledgerRows().map((r) => r[5])).toEqual(["32,000", "-32,000"]);
		const h2 = await linked();
		const q = await h2.press(await h2.say(sample("card_coupang_cancel.txt")), "생활용품");
		expect(q.text).toContain("원래 결제 기록은 찾지 못했어요");
	});
	it("금액이 근거와 다르면 경고", async () => {
		const h = await linked(
			new ScriptedDraftLLM({
				...BLURRY,
				amount: 6000,
				date: "2025-11-30",
				category: "의료",
				amount_evidence: "합계 8,500",
			}),
		);
		expect((await h.say({ image: photo("receipt_happy_mart.png") })).text).toContain(
			"⚠️ 금액이 근거 문구의 숫자와 달라요",
		);
	});
});

describe("LLM 오류 (EX-08)·처리 중 표시 (FR-16, FR-21)", () => {
	it("영수증은 안내, 카드 문자는 분류만 ❓로 진행", async () => {
		const h = await linked(new DownLLM());
		expect((await h.say({ image: photo("receipt_happy_mart.png") })).text).toBe(
			"지금 처리하지 못했어요. 잠시 후 다시 보내주세요.",
		);
		const card = await h.say(sample("card_mcdonalds.txt"));
		expect(card.text).toContain("10,000원");
		expect(card.text).toContain("품목(분류)을 잘 모르겠어요");
	});
	it("처리 중 표시는 연결 후 사진에만, 처리 중이면 순서 안내, 낯선 사람에겐 없음", async () => {
		const h = await Harness.create();
		const msg = { chatKey: CHAT, userKey: CHEOLSU, image: photo("receipt_happy_mart.png") };
		expect(h.agent.progressText(msg, h.data, false)).toBeNull();
		await h.link();
		expect(h.agent.progressText(msg, h.data, false)).toContain("영수증 읽는 중");
		expect(
			h.agent.progressText({ ...msg, image: undefined, text: "hi" }, h.data, false),
		).toBeNull();
		expect(h.agent.progressText({ ...msg, image: undefined, text: "hi" }, h.data, true)).toBe(
			"⏳ 앞의 내역을 읽고 있어요. 순서대로 처리할게요.",
		);
		expect(h.agent.progressText({ ...msg, userKey: STRANGER }, h.data, true)).toBeNull();
	});
});

describe("사용 기록·보고서 (7단계)", () => {
	it("결과·물어본 값·고친 값만 남기고 결제 내용은 남기지 않음", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		await h.press(await h.say(sample("card_mcdonalds.txt")), "❌");
		await h.say("오늘 저녁 뭐 먹지?");
		await h
			.press(await h.say(sample("card_coupang.txt")), "생활용품")
			.then((r) => h.press(r, "✅"));
		expect(h.usage.events.map((e) => [e.outcome, e.source, e.asked, e.touched])).toEqual([
			["recorded", "card_text", [], []],
			["cancelled", "card_text", [], []],
			["not_expense", "text", [], []],
			["recorded", "card_text", ["category"], ["category"]],
		]);
		const raw = JSON.stringify(h.usage.events);
		for (const secret of ["맥도날드", "10000", "1234", "삼성", "쿠팡"])
			expect(raw).not.toContain(secret);
	});
	it("/report", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const report = await h.say({ command: "report" });
		expect(report.text).toContain("기록 1건 중 그대로 1건 → 100% ⏳ 판단 보류");
		expect(report.text).toContain("오늘 Workers AI 사용량");
	});
});

describe("오래된 확인 카드 정리 (R1)", () => {
	const later = (ms: number) => new Date(NOW.getTime() + ms);

	it("7일이 지나면 초안을 지우고, 그 카드의 버튼은 만료 안내", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		expect(Object.keys(h.data.drafts)).toHaveLength(1);
		h.at = later(DRAFT_TTL_MS + 60_000);
		expect((await h.press(card, "✅")).text).toContain("만료된 요청");
		expect(h.data.drafts).toEqual({});
		expect(h.ledgerRows()).toHaveLength(0);
	});
	it("7일 안이면 그대로 기록", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		h.at = later(DRAFT_TTL_MS - 60_000);
		expect((await h.press(card, "✅")).text).toContain("기록했어요");
	});
	it("답을 기다리던 초안이 지워지면 기다림도 끝", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		await h.press(card, "✏️");
		expect(h.data.awaitingCorrection).not.toBeNull();
		h.at = later(DRAFT_TTL_MS + 60_000);
		await h.say("오늘 저녁 뭐 먹지?");
		expect(h.data.awaitingCorrection).toBeNull();
	});
	it("예전에 저장된 초안(만든 시각 없음)은 지금부터 7일", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		for (const d of Object.values(h.data.drafts)) delete d.createdAt;
		h.at = later(DRAFT_TTL_MS + 60_000);
		expect((await h.press(card, "✅")).text).toContain("기록했어요");
	});
});

describe("수입 기록 (E2)", () => {
	const incomeRows = (h: Harness) => h.api.tab(INCOME_TAB).grid.slice(1);

	it("입금 문자 → 수입 확인 카드 → 수입내역 탭에 기록 → 이번 달 수입", async () => {
		const h = await linked();
		const card = await h.say(sample("deposit_kb_salary.txt"));
		expect(card.text).toContain("💰 수입으로 이렇게 기록할까요");
		expect(card.text).toContain("🏦 입금(국민)");
		expect(card.text).toContain("💼 ○○전자급여");
		expect(card.text).toContain("📌 오늘이 아닌 11/25 수입이에요.");
		expect(h.api.titles()).not.toContain(INCOME_TAB); // 기록 전에는 탭을 만들지 않음
		expect((await h.press(card, "✅")).text).toBe(
			"수입 기록했어요 ✅ (11/25 수입으로 기록)\n11월 수입: 3,800,000원 (철수 3,800,000 / 영희 0)",
		);
		expect(incomeRows(h)).toEqual([
			[
				"2025-11-25",
				"철수",
				"입금(국민)",
				"○○전자급여",
				"급여",
				"3,800,000",
				"3,800,000 / 11/25 09:01 / ○○전자급여",
				"2025-11-30 18:05",
				"철수",
			],
		]);
		expect(h.ledgerRows()).toEqual([]); // 지출내역에는 안 들어감
	});
	it("수입은 오늘 총지출에 안 섞이고, 지출은 수입 합계에 안 섞임", async () => {
		const h = await linked();
		const ask = await h.say(sample("deposit_shinhan_transfer.txt"), YEONGHUI);
		await h.press(await h.press(ask, "용돈", YEONGHUI), "✅", YEONGHUI);
		expect((await h.press(await h.say(sample("card_mcdonalds.txt")), "✅")).text).toContain(
			"오늘 총지출: 10,000원 (철수 10,000 / 영희 0)",
		);
	});
	it("분류를 모르면 수입 분류 버튼으로 묻기", async () => {
		const h = await linked();
		const ask = await h.say(sample("deposit_shinhan_transfer.txt"), YEONGHUI);
		expect(ask.text).toContain("어떤 수입인지 모르겠어요");
		expect(ask.choices!.map((c) => c.label)).toEqual([
			"급여",
			"상여",
			"용돈",
			"이자",
			"환급",
			"기타 수입",
			"❌ 취소",
		]);
		const card = await h.press(ask, "용돈", YEONGHUI);
		expect(card.text).toContain("🏷 용돈");
		expect((await h.press(card, "✅", YEONGHUI)).text).toContain(
			"11월 수입: 500,000원 (철수 0 / 영희 500,000)",
		);
		expect(incomeRows(h)[0].slice(1, 6)).toEqual([
			"영희",
			"입금(신한)",
			"홍길동",
			"용돈",
			"500,000",
		]);
	});
	it("분류표 C열의 수입 분류를 버튼으로 씀", async () => {
		const h = await linked();
		h.api.tab(CATEGORY_TAB).grid[0][2] = "수입 분류";
		h.api.tab(CATEGORY_TAB).grid.forEach((row, i) => {
			if (i > 0) row[2] = "";
		});
		h.api.tab(CATEGORY_TAB).grid[1][2] = "부업";
		const ask = await h.say(sample("deposit_shinhan_transfer.txt"));
		expect(ask.choices!.map((c) => c.label)).toEqual(["부업", "❌ 취소"]);
	});
	it("'월급 380만원 들어왔어' → 날짜 묻기 → 기록", async () => {
		const h = await linked();
		const ask = await h.say(sample("income_salary_chat.txt"));
		expect(ask.text).toContain("언제 받은 돈인가요");
		const card = await h.say("오늘");
		expect(card.text).toContain("💰 3,800,000원");
		expect(card.text).not.toContain("⚠️ 금액이 근거"); // '380만원'도 같은 금액으로 봄
		expect((await h.press(card, "✅")).text).toBe(
			"수입 기록했어요 ✅\n11월 수입: 3,800,000원 (철수 3,800,000 / 영희 0)",
		);
		expect(incomeRows(h)[0].slice(0, 6)).toEqual([
			"2025-11-30",
			"철수",
			"입금",
			"",
			"급여",
			"3,800,000",
		]);
	});
	it("같은 날·같은 금액 수입은 중복인지 물어봄", async () => {
		const h = await linked();
		await h.press(await h.say(sample("deposit_kb_salary.txt")), "✅");
		const dup = await h.press(await h.say(sample("deposit_kb_salary.txt")), "✅");
		expect(dup.text).toContain("같은 입금인가요");
		await h.press(dup, "같은 입금이에요");
		expect(incomeRows(h)).toHaveLength(1);
	});
	it("수정: 지출 → 수입 (분류는 수입 분류로 다시 묻고, 카드사는 은행이 아님)", async () => {
		const h = await linked();
		const card = await h.say(sample("card_mcdonalds.txt"));
		await h.press(card, "✏️");
		const ask = await h.say("이건 수입이야");
		expect(ask.text).toContain("어떤 수입인지 모르겠어요");
		expect(ask.text).toContain("🏦 입금");
		expect(ask.text).not.toContain("입금(삼성)");
		const done = await h.press(await h.press(ask, "환급"), "✅");
		expect(done.text).toContain("11월 수입: 10,000원");
		expect(h.ledgerRows()).toEqual([]);
		expect(incomeRows(h)[0][4]).toBe("환급");
	});
	it("수정: 수입 → 지출", async () => {
		const h = await linked();
		await h.press(await h.say(sample("deposit_kb_salary.txt")), "✏️");
		const ask = await h.say("지출이야");
		expect(ask.text).toContain("품목(분류)을 잘 모르겠어요");
		expect(ask.choices![0].label).toBe("장보기");
		await h.press(await h.press(ask, "기타"), "✅");
		expect(h.ledgerRows()[0][5]).toBe("3,800,000");
		expect(h.api.titles()).not.toContain(INCOME_TAB);
	});
	it("사용 기록: 입금 문자는 deposit_text", async () => {
		const h = await linked();
		await h.press(await h.say(sample("deposit_kb_salary.txt")), "✅");
		expect((await h.usage.read()).at(-1)!.source).toBe("deposit_text");
	});
	it("확인 질문 중에 입금 문자가 오면 새 내역으로 처리", async () => {
		const h = await linked();
		await h.say(sample("income_salary_chat.txt")); // 날짜 묻는 중
		const card = await h.say(sample("deposit_kb_salary.txt"));
		expect(card.text).toContain("○○전자급여");
	});
});

describe("기록 삭제 (F1)", () => {
	const incomeRows = (h: Harness) => h.api.tab(INCOME_TAB).grid.slice(1);

	it("기록 직후 [↩️ 방금 기록 취소] → 확인 → 지움, 같은 버튼은 다시 못 씀", async () => {
		const h = await linked();
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(done.choices!.map((c) => c.label)).toEqual(["↩️ 방금 기록 취소"]);
		const ask = await h.press(done, "↩️");
		expect(ask.text).toContain("이 지출 기록을 지울까요?");
		expect(ask.text).toContain("🏪 맥도날드  🏷 외식  💰 10,000원");
		expect(h.ledgerRows()).toHaveLength(1); // 확인 전에는 안 지움
		expect((await h.press(ask, "🗑")).text).toBe(
			"지웠어요 🗑 (11/30 맥도날드 10,000원)\n오늘 총지출: 0원 (철수 0 / 영희 0)",
		);
		expect(h.ledgerRows()).toEqual([]);
		expect((await h.press(ask, "🗑")).text).toContain("만료된 요청");
	});
	it("그대로 두기 → 안 지움", async () => {
		const h = await linked();
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect((await h.press(await h.press(done, "↩️"), "그대로")).text).toBe("지우지 않았어요.");
		expect(h.ledgerRows()).toHaveLength(1);
	});
	it("/delete: 최근 기록 순서, 수입은 💰, 잇달아 지워도 맞는 줄", async () => {
		const h = await linked();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		h.at = new Date(NOW.getTime() + 60_000);
		await h.press(await h.say(sample("kakao_shinhan_kidsmall.txt")), "✅");
		h.at = new Date(NOW.getTime() + 120_000);
		await h.press(await h.say(sample("deposit_kb_salary.txt")), "✅");
		const list = await h.say({ command: "delete" });
		expect(list.text).toContain("어떤 기록을 지울까요?");
		const labels = list.choices!.map((c) => c.label);
		expect(labels[0]).toBe("💰 11/25 ○○전자급여 3,800,000원");
		expect(labels[1]).toContain("아이옷몰");
		expect(labels[2]).toBe("11/30 맥도날드 10,000원");
		expect(labels.at(-1)).toBe("❌ 그만두기");
		// 맥도날드(2번째 줄)를 먼저 지우면 아이옷몰 줄 번호가 밀림 → 그래도 아이옷몰을 지움
		await h.press(await h.press(list, "11/30 맥도날드"), "🗑");
		await h.press(await h.press(list, labels[1]), "🗑");
		expect(h.ledgerRows()).toEqual([]);
		const income = await h.press(await h.press(list, "💰"), "🗑");
		expect(income.text).toBe(
			"지웠어요 🗑 (💰 11/25 ○○전자급여 3,800,000원)\n11월 수입: 0원 (철수 0 / 영희 0)",
		);
		expect(incomeRows(h)).toEqual([]);
	});
	it("/delete: 10건까지만, 기록이 없으면 안내, 그만두기", async () => {
		const h = await linked();
		expect((await h.say({ command: "delete" })).text).toBe("지울 기록이 없어요.");
		for (let i = 0; i < 12; i++) {
			h.api
				.tab(LEDGER_TAB)
				.grid.push([
					"2025-11-30",
					"철수",
					"현금",
					`가게${i}`,
					"외식",
					"1000",
					"",
					`2025-11-30 10:${String(i).padStart(2, "0")}`,
					"철수",
				]);
		}
		const list = await h.say({ command: "delete" });
		expect(list.choices).toHaveLength(11);
		expect(list.choices![0].label).toContain("가게11");
		expect((await h.press(list, "❌ 그만두기")).text).toBe("지우지 않았어요.");
	});
	it("그사이 시트에서 그 줄을 고쳤으면 지우지 않음", async () => {
		const h = await linked();
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		const ask = await h.press(done, "↩️");
		h.api.tab(LEDGER_TAB).grid[1][4] = "생활용품";
		expect((await h.press(ask, "🗑")).text).toContain("시트 내용이 바뀌어서 지우지 않았어요");
		expect(h.ledgerRows()).toHaveLength(1);
	});
	it("시트가 연결되지 않았으면 /delete는 온보딩", async () => {
		const h = await Harness.create();
		expect((await h.say({ command: "delete" })).text).toContain("새로 만들까요");
	});
});

describe("주간 보고서 (F2)", () => {
	// NOW = 2025-11-30 일요일 → 지난 11/23(일) ~ 11/29(토)
	const addRow = (h: Harness, date: string, payer: string, category: string, amount: string) =>
		h.api
			.tab(LEDGER_TAB)
			.grid.push([date, payer, "현금", "가게", category, amount, "", `${date} 10:00`, payer]);

	it("/weekly: 지난 일~토 부부 합계, 분류별, AI 한마디", async () => {
		const h = await linked();
		addRow(h, "2025-11-23", "철수", "외식", "30,000");
		addRow(h, "2025-11-29", "영희", "장보기", "50,000");
		addRow(h, "2025-11-30", "철수", "외식", "99,000"); // 오늘(일요일)은 다음 주
		addRow(h, "2025-11-18", "영희", "외식", "20,000"); // 지난주
		const text = (await h.say({ command: "weekly" })).text;
		expect(text).toBe(
			[
				"📊 주간 가계부 (11/23 일 ~ 11/29 토)",
				"총지출 80,000원 (2건) · 지난주보다 60,000원 늘었어요 (+300%)",
				"🏷 분류별 (지난주 대비)",
				"• 장보기 50,000원 (+50,000)",
				"• 외식 30,000원 (+10,000)",
				"💬 외식이 조금 늘었어요.",
			].join("\n"),
		);
	});
	it("기록이 없으면 AI 없이 안내, 시트가 없으면 온보딩", async () => {
		const h = await linked();
		expect((await h.say({ command: "weekly" })).text).toContain("지난주에는 기록된 지출이 없어요");
		const fresh = await Harness.create();
		expect((await fresh.say({ command: "weekly" })).text).toContain("새로 만들까요");
	});
});
