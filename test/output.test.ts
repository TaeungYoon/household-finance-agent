/** 출력 변환 (D1): 출력설정 파싱, 대응 적용, 같이장부 줄만 다시 쓰기, 대화 흐름 연결 */
import { describe, expect, it } from "vite-plus/test";
import type { LedgerRecord } from "../src/core/ledger.ts";
import {
	DEFAULT_OUTPUT_CONFIG_ROWS,
	withMembers,
	OUTPUT_CONFIG_TAB,
	OutputConfigError,
	OutputSheet,
	hasKind,
	isMonthly,
	monthOfTab,
	monthTabName,
	parseMonth,
	parseOutputConfig,
	planSync,
	toOutputRow,
} from "../src/core/output.ts";
import { CATEGORY_TAB, INCOME_TAB, LEDGER_TAB, LedgerSheet } from "../src/core/sheets.ts";
import { INCOME_COLUMNS, LEDGER_COLUMNS } from "../src/core/models.ts";
import * as fmt from "../src/core/formatter.ts";
import { FakeSheetsApi } from "./fakeSheetsApi.ts";
import { Harness, sample, SHEET_URL, YEONGHUI } from "./harness.ts";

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
		expect(await sync()).toEqual([{ tab: OUT, written: 2, cleared: 0, income: 0 }]);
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
		expect(await sync()).toEqual([{ tab: OUT, written: 1, cleared: 1, income: 0 }]);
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

