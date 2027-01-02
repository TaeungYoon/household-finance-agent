import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_CATEGORIES } from "../src/core/categories.ts";
import type { LedgerRecord } from "../src/core/ledger.ts";
import { LEDGER_COLUMNS } from "../src/core/models.ts";
import {
	compareStatement,
	issuerFromLedger,
	similarMerchant,
} from "../src/core/statement/compare.ts";
import { parseAmount, parseStatement, parseStatementDate } from "../src/core/statement/parse.ts";
import {
	applyReview,
	createReviewTab,
	FROM_STATEMENT,
	readReview,
	REVIEW_TAB,
} from "../src/core/statement/review.ts";
import { suggestCategory } from "../src/core/statement/suggest.ts";
import { readXlsx, StatementError } from "../src/core/statement/xlsx.ts";
import { LedgerSheet } from "../src/core/sheets.ts";
import { FakeSheetsApi } from "./fakeSheetsApi.ts";
import { makeXlsx } from "./fakeXlsx.ts";

const TODAY = "2026-12-31";
const HEADER = ["이용일자", "카드번호", "이용가맹점", "이용금액(원)", "할부개월", "회차", "비고"];
type Cell = string | number;

/** 이용 내역 줄: 날짜, 가맹점, 금액, 그 밖(할부개월·회차·비고) */
const use = (date: Cell, merchant: string, amount: Cell, ...more: Cell[]): Cell[] => [
	date,
	"****-****-****-1234",
	merchant,
	amount,
	...more,
];
const load = async (rows: Cell[][]) =>
	parseStatement(
		await readXlsx(
			await makeXlsx({ 안내: [["안내문"]], 내역: [["삼성카드 이용내역"], [], HEADER, ...rows] }),
		),
		TODAY,
	);

let nextRow = 2;
const rec = (
	date: string,
	merchantItems: string,
	amount: number,
	paymentMethod = "카드(삼성1234)",
) =>
	({
		rowNumber: nextRow++,
		date,
		payer: "철수",
		paymentMethod,
		merchantItems,
		category: "외식",
		amount,
		evidence: "",
		enteredAt: "",
		enteredBy: "철수",
	}) satisfies LedgerRecord;

const names = (items: { merchant?: string; merchantItems?: string }[]) =>
	items.map((i) => i.merchant ?? i.merchantItems);

describe("엑셀 읽기", () => {
	it("탭 이름과 칸 위치, 특수문자를 그대로 읽음", async () => {
		const sheets = await readXlsx(
			await makeXlsx({ "A&B": [["", "맘스 & <키즈>"], [], [12500, ""]] }),
		);
		expect(sheets).toEqual([{ name: "A&B", rows: [["", "맘스 & <키즈>"], [], ["12500", ""]] }]);
	});

	it("옛 형식·비밀번호 파일과 깨진 파일은 안내", async () => {
		await expect(readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).rejects.toThrow(/비밀번호/);
		await expect(readXlsx(new TextEncoder().encode("<html>명세서"))).rejects.toThrow(
			StatementError,
		);
		await expect(readXlsx(new Uint8Array())).rejects.toThrow(StatementError);
		const file = await makeXlsx({ 내역: [HEADER] });
		await expect(readXlsx(file.slice(0, 200))).rejects.toThrow(StatementError);
	});
});

