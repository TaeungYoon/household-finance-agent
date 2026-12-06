/** 시트 범위 도우미 (R2에서 sheets·output·가짜 시트가 같이 쓰도록 모음) */
import { describe, expect, it } from "vite-plus/test";
import { SheetError, sheetFailure } from "../src/core/google.ts";
import { colIndex, colLetters, quote } from "../src/core/sheetRange.ts";

describe("시트 범위 도우미", () => {
	it("열 번호 ↔ 열 문자", () => {
		expect([0, 8, 25, 26, 701].map(colLetters)).toEqual(["A", "I", "Z", "AA", "ZZ"]);
		for (const n of [0, 8, 25, 26, 51, 701]) expect(colIndex(colLetters(n))).toBe(n);
	});
	it("탭 이름 따옴표", () => {
		expect(quote("지출내역")).toBe("'지출내역'");
		expect(quote("it's")).toBe("'it''s'");
	});
	it("sheetFailure: 시트 오류는 돌려주고 그 밖의 오류는 다시 던짐", () => {
		const e = new SheetError("공유해 주세요");
		expect(sheetFailure(e)).toBe(e);
		expect(() => sheetFailure(new TypeError("버그"))).toThrow(TypeError);
	});
});
