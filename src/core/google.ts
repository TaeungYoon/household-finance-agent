/**
 * Google Sheets REST API 연결층 (C3단계).
 *
 * - 서비스 계정 키로 JWT(RS256)를 만들어 접근 토큰으로 바꾸고, 만료 1분 전까지 재사용합니다.
 *   서명은 Workers 내장 WebCrypto로 합니다.
 * - 쓰는 API: 시트 목록, 값 읽기·쓰기·추가, batchUpdate(탭 추가·고정·서식·드롭다운·줄 삭제)
 * - 오류: 403/404 → SheetAccessDenied(공유 안내, EX-07), 그 밖 → SheetError
 */

export class SheetError extends Error {}

/** catch에서 시트 오류만 받아 안내에 쓰고, 그 밖의 오류(버그)는 그대로 다시 던집니다 */
export function sheetFailure(error: unknown): SheetError {
	if (error instanceof SheetError) return error;
	throw error;
}
export class InvalidSheetUrl extends SheetError {}
/** 공유가 안 되어 있거나 없는 시트 (EX-07) */
export class SheetAccessDenied extends SheetError {}

export interface ServiceAccount {
	client_email: string;
	private_key: string;
	token_uri?: string;
}

/** 가계부 규칙층(sheets.ts)이 쓰는 API. 테스트에서는 메모리 안의 가짜로 바꿔 끼웁니다. */
export interface SheetsApi {
	listSheets(spreadsheetId: string): Promise<{ title: string; sheetId: number }[]>;
	getValues(spreadsheetId: string, range: string): Promise<string[][]>;
	/** 여러 범위를 한 번에 읽음 (요청 한 번 = 읽기 한도 1회, G3-2). 범위 순서대로 돌려줌.
	 *  없는 탭이 하나라도 있으면 전체가 실패하므로 탭이 있는지 먼저 확인할 것 */
	batchGetValues(spreadsheetId: string, ranges: string[]): Promise<string[][][]>;
	updateValues(spreadsheetId: string, range: string, values: (string | number)[][]): Promise<void>;
	/** 줄 추가 후 추가된 범위(예: '지출내역'!A5:I5)를 돌려줌.
	 *  새 줄을 끼워 넣지 않고 표 아래 빈 줄에 씁니다 (빈 줄에는 템플릿의 날짜·금액 서식이 있음) */
	appendValues(
		spreadsheetId: string,
		range: string,
		values: (string | number)[][],
	): Promise<string>;
	batchUpdate(spreadsheetId: string, requests: Record<string, unknown>[]): Promise<void>;
	/** 여러 범위에 값을 한 번에 씀 (USER_ENTERED) */
	batchUpdateValues(
		spreadsheetId: string,
		data: { range: string; values: (string | number)[][] }[],
	): Promise<void>;
}

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const API = "https://sheets.googleapis.com/v4/spreadsheets";