describe("명세서 표 읽기", () => {
	it("머리글로 열을 찾고 취소·할부·수수료·합계를 구분", async () => {
		const s = await load([
			use("2026.12.05", "행복분식", "12,500"),
			use("2026.12.06", "행복분식", 12500, "", "", "승인취소"),
			use("2026.08.01", "가전마트", 600000, "6", "5"),
			use("2026.12.10", "연회비", 10000),
			use("2026.12.11", "해외상점", "12.50"),
			["합계", "", "", 610000],
		]);
		expect(s.parts.map((p) => p.sheet)).toEqual(["내역"]);
		expect(s.issuer).toBe("삼성");
		expect(s.parts[0].columns.amount).toBe("이용금액(원)");
		expect(s.lines.map((l) => [l.kind, l.amount, l.laterInstallment, l.cardTail])).toEqual([
			["purchase", 12500, false, "1234"],
			["cancel", -12500, false, "1234"],
			["purchase", 600000, true, "1234"],
			["fee", 10000, false, "1234"],
		]);
		expect(s.parts[0].unread).toEqual([8]); // 소수 금액은 추측하지 않음
		expect(s.parts[0].statedTotal).toBe(610000);
	});

	it("일시불·할부 탭을 합치고, 해외 탭에 또 나온 결제는 한 번만 셈 (삼성카드 형식)", () => {
		const head = ["이용일", "이용구분", "가맹점", "이용금액", "개월", "회차", "원금"];
		const s = parseStatement(
			[
				{ name: "청구요약", rows: [["상품명"], ["삼성카드 예시"]] },
				{
					name: "일시불",
					rows: [
						head,
						["20261205", "본 인 234", "별빛카페", "4,500", "", "", "4500.0"],
						["20261205", "본 인 234", "별빛카페", "4,500", "", "", "4500.0"],
						["20261206", "본 인 234", "OVERSEAS", "30,353", "", "", "30353.0"],
						["20261207", "본 인 234", "신한문구", "2,000", "", "", "1960.0"],
						["", "", "일시불합계", "", "", "", "41313.0"],
					],
				},
				{
					name: "할부",
					rows: [head, ["20261010", "본 인 234", "가전마트", "90,000", "3", "2", "30000.0"]],
				},
				{
					name: "해외이용",
					rows: [
						["이용일", "가맹점", "현지이용금액", "청구금액"],
						["20261206", "OVERSEAS", "22", "30353.0"],
					],
				},
			],
			TODAY,
		);
		expect(s.issuer).toBe("삼성");
		expect(s.lines.map((l) => l.amount)).toEqual([4500, 4500, 30353, 2000, 90000]);
		expect(s.lines[4]).toMatchObject({ billed: 30000, laterInstallment: true, cardTail: "234" });
		expect(s.parts.map((p) => p.repeated)).toEqual([0, 0, 1]);
		expect(s.parts[0]).toMatchObject({ sum: 41313, statedTotal: 41313 });
		// 가계부에는 4자리로 적혀 있음
		const c = compareStatement(s, [rec("2026-12-05", "별빛카페", 4500)]);
		expect(c.matched).toHaveLength(1);
		expect(
			compareStatement(s, [rec("2026-12-05", "별빛카페", 4500, "카드(삼성9999)")]).matched,
		).toEqual([]);
	});

	it("머리글이 두 줄이어도 읽음", () => {
		const rows = [
			["이용일", "가맹점", "이번달 결제", ""],
			["", "", "이용금액", "청구금액"],
			["12/05", "가전마트", "600,000", "100,000"],
		];
		const [line] = parseStatement([{ name: "내역", rows }], TODAY).lines;
		expect(line).toMatchObject({ date: "2026-12-05", amount: 600000, billed: 100000 });
	});

	it("이용 내역이 없으면 안내", () => {
		expect(() => parseStatement([{ name: "x", rows: [["이름", "주소"]] }], TODAY)).toThrow(
			StatementError,
		);
	});

	it("날짜와 금액 표기", () => {
		for (const text of [
			"2026-12-05",
			"2026.12.05 12:30",
			"20261205",
			"26.12.05",
			"12/05",
			"12월 5일",
			"46361",
		])
			expect(parseStatementDate(text, TODAY), text).toBe("2026-12-05");
		for (const text of ["", "합계", "2026-13-05", "1234"])
			expect(parseStatementDate(text, TODAY), text).toBeNull();
		expect(["-1,000", "(1,000)", "△1,000", "1,000원", "1000.0"].map(parseAmount)).toEqual([
			-1000, -1000, -1000, 1000, 1000,
		]);
		expect(["", "-", "USD 10", "1.5"].map(parseAmount)).toEqual([null, null, null, null]);
	});
});

