/** 비밀값 사용자 명단 읽기 (ALLOWED_USERS·ADMIN_USERS) */
import { describe, expect, it } from "vite-plus/test";
import { parseAdmins, parseAllowedUsers } from "../src/config.ts";

describe("사용자 명단", () => {
	it("숫자만 써도 텔레그램 ID로 봄 (12/13 ADMIN_USERS에 숫자만 넣어 봇이 멈춘 일)", () => {
		expect(parseAdmins("123456")).toEqual(["telegram:123456"]);
		expect(parseAllowedUsers("111=철수, telegram:222=영희,333")).toEqual({
			"telegram:111": "철수",
			"telegram:222": "영희",
			"telegram:333": "",
		});
	});

	it("잘못된 항목은 빼고 나머지로 계속 쓰고, 문제는 warn으로 알림 (던지지 않음)", () => {
		const warnings: string[] = [];
		const warn = (message: string) => warnings.push(message);
		expect(parseAdmins("철수, telegram:1", warn)).toEqual(["telegram:1"]);
		expect(warnings[0]).toContain("ADMIN_USERS");
		expect(warnings[0]).toContain("'철수'");
		expect(parseAllowedUsers("telegram:1=철수,telegram:1=영희,telegram:2=철수", warn)).toEqual({
			"telegram:1": "철수", // 같은 사용자는 앞의 것만
			"telegram:2": "", // 같은 이름은 빼고 텔레그램 이름
		});
		expect(warnings).toHaveLength(2);
		expect(parseAllowedUsers("telegram:1=철수", warn)).toEqual({ "telegram:1": "철수" });
		expect(warnings).toHaveLength(2); // 문제 없으면 알리지 않음
		expect(parseAllowedUsers(" ")).toEqual({}); // 비면 누구나 (베타 명단 없음)
	});
});
