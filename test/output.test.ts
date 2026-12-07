/** 출력 변환 (D1): 출력설정 파싱, 대응 적용, 같이장부 줄만 다시 쓰기, 대화 흐름 연결 */
import { describe, expect, it } from "vite-plus/test";
import type { LedgerRecord } from "../src/core/ledger.ts";
import {
	DEFAULT_OUTPUT_CONFIG_ROWS,
	OUTPUT_CONFIG_TAB,
	OutputConfigError,
	OutputSheet,
	parseOutputConfig,
	planSync,
	toOutputRow,
} from "../src/core/output.ts";
import { CATEGORY_TAB, LEDGER_TAB, LedgerSheet } from "../src/core/sheets.ts";
import { LEDGER_COLUMNS } from "../src/core/models.ts";
import { FakeSheetsApi } from "./fakeSheetsApi.ts";
import { Harness, sample } from "./harness.ts";

const config = parseOutputConfig(DEFAULT_OUTPUT_CONFIG_ROWS);
const CATS = { 장보기: "식비", 외식: "외식/카페" };
const OUT = "일일 가계부";
const HEAD = ["", "날짜", "구분", "사용자", "카테고리", "내역", "결제수단", "금액", "메모"];

const record = (o: Partial<LedgerRecord> = {}): LedgerRecord => ({
	rowNumber: 2,
	date: "2026-12-06",
	payer: "철수",
	paymentMethod: "카드(삼성1234)",
	merchantItems: "맥도날드",
	category: "외식",
	amount: 10000,
	evidence: "",
	enteredAt: "2026-12-06 18:05",
	enteredBy: "철수",
	...o,
});

/** 대시보드 몇 줄 + 머리글(3행) + 직접 쓴 수입 줄이 있는 출력 탭 */
const outputTab = () => [
	["", "🏡 부부 공동 일일 가계부"],
	["", "카테고리", "목표 예산", "실제 지출"],
	HEAD,
	["", "2026-12-01", "수입", "남편", "급여", "12월 월급", "공동계좌이체", "3800000", "정기 급여"],
];

describe("출력설정 파싱", () => {
	it("기본값", () => {
		expect(config.tab).toBe(OUT);
		expect(config.columns.map((c) => c.header)).toEqual(HEAD.slice(1));
		expect(config.payerMap).toEqual({ 철수: "남편", 영희: "아내" });
		expect(config.paymentRules[0]).toEqual({ contains: "현금", payer: "", value: "현금" });
	});
	it("빠진 항목·표시 글자와 안 맞는 표시 열은 알려 줌", () => {
		expect(() => parseOutputConfig([["[기본]"]])).toThrow(OutputConfigError);
		const bad = DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => (r[0] === "메모" ? ["메모", "{원문}"] : r));
		expect(() => parseOutputConfig(bad)).toThrow(/같이장부 줄을 알아볼/);
	});
});

describe("한 줄 변환", () => {
	it("사용자·분류·결제수단 대응", () => {
		expect(toOutputRow(record(), config, CATS)).toEqual([
			"2026-12-06",
			"지출",
			"남편",
			"외식/카페",
			"맥도날드",
			"남편카드",
			10000,
			"같이장부",
		]);
		const yeonghui = toOutputRow(
			record({ payer: "영희", paymentMethod: "현금", category: "육아" }),
			config,
			CATS,
		);
		expect(yeonghui.slice(2, 6)).toEqual(["아내", "기타 지출", "맥도날드", "현금"]); // 대응 없는 분류
	});
	it("위에서부터 처음 맞는 결제수단 규칙 (공동카드), 모르는 값은 그대로", () => {
		const shared = {
			...config,
			paymentRules: [{ contains: "1234", payer: "", value: "공동카드" }, ...config.paymentRules],
		};
		expect(toOutputRow(record(), shared, CATS)[5]).toBe("공동카드");
		expect(toOutputRow(record({ paymentMethod: "모름" }), config, CATS)[5]).toBe("모름");
	});
	it("수식으로 실행될 글자는 막고, 여러 자리표시는 이어 붙임", () => {
		expect(toOutputRow(record({ merchantItems: "=HACK()" }), config, CATS)[4]).toBe("'=HACK()");
		const memo = { ...config, columns: [{ header: "메모", template: "같이장부 {입력자}" }] };
		expect(toOutputRow(record(), memo, CATS)).toEqual(["같이장부 철수"]);
	});
});

describe("다시 쓰기 계획", () => {
	it("머리글을 찾아 직접 쓴 줄은 두고 빈 줄에 채움", () => {
		const plan = planSync(outputTab(), [toOutputRow(record(), config, CATS)], config);
		expect(plan.written).toBe(1);
		expect(new Set(plan.writes.map((w) => w.row))).toEqual(new Set([4])); // 수입 줄(3) 다음
		expect(plan.sort).toMatchObject({ startRow: 3, startCol: 1, endCol: 9, dateCol: 1 });
	});
	it("머리글이 없으면 알려 줌", () => {
		expect(() => planSync([["아무거나"]], [], config)).toThrow(/머리글/);
	});
	it("기록이 줄면 남는 같이장부 줄은 대응된 열만 비움", () => {
		const table = [
			...outputTab(),
			["", "2026-12-06", "지출", "남편", "식비", "x", "현금", "1", "같이장부"],
		];
		const plan = planSync(table, [], config);
		expect(plan.cleared).toBe(1);
		expect(plan.writes.every((w) => w.row === 4 && w.value === "")).toBe(true);
		expect(plan.writes).toHaveLength(8);
	});
});