describe("가계부와 비교", () => {
	it("하루 차이까지 같은 결제로 보고, 빠진 것과 가계부에만 있는 것을 나눔", async () => {
		const s = await load([
			use("2026-12-10", "(주)행복분식", 12500),
			use("2026-12-11", "별빛카페", 4500),
			use("2026-12-12", "초록약국", 8000),
			use("2026-12-20", "편한주유소", 50000),
		]);
		const c = compareStatement(s, [
			rec("2026-12-01", "첫 기록", 1000),
			rec("2026-12-10", "행복분식 (김밥)", 12500),
			rec("2026-12-12", "별빛카페", 4500),
			rec("2026-12-15", "푸른서점", 20000),
			rec("2026-12-15", "시장", 3000, "현금"),
			rec("2026-12-15", "다른카드", 7000, "카드(신한9012)"),
			rec("2026-12-16", "어느카드", 9000, "카드"),
		]);
		expect([c.from, c.to]).toEqual(["2026-12-10", "2026-12-20"]);
		expect(c.matched).toHaveLength(2);
		expect(names(c.statementOnly)).toEqual(["초록약국", "편한주유소"]);
		expect(names(c.ledgerOnly)).toEqual(["푸른서점"]);
		expect(names(c.unknownCard)).toEqual(["어느카드"]);
	});

	it("같은 날 같은 금액 두 건은 하나씩 짝짓고, 하나만 적었으면 하나가 빠짐", async () => {
		const s = await load([
			use("2026-12-10", "별빛카페", 4500),
			use("2026-12-10", "별빛카페", 4500),
		]);
		const one = rec("2026-12-10", "별빛카페", 4500);
		expect(compareStatement(s, [one, rec("2026-12-10", "별빛카페", 4500)]).matched).toHaveLength(2);
		const c = compareStatement(s, [one]);
		expect([c.matched.length, c.statementOnly.length]).toEqual([1, 1]);
	});

	it("날짜가 하루씩 밀려도 모두 짝지음", async () => {
		const s = await load([
			use("2026-12-10", "별빛카페", 4500),
			use("2026-12-11", "별빛카페", 4500),
		]);
		const c = compareStatement(s, [
			rec("2026-12-09", "별빛카페", 4500),
			rec("2026-12-10", "별빛카페", 4500),
		]);
		expect(c.matched).toHaveLength(2);
	});

	it("금액이 다른 기록, 두 번 적은 기록, 가게 이름이 다른 기록", async () => {
		const s = await load([
			use("2026-12-10", "행복분식", 12500),
			use("2026-12-11", "별빛카페", 4500),
			use("2026-12-12", "케이지이니시스", 30000),
		]);
		const c = compareStatement(s, [
			rec("2026-12-10", "행복분식", 15200),
			rec("2026-12-11", "별빛카페", 4500),
			rec("2026-12-11", "별빛카페", 4500),
			rec("2026-12-12", "아이옷몰", 30000),
		]);
		expect(names(c.amountDiffers.map((p) => p.record))).toEqual(["행복분식"]);
		expect(names(c.maybeDuplicate)).toEqual(["별빛카페"]);
		expect(names(c.nameDiffers.map((p) => p.record))).toEqual(["아이옷몰"]);
		expect([...c.statementOnly, ...c.ledgerOnly]).toEqual([]);
	});

	it("취소된 결제: 가계부에서 지웠거나 마이너스로 적었으면 조용히, 남아 있으면 알림", async () => {
		const s = await load([
			use("2026-12-10", "아이옷몰", 30000),
			use("2026-12-12", "아이옷몰", -30000),
			use("2026-12-20", "행복분식", 9000),
		]);
		const ok = rec("2026-12-20", "행복분식", 9000);
		const bought = rec("2026-12-10", "아이옷몰", 30000);
		for (const records of [[ok], [ok, bought, rec("2026-12-12", "아이옷몰", -30000)]]) {
			const c = compareStatement(s, records, "2026-12-01");
			expect([c.statementOnly, c.ledgerOnly, c.cancelledInStatement]).toEqual([[], [], []]);
		}
		expect(compareStatement(s, [ok, bought]).cancelledInStatement[0].record).toBe(bought);
		const lone = await load([use("2026-12-12", "아이옷몰", -30000)]);
		expect(names(compareStatement(lone, [ok]).cancelOnly)).toEqual(["아이옷몰"]);
	});

	it("지난달 결제가 이번 명세서에서 취소돼도 찾음", async () => {
		const s = await load([use("2026-12-12", "아이옷몰", -30000)]);
		const bought = rec("2026-11-25", "아이옷몰", 30000);
		expect(compareStatement(s, [bought]).cancelledInStatement.map((p) => p.record)).toEqual([
			bought,
		]);
	});

	it("예전 할부와 가계부 시작 전 결제는 빠진 것으로 세지 않음", async () => {
		const s = await load([
			use("2026-08-01", "가전마트", 600000, "6", "5"),
			use("2026-12-02", "초록약국", 8000),
			use("2026-12-10", "행복분식", 12500),
		]);
		const c = compareStatement(s, [
			rec("2026-12-06", "첫 기록", 1000, "현금"),
			rec("2026-12-10", "행복분식", 12500),
		]);
		expect(c.from).toBe("2026-12-02");
		expect(names(c.beforeLedger)).toEqual(["가전마트", "초록약국"]);
		expect(c.statementOnly).toEqual([]);
	});

	it("가게 이름 비교", () => {
		expect(similarMerchant("쿠팡(쿠페이)", "쿠팡")).toBe(true);
		expect(similarMerchant("GS25 역삼점", "gs25역삼")).toBe(true);
		expect(similarMerchant("행복분식", "초록약국")).toBe(false);
		expect(similarMerchant("", "초록약국")).toBe(false);
	});
});