const base64Url = (data: Uint8Array | string) => {
	const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** PEM(-----BEGIN PRIVATE KEY-----) → 서명용 키 */
async function importPrivateKey(pem: string): Promise<CryptoKey> {
	const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
	const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
	return crypto.subtle.importKey(
		"pkcs8",
		der,
		{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
		false,
		["sign"],
	);
}

/** 서비스 계정 JWT (테스트에서 검증할 수 있게 공개) */
export async function signJwt(account: ServiceAccount, nowSeconds: number): Promise<string> {
	const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
	const claims = base64Url(
		JSON.stringify({
			iss: account.client_email,
			scope: SCOPE,
			aud: account.token_uri ?? TOKEN_URI,
			iat: nowSeconds,
			exp: nowSeconds + 3600,
		}),
	);
	const key = await importPrivateKey(account.private_key);
	const signature = await crypto.subtle.sign(
		"RSASSA-PKCS1-v1_5",
		key,
		new TextEncoder().encode(`${header}.${claims}`),
	);
	return `${header}.${claims}.${base64Url(new Uint8Array(signature))}`;
}

export function parseServiceAccount(json: string | undefined): ServiceAccount {
	try {
		const account = JSON.parse(json ?? "") as ServiceAccount;
		if (!account.client_email || !account.private_key) throw new Error("필드 없음");
		return account;
	} catch {
		throw new SheetError("구글 서비스 계정 키(GOOGLE_SERVICE_ACCOUNT)를 읽을 수 없어요");
	}
}

export function shareHint(email: string): string {
	return `시트를 열 수 없어요. 시트의 [공유]에서 ${email} 을(를) '편집자'로 추가했는지 확인해 주세요`;
}

type Fetch = typeof fetch;

/**
 * 구글 시트 한도 초과(429)일 때 다시 시도할 대기 시간(ms). 구글 안내대로 점점 늘리고(2·4·8·16·32초)
 * 조금씩 흩뜨림. 서비스 계정 하나가 모든 가구의 시트를 다루므로 한도(분당 읽기·쓰기 각 60회)는
 * 서비스 전체가 같이 씀 (G3-2). 다 기다려도 안 되면 포기하고 안내함.
 */
export const RATE_LIMIT_WAITS_MS = [2_000, 4_000, 8_000, 16_000, 32_000];

/** 실제 Google Sheets REST API */
export class GoogleSheetsApi implements SheetsApi {
	private token: { value: string; expiresAt: number } | null = null;

	constructor(
		private readonly account: ServiceAccount,
		private readonly fetcher: Fetch = (...args) => fetch(...args),
		private readonly now: () => number = () => Date.now(),
		private readonly sleep: (ms: number) => Promise<void> = (ms) =>
			new Promise((resolve) => setTimeout(resolve, ms)),
		/** 운영자에게 알릴 실패 (G6-2): 한도를 다 기다려도 막힘, 구글 서버 오류, 로그인 실패.
		 *  공유 안 됨(403·404)은 사용자가 고칠 일이라 알리지 않음 */
		private readonly onFailure?: (kind: string) => Promise<void>,
	) {}

	private async accessToken(): Promise<string> {
		if (this.token && this.now() < this.token.expiresAt - 60_000) return this.token.value;
		const assertion = await signJwt(this.account, Math.floor(this.now() / 1000));
		const res = await this.fetcher(this.account.token_uri ?? TOKEN_URI, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
				assertion,
			}).toString(),
		});
		if (!res.ok) {
			await this.onFailure?.(`구글 로그인 실패 (${res.status})`);
			throw new SheetError(
				`구글 로그인에 실패했어요 (${res.status}). 서비스 계정 키를 확인해 주세요`,
			);
		}
		const body = (await res.json()) as { access_token: string; expires_in: number };
		this.token = { value: body.access_token, expiresAt: this.now() + body.expires_in * 1000 };
		return this.token.value;
	}

	private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
		let res: Response;
		for (let attempt = 0; ; attempt++) {
			res = await this.fetcher(`${API}/${path}`, {
				method,
				headers: {
					authorization: `Bearer ${await this.accessToken()}`,
					"content-type": "application/json",
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			// 429는 처리하지 않은 요청이라 쓰기(줄 추가 등)도 다시 보내도 같은 줄이 두 번 생기지 않음
			if (res.status !== 429 || attempt >= RATE_LIMIT_WAITS_MS.length) break;
			const after = Number(res.headers.get("retry-after"));
			const wait =
				after > 0 ? after * 1000 : RATE_LIMIT_WAITS_MS[attempt] + Math.floor(Math.random() * 1000);
			await this.sleep(wait);
		}
		if (res.status === 429) {
			await this.onFailure?.("구글 시트 한도 초과 (다시 시도해도 막힘)");
			throw new SheetError(
				"지금 구글 시트 요청이 많아서 잠시 막혔어요. 1분쯤 뒤에 다시 시도해 주세요",
			);
		}
		if (res.status === 403 || res.status === 404)
			throw new SheetAccessDenied(shareHint(this.account.client_email));
		if (!res.ok) {
			// 400대는 요청 문제(버그일 수 있음), 500대는 구글 쪽 문제
			await this.onFailure?.(`구글 시트 오류 (${res.status})`);
			throw new SheetError(`구글 시트 오류가 났어요 (${res.status}). 잠시 후 다시 시도해 주세요`);
		}
		return (await res.json()) as T;
	}

	async listSheets(id: string) {
		const body = await this.call<{ sheets: { properties: { title: string; sheetId: number } }[] }>(
			"GET",
			`${encodeURIComponent(id)}?fields=sheets.properties(title,sheetId)`,
		);
		return body.sheets.map((s) => ({ title: s.properties.title, sheetId: s.properties.sheetId }));
	}

	async getValues(id: string, range: string) {
		const body = await this.call<{ values?: string[][] }>(
			"GET",
			`${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`,
		);
		return body.values ?? [];
	}

	async batchGetValues(id: string, ranges: string[]) {
		const query = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join("&");
		const body = await this.call<{ valueRanges?: { values?: string[][] }[] }>(
			"GET",
			`${encodeURIComponent(id)}/values:batchGet?${query}`,
		);
		return ranges.map((_, i) => body.valueRanges?.[i]?.values ?? []);
	}

	async updateValues(id: string, range: string, values: (string | number)[][]) {
		await this.call(
			"PUT",
			`${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
			{ values },
		);
	}

	async appendValues(id: string, range: string, values: (string | number)[][]) {
		const body = await this.call<{ updates?: { updatedRange?: string } }>(
			"POST",
			`${encodeURIComponent(id)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=OVERWRITE`,
			{ values },
		);
		return body.updates?.updatedRange ?? "";
	}

	async batchUpdate(id: string, requests: Record<string, unknown>[]) {
		await this.call("POST", `${encodeURIComponent(id)}:batchUpdate`, { requests });
	}

	async batchUpdateValues(id: string, data: { range: string; values: (string | number)[][] }[]) {
		await this.call("POST", `${encodeURIComponent(id)}/values:batchUpdate`, {
			valueInputOption: "USER_ENTERED",
			data,
		});
	}
}