describe("시트 동기화", () => {
	const setup = (extra: Record<string, string[][]> = {}) => {
		const api = new FakeSheetsApi({
			[LEDGER_TAB]: [
				[...LEDGER_COLUMNS],
				[
					"2026-12-06",
					"철수",
					"카드(삼성1234)",
					"맥도날드",
					"외식",
					"10,000",
					"",
					"2026-12-06 18:05",
					"철수",
				],
				[
					"2026-12-02",
					"영희",
					"현금",
					"이마트",
					"장보기",
					"52,000",
					"",
					"2026-12-02 10:00",
					"영희",
				],
			],
			[CATEGORY_TAB]: [
				["분류", "가계부 분류"],
				["장보기", "식비"],
				["외식", "외식/카페"],
			],
			[OUT]: outputTab(),
			[OUTPUT_CONFIG_TAB]: DEFAULT_OUTPUT_CONFIG_ROWS,
			...extra,
		});
		const sync = () => new OutputSheet(api, "ID", new LedgerSheet(api, "ID")).sync();
		return { api, sync };
	};

	it("지출내역 → 일일 가계부, 날짜순 정렬, 직접 쓴 수입 줄 보존", async () => {
		const { api, sync } = setup();
		expect(await sync()).toEqual({ tab: OUT, written: 2, cleared: 0 });
		const rows = api
			.tab(OUT)
			.grid.slice(3)
			.map((r) => r.slice(1, 9));
		expect(rows).toEqual([
			["2026-12-01", "수입", "남편", "급여", "12월 월급", "공동계좌이체", "3800000", "정기 급여"],
			["2026-12-02", "지출", "아내", "식비", "이마트", "현금", "52000", "같이장부"],
			["2026-12-06", "지출", "남편", "외식/카페", "맥도날드", "남편카드", "10000", "같이장부"],
		]);
		expect(api.tab(OUT).grid[0]).toEqual(["", "🏡 부부 공동 일일 가계부"]); // 대시보드는 그대로
	});
	it("다시 해도 같은 결과, 지출내역에서 지우면 출력에서도 사라짐", async () => {
		const { api, sync } = setup();
		await sync();
		await sync();
		expect(api.tab(OUT).grid.filter((r) => r[8] === "같이장부")).toHaveLength(2);
		api.tab(LEDGER_TAB).grid.splice(1, 1); // 맥도날드 삭제
		expect(await sync()).toEqual({ tab: OUT, written: 1, cleared: 1 });
		const memos = api
			.tab(OUT)
			.grid.slice(3)
			.map((r) => r[5] ?? "");
		expect(memos.filter(Boolean)).toEqual(["12월 월급", "이마트"]);
	});
	it("출력설정 탭이 없으면 아무것도 안 함", async () => {
		const { api, sync } = setup();
		api.tabs = api.tabs.filter((t) => t.title !== OUTPUT_CONFIG_TAB);
		expect(await sync()).toBeNull();
		expect(api.valueWrites).toBe(0);
	});
	it("출력 탭이 없으면 알려 줌", async () => {
		const { api, sync } = setup();
		api.tabs = api.tabs.filter((t) => t.title !== OUT);
		await expect(sync()).rejects.toThrow(/일일 가계부/);
	});
});

describe("대화 흐름", () => {
	const linkedWithOutput = async () => {
		const h = await Harness.create();
		await h.link();
		h.api.tab(OUT).grid = outputTab();
		h.api.tabs.push({
			title: OUTPUT_CONFIG_TAB,
			sheetId: 900,
			grid: DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		});
		h.api.tab(CATEGORY_TAB).grid = [
			["분류", "가계부 분류"],
			["외식", "외식/카페"],
		];
		return h;
	};

	it("기록하면 일일 가계부에도 반영", async () => {
		const h = await linkedWithOutput();
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(done.text).toContain("기록했어요");
		expect(done.text).not.toContain("⚠️");
		const out = h.api.tab(OUT).grid.find((r) => r[8] === "같이장부")!;
		expect(out.slice(2, 4)).toEqual(["지출", "남편"]);
		expect(out[7]).toBe("10000");
	});
	it("기록 한 번에 지출내역은 두 번만 읽음 (중복 확인 + 기록 뒤)", async () => {
		const h = await linkedWithOutput();
		const card = await h.say(sample("card_mcdonalds.txt"));
		h.api.reads = [];
		await h.press(card, "✅");
		expect(h.api.reads.filter((r) => r.startsWith(`'${LEDGER_TAB}'`))).toHaveLength(2);
		expect(h.api.tab(OUT).grid.some((r) => r[8] === "같이장부")).toBe(true);
	});
	it("출력이 실패해도 기록은 성공, /sync 안내", async () => {
		const h = await linkedWithOutput();
		h.api.tab(OUT).grid = [["머리글 없음"]];
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(done.text).toContain("기록했어요");
		expect(done.text).toContain("일일 가계부 반영은 실패");
		expect(done.text).toContain("/sync");
		expect(h.ledgerRows()).toHaveLength(1);
	});
	it("/sync: 결과 안내, 출력설정 없으면 설명", async () => {
		const h = await linkedWithOutput();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect((await h.say({ command: "sync" })).text).toContain("1건을 다시 반영");
		h.api.tabs = h.api.tabs.filter((t) => t.title !== OUTPUT_CONFIG_TAB);
		expect((await h.say({ command: "sync" })).text).toContain("탭이 없어서");
	});
});
