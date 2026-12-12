/** Google REST 연결층: JWT 서명, 토큰 재사용, 요청 모양, 오류 변환 */
import { describe, expect, it } from "vite-plus/test";
import {
	GoogleSheetsApi,
	parseServiceAccount,
	RATE_LIMIT_WAITS_MS,
	SheetAccessDenied,
	SheetError,
	signJwt,
} from "../src/core/google.ts";

async function makeAccount() {
	const pair = (await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const der = new Uint8Array(
		(await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
	);
	let binary = "";
	for (const b of der) binary += String.fromCharCode(b);
	const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(binary).replace(/(.{64})/g, "$1\n")}\n-----END PRIVATE KEY-----\n`;
	return {
		account: { client_email: "bot@x.iam.gserviceaccount.com", private_key: pem },
		publicKey: pair.publicKey,
	};
}

const fromB64Url = (s: string) =>
	Uint8Array.from(
		atob(s.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (s.length % 4)) % 4)),
		(c) => c.charCodeAt(0),
	);

describe("JWT", () => {
	it("RS256 서명이 공개키로 검증되고 내용이 맞음", async () => {
		const { account, publicKey } = await makeAccount();
		const jwt = await signJwt(account, 1_700_000_000);
		const [h, c, s] = jwt.split(".");
		const ok = await crypto.subtle.verify(
			"RSASSA-PKCS1-v1_5",
			publicKey,
			fromB64Url(s),
			new TextEncoder().encode(`${h}.${c}`),
		);
		expect(ok).toBe(true);
		const claims = JSON.parse(new TextDecoder().decode(fromB64Url(c)));
		expect(claims).toEqual({
			iss: account.client_email,
			scope: "https://www.googleapis.com/auth/spreadsheets",
			aud: "https://oauth2.googleapis.com/token",
			iat: 1_700_000_000,
			exp: 1_700_003_600,
		});
	});
	it("키 JSON 읽기", () => {
		expect(() => parseServiceAccount("{}")).toThrow(SheetError);
		expect(() => parseServiceAccount(undefined)).toThrow(SheetError);
		expect(parseServiceAccount('{"client_email":"a","private_key":"b"}').client_email).toBe("a");
	});
});

describe("REST 호출", () => {
	async function setup(
		respond: (url: string, init: RequestInit) => Response,
		onFailure?: (kind: string) => Promise<void>,
	) {
		const { account } = await makeAccount();
		const calls: { url: string; init: RequestInit }[] = [];
		let now = 1_700_000_000_000;
		const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, init: init ?? {} });
			if (url.includes("oauth2"))
				return Response.json({ access_token: `tok${calls.length}`, expires_in: 3600 });
			return respond(url, init ?? {});
		}) as typeof fetch;
		const waits: number[] = [];
		const api = new GoogleSheetsApi(
			account,
			fetcher,
			() => now,
			async (ms) => {
				waits.push(ms);
			},
			onFailure,
		);
		return { api, calls, waits, advance: (ms: number) => (now += ms) };
	}

	it("토큰을 재사용하고 만료가 가까우면 새로 받음", async () => {
		const { api, calls, advance } = await setup(() => Response.json({ values: [["a"]] }));
		await api.getValues("ID", "'지출내역'!A:I");
		await api.getValues("ID", "'지출내역'!A:I");
		expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(1);
		expect((calls[1].init.headers as Record<string, string>).authorization).toBe("Bearer tok1");
		advance(3600_000);
		await api.getValues("ID", "'지출내역'!A:I");
		expect(calls.filter((c) => c.url.includes("oauth2"))).toHaveLength(2);
	});

	it("요청 주소와 본문", async () => {
		const { api, calls } = await setup((url) =>
			url.includes(":append")
				? Response.json({ updates: { updatedRange: "'지출내역'!A5:I5" } })
				: Response.json({ sheets: [{ properties: { title: "지출내역", sheetId: 7 } }] }),
		);
		expect(await api.listSheets("ID")).toEqual([{ title: "지출내역", sheetId: 7 }]);
		expect(await api.appendValues("ID", "'지출내역'!A:I", [["2025-11-30", 10000]])).toBe(
			"'지출내역'!A5:I5",
		);
		const append = calls.at(-1)!;
		expect(append.url).toContain(
			`/values/${encodeURIComponent("'지출내역'!A:I")}:append?valueInputOption=USER_ENTERED`,
		);
		expect(append.url).toContain("insertDataOption=OVERWRITE"); // 서식 있는 빈 줄에 씀
		expect(JSON.parse(String(append.init.body))).toEqual({ values: [["2025-11-30", 10000]] });
	});

	it("403·404는 공유 안내, 그 밖은 일반 오류", async () => {
		const denied = await setup(() => new Response("no", { status: 403 }));
		await expect(denied.api.getValues("ID", "'a'!A1")).rejects.toThrow(SheetAccessDenied);
		await expect(denied.api.getValues("ID", "'a'!A1")).rejects.toThrow(
			"bot@x.iam.gserviceaccount.com",
		);
		const missing = await setup(() => new Response("no", { status: 404 }));
		await expect(missing.api.listSheets("ID")).rejects.toThrow(SheetAccessDenied);
		const broken = await setup(() => new Response("no", { status: 500 }));
		await expect(broken.api.listSheets("ID")).rejects.toThrow("500");
	});

	it("여러 범위를 한 번에 읽고 순서대로 돌려줌 (G3-2)", async () => {
		const { api, calls } = await setup(() =>
			Response.json({ valueRanges: [{ values: [["a"]] }, {}, { values: [["c"]] }] }),
		);
		expect(
			await api.batchGetValues("ID", ["'지출내역'!A:I", "'출력설정'!A1:C", "'분류표'!A:D"]),
		).toEqual([[["a"]], [], [["c"]]]);
		const url = calls.at(-1)!.url;
		expect(url).toContain("/ID/values:batchGet?ranges=");
		expect(url).toContain(`&ranges=${encodeURIComponent("'출력설정'!A1:C")}&`);
	});

	it("429(한도 초과)는 기다렸다가 다시 보냄, Retry-After가 있으면 따름 (G3-2)", async () => {
		let busy = 2;
		const { api, calls, waits } = await setup(() =>
			busy-- > 0
				? new Response("slow down", {
						status: 429,
						headers: busy === 1 ? { "retry-after": "3" } : {},
					})
				: Response.json({ updates: { updatedRange: "'지출내역'!A5:I5" } }),
		);
		expect(await api.appendValues("ID", "'지출내역'!A:I", [["x"]])).toBe("'지출내역'!A5:I5");
		expect(calls.filter((c) => c.url.includes(":append"))).toHaveLength(3);
		expect(waits[0]).toBe(3000);
		expect(waits[1]).toBeGreaterThanOrEqual(RATE_LIMIT_WAITS_MS[1]);
		expect(waits[1]).toBeLessThan(RATE_LIMIT_WAITS_MS[1] + 1000);
	});

	it("429가 계속되면 몇 번 기다린 뒤 안내 (G3-2)", async () => {
		const { api, waits } = await setup(() => new Response("slow down", { status: 429 }));
		await expect(api.getValues("ID", "'a'!A1")).rejects.toThrow(SheetError);
		await expect(api.getValues("ID", "'a'!A1")).rejects.toThrow("1분쯤 뒤에");
		expect(waits).toHaveLength(RATE_LIMIT_WAITS_MS.length * 2);
	});

	it("운영자 알림 (G6-2): 한도를 다 기다려도 막힘·구글 서버 오류는 알리고, 공유 안 됨(403)은 안 알림", async () => {
		const kinds: string[] = [];
		const onFailure = async (kind: string) => {
			kinds.push(kind);
		};
		const limited = await setup(() => new Response("slow", { status: 429 }), onFailure);
		await expect(limited.api.getValues("ID", "'a'!A1")).rejects.toThrow(SheetError);
		const broken = await setup(() => new Response("no", { status: 503 }), onFailure);
		await expect(broken.api.getValues("ID", "'a'!A1")).rejects.toThrow("503");
		const denied = await setup(() => new Response("no", { status: 403 }), onFailure);
		await expect(denied.api.getValues("ID", "'a'!A1")).rejects.toThrow(SheetAccessDenied);
		expect(kinds).toEqual(["구글 시트 한도 초과 (다시 시도해도 막힘)", "구글 시트 오류 (503)"]);
	});
});