describe("카드사와 분류 추천", () => {
	it("파일에 카드사가 없으면 끝자리까지 같은 일치 기록에서 가져오고, 섞이면 정하지 않음", async () => {
		const s = await load([
			use("2026-12-10", "행복분식", 12500),
			use("2026-12-11", "별빛카페", 4500),
		]);
		s.issuer = null;
		const samsung = rec("2026-12-10", "행복분식", 12500);
		expect(issuerFromLedger(s, [samsung])).toBe("삼성");
		expect(issuerFromLedger(s, [samsung, rec("2026-12-11", "별빛카페", 4500, "카드(신한)")])).toBe(
			"삼성",
		);
		expect(
			issuerFromLedger(s, [samsung, rec("2026-12-11", "별빛카페", 4500, "카드(신한1234)")]),
		).toBeNull();
		// 일치하지 않는 기록은 근거로 쓰지 않음
		expect(issuerFromLedger(s, [rec("2026-12-10", "초록약국", 100)])).toBeNull();
	});

	it("같은 가게 기록 → 이름으로 아는 업종 → 조금 비슷한 기록 순서로 추천", () => {
		const past = (merchant: string, category: string) => ({
			...rec("2026-12-01", merchant, 1000),
			category,
		});
		const records = [
			past("롯데슈퍼한빛역점", "장보기"),
			past("CU(씨유)한빛역점", "장보기"),
			past("초록약국 (밴드)", "생활용품"),
			past("구름샵 동쪽점", "간식"),
			past("한솔문구 시청점", "기타"),
		];
		const all = [...DEFAULT_CATEGORIES];
		const suggest = (merchant: string) => suggestCategory(merchant, records, all);
		expect(suggest("롯데리아서울한빛역점")).toBe("외식"); // 지점 이름이 겹쳐도 업종이 먼저
		expect(suggest("초록약국")).toBe("생활용품"); // 사용자가 쓰던 분류가 먼저
		expect(suggest("한솔문구 중앙점")).toBe("기타"); // 업종을 모르면 비슷한 기록
		expect(suggest("구름샵 서쪽점")).toBeNull(); // 분류표에 없는 분류는 추천하지 않음
		expect(suggestCategory("새봄약국", records, ["식비"])).toBeNull();
		for (const [merchant, category] of [
			["모바일_후불_버스", "교통"],
			["철도승차권결제", "교통"],
			["새봄이비인후과(한빛점)", "의료"],
			["한빛갈비보쌈", "외식"],
			["새봄칼국수", "외식"],
			["트레이더스 한빛점", "장보기"],
			["지에스(GS)25 한빛점", "장보기"],
			["시내과일", null],
			["스마트스토어", null],
		] as const)
			expect(suggestCategory(merchant, [], all), merchant).toBe(category);
	});
});