describe("{멤버1}·{멤버2} (G4: 템플릿 사본)", () => {
	const placeholderRows = () =>
		DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => {
			const [a, b, c] = r;
			if (a === "철수") return ["{멤버1}", b];
			if (a === "영희") return ["{멤버2}", b];
			if (a === "카드" && b === "철수") return ["카드", "{멤버1}", c];
			if (a === "카드" && b === "영희") return ["카드", "{멤버2}", c];
			return [...r];
		});

	it("가계부를 만든 사람이 멤버1, 다음 사람이 멤버2. 실제 이름을 쓴 줄이 우선", () => {
		const parsed = parseOutputConfig(placeholderRows());
		const config = withMembers(parsed, ["민수", "지은"]);
		expect(config.payerMap).toEqual({ 민수: "남편", 지은: "아내" });
		expect(config.paymentRules.filter((r) => r.payer).map((r) => [r.payer, r.value])).toEqual([
			["민수", "남편카드"],
			["지은", "아내카드"],
		]);
		const rows = placeholderRows();
		rows.splice(rows.findIndex((r) => r[0] === "{멤버1}") + 1, 0, ["민수", "아빠"]); // [사용자 대응] 안
		const mixed = parseOutputConfig(rows);
		expect(withMembers(mixed, ["민수"]).payerMap).toEqual({
			민수: "아빠",
			"{멤버2}": "아내", // 아직 두 번째 멤버가 없음
		});
	});
	it("템플릿 사본을 연결하면 누가 남편·아내 자리인지 알려 줌, 보통 시트는 안 알림", async () => {
		const h = await Harness.create();
		h.api.tabs.push({ title: OUTPUT_CONFIG_TAB, sheetId: 900, grid: placeholderRows() });
		await h.press(await h.say({ command: "start" }), "✨");
		const done = (await h.say(SHEET_URL)).text;
		expect(done).toContain("준비 완료");
		expect(done).toContain("가계부를 만든 분(나) → 남편, 다음에 들어온 분 → 아내");

		const plain = await Harness.create();
		plain.api.tabs.push({
			title: OUTPUT_CONFIG_TAB,
			sheetId: 900,
			grid: DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		});
		await plain.press(await plain.say({ command: "start" }), "✨");
		expect((await plain.say(SHEET_URL)).text).not.toContain("👫");
	});
	it("대화 흐름: 템플릿 사본의 출력설정으로 기록하면 남편·아내로 출력", async () => {
		const h = await Harness.create();
		await h.link(); // 철수가 만들고 영희가 들어옴
		h.api.tab(OUT).grid = outputTab();
		h.api.tabs.push({ title: OUTPUT_CONFIG_TAB, sheetId: 900, grid: placeholderRows() });
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		await h.press(await h.say(sample("kakao_shinhan_kidsmall.txt"), YEONGHUI), "✅", YEONGHUI);
		const out = h.api.tab(OUT).grid.filter((r) => r[8] === "같이장부");
		expect(out.map((r) => [r[3], r[6]]).sort((a, b) => a[0].localeCompare(b[0]))).toEqual([
			["남편", "남편카드"],
			["아내", "아내카드"],
		]);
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

/** 월별 탭 출력설정: 출력 탭 {연}-{월}, 양식 탭, 시작 달 */
const monthlyConfigRows = (start = "2026-12", template = "가계부 양식"): string[][] =>
	DEFAULT_OUTPUT_CONFIG_ROWS.flatMap((r) =>
		r[0] === "출력 탭"
			? [
					["출력 탭", "{연}-{월}"],
					["양식 탭", template],
					["시작 달", start],
				]
			: [[...r]],
	);
const TEMPLATE = "가계부 양식";
/** 대시보드 + 머리글만 있는 빈 양식 */
const templateTab = () => outputTab().slice(0, 3);
const ledgerRow = (date: string, merchant: string, amount: string) => [
	date,
	"철수",
	"카드(삼성1234)",
	merchant,
	"외식",
	amount,
	"",
	`${date} 18:05`,
	"철수",
];
const agentRows = (api: FakeSheetsApi, tab: string) =>
	api
		.tab(tab)
		.grid.filter((r) => r[8] === "같이장부")
		.map((r) => [r[1], r[5]]);

describe("월별 탭 설정 (D2)", () => {
	it("{연}-{월} → 월별 탭, 시작 달은 시트가 날짜로 바꿔 보여 줘도 읽음", () => {
		const c = parseOutputConfig(monthlyConfigRows("2026. 12. 1"));
		expect(isMonthly(c)).toBe(true);
		expect(c.templateTab).toBe(TEMPLATE);
		expect(c.startMonth).toBe("2026-12");
		expect(isMonthly(config)).toBe(false); // 기존 설정은 예전처럼 탭 하나
		expect(parseMonth("2026-12")).toBe("2026-12");
		expect(parseMonth("2027/1")).toBe("2027-01");
		expect(parseMonth("12월")).toBeNull();
	});
	it("달 탭 이름 만들기·알아보기 (해 바뀜 포함)", () => {
		expect(monthTabName("{연}-{월}", "2027-01")).toBe("2027-01");
		expect(monthTabName("가계부 {연}.{월}", "2026-12")).toBe("가계부 2026.12");
		expect(monthOfTab("{연}-{월}", "2027-01")).toBe("2027-01");
		expect(monthOfTab("가계부 {연}.{월}", "가계부 2026.12")).toBe("2026-12");
		expect(monthOfTab("{연}-{월}", "가계부 양식")).toBeNull();
		expect(monthOfTab("{연}-{월}", "일일 가계부")).toBeNull();
	});
	it("양식 탭이 없거나 {연}이 빠지면 알려 줌", () => {
		const noTemplate = monthlyConfigRows().filter((r) => r[0] !== "양식 탭");
		expect(() => parseOutputConfig(noTemplate)).toThrow(/양식 탭/);
		const monthOnly = monthlyConfigRows().map((r) =>
			r[0] === "출력 탭" ? ["출력 탭", "{월}월"] : r,
		);
		expect(() => parseOutputConfig(monthOnly)).toThrow(/\{연\}과 \{월\}/);
		const badStart = monthlyConfigRows("내년");
		expect(() => parseOutputConfig(badStart)).toThrow(/시작 달/);
	});
});

describe("월별 탭 동기화 (D2)", () => {
	const setup = (configRows = monthlyConfigRows()) => {
		const api = new FakeSheetsApi({
			[LEDGER_TAB]: [
				[...LEDGER_COLUMNS],
				ledgerRow("2026-11-28", "시험 기록", "1,000"),
				ledgerRow("2027-01-01", "새해 떡국", "8,000"),
				ledgerRow("2026-12-31", "송년 치킨", "20,000"),
			],
			[CATEGORY_TAB]: [
				["분류", "가계부 분류"],
				["외식", "외식/카페"],
			],
			[TEMPLATE]: templateTab(),
			"2026-12": outputTab(), // 예전 '일일 가계부'를 이름만 바꾼 12월 탭 (직접 쓴 수입 줄 있음)
			[OUTPUT_CONFIG_TAB]: configRows,
		});
		const sync = (months?: string[]) =>
			new OutputSheet(api, "ID", new LedgerSheet(api, "ID")).sync({ months });
		return { api, sync };
	};

	it("/sync: 결제한 날짜의 달 탭에 따로, 새 달 탭은 양식을 복사해 만듦, 시작 달 이전은 출력 안 함", async () => {
		const { api, sync } = setup();
		expect(await sync()).toEqual([
			{ tab: "2026-12", written: 1, cleared: 0, income: 0 },
			{ tab: "2027-01", written: 1, cleared: 0, income: 0 },
		]);
		expect(agentRows(api, "2026-12")).toEqual([["2026-12-31", "송년 치킨"]]);
		expect(agentRows(api, "2027-01")).toEqual([["2027-01-01", "새해 떡국"]]);
		expect(api.tab("2026-12").grid[3][5]).toBe("12월 월급"); // 직접 쓴 수입 줄은 그대로
		expect(api.tab("2027-01").grid[0]).toEqual(["", "🏡 부부 공동 일일 가계부"]); // 양식의 대시보드
		expect(api.tab(TEMPLATE).grid).toEqual(templateTab()); // 양식 탭은 고치지 않음
		expect(api.titles()).not.toContain("2026-11");
		expect(api.requests.filter((r) => "duplicateSheet" in r)).toHaveLength(1);
	});
	it("바뀐 달만 다시 쓰기: 12월 기록은 2027-01 탭을 만들지도 건드리지도 않음", async () => {
		const { api, sync } = setup();
		expect(await sync(["2026-12"])).toEqual([
			{ tab: "2026-12", written: 1, cleared: 0, income: 0 },
		]);
		expect(api.titles()).not.toContain("2027-01");
		expect(await sync(["2026-11"])).toEqual([]); // 시작 달 이전
	});
	it("그 달 기록을 모두 지우면 달 탭의 같이장부 줄만 비워짐", async () => {
		const { api, sync } = setup();
		await sync();
		api.tab(LEDGER_TAB).grid.splice(2, 1); // 새해 떡국 삭제
		expect(await sync(["2027-01"])).toEqual([
			{ tab: "2027-01", written: 0, cleared: 1, income: 0 },
		]);
		expect(agentRows(api, "2027-01")).toEqual([]);
		expect(api.tab("2027-01").grid[2]).toEqual(HEAD); // 머리글·대시보드는 그대로
	});
	it("양식 탭이 없으면 새 달 탭을 만들 수 없다고 알려 줌", async () => {
		const { sync } = setup(monthlyConfigRows("2026-12", "없는 양식"));
		await expect(sync()).rejects.toThrow(/없는 양식/);
	});
});

describe("월별 탭 대화 흐름 (D2, 해 바뀜)", () => {
	const linkedMonthly = async () => {
		const h = await Harness.create();
		await h.link();
		h.api.tabs.push(
			{ title: TEMPLATE, sheetId: 901, grid: templateTab() },
			{ title: OUTPUT_CONFIG_TAB, sheetId: 900, grid: monthlyConfigRows("2025-11") },
		);
		h.api.tab(CATEGORY_TAB).grid = [
			["분류", "가계부 분류"],
			["외식", "외식/카페"],
		];
		return h;
	};

	it("기록하면 그 달 탭이 생기고 거기에 반영", async () => {
		const h = await linkedMonthly();
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(done.text).toContain("기록했어요");
		expect(done.text).not.toContain("⚠️");
		expect(agentRows(h.api, "2025-11")).toEqual([["2025-11-30", "맥도날드"]]);
	});
	it("해가 바뀐 뒤(1/2) 보낸 12/31 결제 문자 → 지난해 12월 탭", async () => {
		const h = await linkedMonthly();
		h.at = new Date("2026-01-02T01:00:00Z"); // 서울 1/2 10:00
		const text = sample("card_mcdonalds.txt").replace("11/30", "12/31");
		const done = await h.press(await h.say(text), "✅");
		expect(done.text).toContain("기록했어요");
		expect(done.text).not.toContain("⚠️");
		expect(agentRows(h.api, "2025-12")).toEqual([["2025-12-31", "맥도날드"]]);
		expect(h.api.titles()).not.toContain("2026-01");
	});
	it("/sync: 반영한 달 탭 이름을 알려 줌", async () => {
		const h = await linkedMonthly();
		await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect((await h.say({ command: "sync" })).text).toContain("'2025-11' 탭에 지출내역 1건");
	});
});

// ── 수입 출력 (E3) ─────────────────────────────────────────────
const incomeRow = (date: string, who: string, from: string, category: string, amount: string) => [
	date,
	who,
	"입금(국민)",
	from,
	category,
	amount,
	"",
	`${date} 09:05`,
	who,
];
/** 출력설정의 구분 값을 바꾼 설정 (예전 운영 시트처럼 고정값 "지출") */
const fixedKindRows = () =>
	DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => (r[0] === "구분" ? ["구분", "지출"] : [...r]));

describe("수입 한 줄 변환 (E3)", () => {
	const INCOME_CATS = { 급여: "급여" };
	it("구분: 수입, 분류는 D열 대응, 입금 → 결제수단 대응", () => {
		const row = toOutputRow(
			record({
				paymentMethod: "입금(국민)",
				merchantItems: "○○전자급여",
				category: "급여",
				amount: 3_800_000,
			}),
			config,
			INCOME_CATS,
			"income",
		);
		expect(row).toEqual([
			"2026-12-06",
			"수입",
			"남편",
			"급여",
			"○○전자급여",
			"계좌이체",
			3_800_000,
			"같이장부",
		]);
	});
	it("대응 없는 수입 분류 → '기타 수입' (지출의 '기타 지출'이 아님)", () => {
		const row = toOutputRow(record({ category: "용돈" }), config, INCOME_CATS, "income");
		expect(row[3]).toBe("기타 수입");
	});
	it("{구분}이 있어야 수입 출력", () => {
		expect(hasKind(config)).toBe(true);
		expect(hasKind(parseOutputConfig(fixedKindRows()))).toBe(false);
	});
});

describe("수입 동기화 (E3)", () => {
	const setup = (configRows: string[][] = DEFAULT_OUTPUT_CONFIG_ROWS, withIncomeTab = true) => {
		const api = new FakeSheetsApi({
			[LEDGER_TAB]: [[...LEDGER_COLUMNS], ledgerRow("2026-12-06", "맥도날드", "10,000")],
			...(withIncomeTab
				? {
						[INCOME_TAB]: [
							[...INCOME_COLUMNS],
							incomeRow("2026-12-25", "철수", "○○전자급여", "급여", "3,800,000"),
							incomeRow("2026-12-06", "영희", "홍길동", "용돈", "500,000"),
						],
					}
				: {}),
			[CATEGORY_TAB]: [
				["분류", "가계부 분류", "수입 분류", "가계부 분류"],
				["외식", "외식/카페", "급여", "급여"],
				["", "", "용돈", "기타 수입"],
			],
			[OUT]: outputTab().slice(0, 3),
			[OUTPUT_CONFIG_TAB]: configRows,
		});
		const output = new OutputSheet(api, "ID", new LedgerSheet(api, "ID"));
		return { api, output };
	};
	const rows = (api: FakeSheetsApi) =>
		api
			.tab(OUT)
			.grid.slice(3)
			.map((r) => r.slice(1, 8));

	it("지출·수입을 합쳐 날짜순 (같은 날은 수입 먼저)", async () => {
		const { api, output } = setup();
		expect(await output.sync()).toEqual([{ tab: OUT, written: 3, cleared: 0, income: 2 }]);
		expect(rows(api)).toEqual([
			["2026-12-06", "수입", "아내", "기타 수입", "홍길동", "계좌이체", "500000"],
			["2026-12-06", "지출", "남편", "외식/카페", "맥도날드", "남편카드", "10000"],
			["2026-12-25", "수입", "남편", "급여", "○○전자급여", "계좌이체", "3800000"],
		]);
		expect(output.skippedIncome).toBe(0);
	});
	it("구분이 고정값 '지출'이면 수입은 출력 안 하고 /sync에서 알려 줌", async () => {
		const { api, output } = setup(fixedKindRows());
		const results = await output.sync();
		expect(rows(api).map((r) => r[1])).toEqual(["지출"]);
		expect(output.skippedIncome).toBe(2);
		expect(fmt.outputSynced(results!, output.skippedIncome)).toContain(
			"수입 2건은 출력하지 않았어요",
		);
	});
	it("수입내역 탭이 없으면 읽지 않음", async () => {
		const { api, output } = setup(DEFAULT_OUTPUT_CONFIG_ROWS, false);
		expect(await output.sync()).toEqual([{ tab: OUT, written: 1, cleared: 0, income: 0 }]);
		expect(api.reads.some((r) => r.startsWith(`'${INCOME_TAB}'`))).toBe(false);
	});
	it("월별 탭: 수입도 받은 날짜의 달 탭에", async () => {
		const monthly = monthlyConfigRows().filter((r) => r[0] !== "시작 달");
		const { api, output } = setup(monthly);
		api.tabs.push({ title: TEMPLATE, sheetId: 901, grid: templateTab() });
		await output.sync({ months: ["2026-12"] });
		expect(agentRows(api, "2026-12")).toEqual([
			["2026-12-06", "홍길동"],
			["2026-12-06", "맥도날드"],
			["2026-12-25", "○○전자급여"],
		]);
	});
});

describe("수입 대화 흐름과 출력 (E3)", () => {
	it("수입을 기록하면 출력 탭에도 '수입' 줄", async () => {
		const h = await Harness.create();
		await h.link();
		h.api.tab(OUT).grid = outputTab();
		h.api.tabs.push({
			title: OUTPUT_CONFIG_TAB,
			sheetId: 900,
			grid: DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		});
		const card = await h.say(sample("deposit_kb_salary.txt"));
		const done = await h.press(card, "✅");
		expect(done.text).toContain("수입 기록했어요");
		expect(done.text).not.toContain("⚠️");
		const out = h.api.tab(OUT).grid.find((r) => r[8] === "같이장부")!;
		expect(out.slice(1, 8)).toEqual([
			"2025-11-25",
			"수입",
			"남편",
			"기타 수입", // 분류표 D열(가계부 분류)이 비어 있으면 '대응 없는 수입 분류'
			"○○전자급여",
			"계좌이체",
			"3800000",
		]);
		expect((await h.say({ command: "sync" })).text).toContain("지출 0건·수입 1건");
	});
	it("출력이 실패해도 수입 기록은 성공, 안내에 수입내역", async () => {
		const h = await Harness.create();
		await h.link();
		h.api.tab(OUT).grid = [["머리글 없음"]];
		h.api.tabs.push({
			title: OUTPUT_CONFIG_TAB,
			sheetId: 900,
			grid: DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		});
		const done = await h.press(await h.say(sample("deposit_kb_salary.txt")), "✅");
		expect(done.text).toContain("수입 기록했어요");
		expect(done.text).toContain("수입내역에는 기록됐어요");
	});
});

describe("기록 삭제와 출력 (F1)", () => {
	it("지우면 출력 탭의 같이장부 줄도 사라짐", async () => {
		const h = await Harness.create();
		await h.link();
		h.api.tab(OUT).grid = outputTab();
		h.api.tabs.push({
			title: OUTPUT_CONFIG_TAB,
			sheetId: 900,
			grid: DEFAULT_OUTPUT_CONFIG_ROWS.map((r) => [...r]),
		});
		const done = await h.press(await h.say(sample("card_mcdonalds.txt")), "✅");
		expect(h.api.tab(OUT).grid.some((r) => r[8] === "같이장부")).toBe(true);
		const removed = await h.press(await h.press(done, "↩️"), "🗑");
		expect(removed.text).not.toContain("⚠️");
		expect(h.api.tab(OUT).grid.some((r) => r[8] === "같이장부")).toBe(false);
		expect(h.api.tab(OUT).grid[3][5]).toBe("12월 월급"); // 직접 쓴 줄은 그대로
	});
});