describe("임시 탭에서 확인한 것만 추가 (B3)", () => {
	const ID = "sheet";
	const row = (date: string, shop: string, category: string, amount: number, payer = "철수") => [
		date,
		payer,
		payer === "철수" ? "카드(삼성1234)" : "카드(삼성9999)",
		shop,
		category,
		amount,
		"",
		"2026-12-20 10:00",
		payer,
	];
	/** 일치 1건 + 빠진 3건으로 임시 탭을 만든 상태. 탭 줄: 3 행복분식, 4 새로운가게, 5 =수식가게 */
	const setup = async () => {
		const statement = await load([
			use("2026-12-14", "=수식가게", 7000),
			use("2026-12-13", "새로운가게", 5000),
			use("2026-12-12", "행복분식", 9000),
			use("2026-12-10", "행복분식", 8000),
		]);
		const api = new FakeSheetsApi({
			지출내역: [
				[...LEDGER_COLUMNS],
				row("2026-12-10", "행복분식", "외식", 8000),
				row("2026-12-13", "새로운가게", "장보기", 5000, "영희"),
			],
			분류표: [["분류"], ["외식"], ["장보기"]],
		});
		const ledger = new LedgerSheet(api, ID);
		const create = async () => {
			const records = await ledger.records();
			await createReviewTab(api, ledger, compareStatement(statement, records), records, {
				issuer: statement.issuer,
				stamp: "2027-01-02 12:00",
			});
		};
		await create();
		const grid = api.tab(REVIEW_TAB).grid;
		const check = (...rows: number[]) => rows.forEach((n) => (grid[n - 1][0] = "TRUE"));
		const apply = async () =>
			applyReview(api, ledger, await readReview(api, ID), "2027-01-02 12:30");
		return { api, ledger, grid, check, apply, create };
	};

	it("빠진 결제를 날짜순으로, 체크는 끄고 추천 분류·비슷한 기록과 함께 적음", async () => {
		const { grid } = await setup();
		const card = "카드(삼성1234)";
		expect(grid[2]).toEqual([
			"FALSE",
			"2026-12-12",
			"철수",
			card,
			"행복분식",
			"외식",
			"9000",
			"",
			"S202701021200-1",
		]);
		expect(grid[3][5]).toBe("장보기");
		expect(grid[3][7]).toContain("비슷한 기록 있음: 2026-12-13 영희"); // 다른 사람 카드로 적힌 같은 결제
		expect(grid[4].slice(4, 6)).toEqual(["'=수식가게", ""]); // 수식 방지, 처음 가는 가게는 추천 없음
	});

	it("체크한 줄만 고친 값으로 한 번에 추가하고 임시 탭만 지움", async () => {
		const { api, grid, check, apply } = await setup();
		check(3, 5);
		grid[4][4] = "=수식가게"; // 실제 시트는 앞의 '를 빼고 돌려줌
		grid[4][5] = "장보기";
		const { added } = await apply();
		expect(added).toHaveLength(2);
		const end = ["2027-01-02 12:30", "철수"];
		const card = "카드(삼성1234)";
		expect(api.appendedWith).toEqual([
			[
				"2026-12-12",
				"철수",
				card,
				"행복분식",
				"외식",
				9000,
				`${FROM_STATEMENT} S202701021200-1`,
				...end,
			],
			[
				"2026-12-14",
				"철수",
				card,
				"'=수식가게",
				"장보기",
				7000,
				`${FROM_STATEMENT} S202701021200-3`,
				...end,
			],
		]);
		expect(api.calls.filter((c) => c === "appendValues")).toHaveLength(1);
		expect(api.titles()).toEqual(["지출내역", "분류표"]);
	});

	it("체크한 줄에 빠진 값이 있거나 확인번호가 겹치면 아무것도 넣지 않고 탭을 남김", async () => {
		const { api, grid, check, apply } = await setup();
		check(3, 5);
		await expect(apply()).rejects.toThrow(/5번째 줄: 분류/);
		grid[4][5] = "외식";
		grid[4][8] = grid[2][8];
		await expect(apply()).rejects.toThrow(/5번째 줄: 확인번호/);
		expect(api.appendedWith).toEqual([]);
		expect(api.titles()).toContain(REVIEW_TAB);
	});

	it("체크한 줄이 없으면 임시 탭만 지움", async () => {
		const { api, apply } = await setup();
		expect(await apply()).toEqual({ added: [], recorded: [] });
		expect(api.appendedWith).toEqual([]);
		expect(api.titles()).not.toContain(REVIEW_TAB);
	});

	it("탭을 지우지 못하고 끊겨도 다시 실행하면 두 번 넣지 않음", async () => {
		const { api, check, apply } = await setup();
		check(3);
		const original = api.batchUpdate.bind(api);
		api.batchUpdate = async () => {
			throw new Error("끊김");
		};
		await expect(apply()).rejects.toThrow("끊김");
		api.batchUpdate = original;
		expect((await apply()).added).toEqual([]);
		expect(api.appendedWith).toHaveLength(1);
		expect(api.titles()).not.toContain(REVIEW_TAB);
	});

	it("확인하는 동안 봇으로 기록한 결제는 뺌", async () => {
		const { api, check, apply } = await setup();
		check(3);
		const saved = row("2026-12-12", "행복분식", "외식", 9000).map(String);
		saved[7] = "2027-01-02 12:10";
		api.tab("지출내역").grid.push(saved);
		const { added, recorded } = await apply();
		expect([added.length, recorded.length]).toEqual([0, 1]);
		expect(api.appendedWith).toEqual([]);
	});

	it("임시 탭이 이미 있으면 덮어쓰지 않음", async () => {
		const { grid, check, create } = await setup();
		check(3);
		await expect(create()).rejects.toThrow(/이미 있어요/);
		expect(grid[2][0]).toBe("TRUE");
	});
});
