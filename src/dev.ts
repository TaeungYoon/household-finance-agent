/**
 * 개발 전용 경로 (DEV_ROUTES=on일 때만, PC의 개발 서버에서만 사용).
 *
 * POST /dev/extract  { text? | imageBase64? + mediaType?, model?, today?, categories? }
 *   → 실제 Workers AI로 추출해 초안·모델·시간·시도 횟수를 돌려줌 (scripts/check-extraction.ts가 사용)
 * POST /dev/check-sheet  { sheet: "시트 주소", keep?: boolean }
 *   → 실제 구글 시트에서 템플릿·기록·합계·중복 후보·삭제를 점검 (Python tools/check_sheet와 같은 순서)
 */
import { DEFAULT_CATEGORIES } from "./core/categories.ts";
import { nowIn } from "./core/dates.ts";
import { Extractor } from "./core/extractor.ts";
import { GoogleSheetsApi, parseServiceAccount, SheetError } from "./core/google.ts";
import { LLMError } from "./core/llm/base.ts";
import { createLlms } from "./core/llm/factory.ts";
import type { AiRunner } from "./core/llm/workersAi.ts";
import { ledgerRowFromDraft, parseDraft } from "./core/models.ts";
import { ensureTemplate, LedgerSheet, parseSheetId } from "./core/sheets.ts";

export interface DevEnv {
	AI: AiRunner;
	TIMEZONE: string;
	LLM_PROVIDER: string;
	LLM_MODEL: string;
	LLM_TEXT_MODEL: string;
	GOOGLE_SERVICE_ACCOUNT?: string;
}

interface ExtractBody {
	text?: string;
	imageBase64?: string;
	mediaType?: string;
	model?: string;
	textModel?: string;
	today?: string;
	categories?: string[];
}

export async function handleDev(request: Request, env: DevEnv): Promise<Response> {
	const url = new URL(request.url);
	if (request.method === "POST" && url.pathname === "/dev/extract") return devExtract(request, env);
	if (request.method === "POST" && url.pathname === "/dev/check-sheet")
		return devCheckSheet(request, env);
	return Response.json({ error: "알 수 없는 개발 경로" }, { status: 404 });
}

async function devExtract(request: Request, env: DevEnv): Promise<Response> {
	const body = (await request.json()) as ExtractBody;
	const [llm, textLlm] = await createLlms({
		...env,
		LLM_MODEL: body.model || env.LLM_MODEL,
		LLM_TEXT_MODEL: body.textModel || body.model || env.LLM_TEXT_MODEL,
	});
	const extractor = new Extractor(llm, { textLlm });
	const today = body.today || nowIn(env.TIMEZONE).date;
	const categories = body.categories?.length ? body.categories : [...DEFAULT_CATEGORIES];
	try {
		const result = body.imageBase64
			? await extractor.extract({
					today,
					categories,
					image: {
						data: Uint8Array.from(atob(body.imageBase64), (c) => c.charCodeAt(0)),
						mediaType: body.mediaType || "image/jpeg",
					},
				})
			: await extractor.extract({ today, categories, text: body.text ?? "" });
		return Response.json(result);
	} catch (error) {
		const status = error instanceof LLMError ? 502 : 500;
		return Response.json(
			{ error: `${(error as Error).name}: ${(error as Error).message}` },
			{ status },
		);
	}
}

async function devCheckSheet(request: Request, env: DevEnv): Promise<Response> {
	const body = (await request.json()) as { sheet: string; keep?: boolean };
	const log: string[] = [];
	try {
		const api = new GoogleSheetsApi(parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT));
		const id = parseSheetId(body.sheet);
		const before = (await api.listSheets(id)).map((s) => s.title);
		log.push(`✅ 시트 열기: 탭 ${JSON.stringify(before)}`);

		const result = await ensureTemplate(api, id);
		const after = (await api.listSheets(id)).map((s) => s.title);
		if (!before.every((t) => after.includes(t))) throw new SheetError("기존 탭이 사라졌어요!");
		log.push(
			`✅ 템플릿: 기록 탭 '${result.ledgerTab}', 새로 만든 탭 ${JSON.stringify(result.createdTabs)} → ${JSON.stringify(after)}`,
		);

		const sheet = new LedgerSheet(api, id, result.ledgerTab);
		log.push(`✅ 분류표: ${(await sheet.categories()).join(", ")}`);

		const now = nowIn(env.TIMEZONE);
		const tests = [
			[
				"웅이",
				parseDraft({
					is_expense: true,
					date: now.date,
					merchant: "[테스트] 맥도날드",
					amount: 10000,
					payment_method: "card",
					card_issuer: "삼성",
					card_last4: "1234",
					category: "외식",
					evidence: { amount: "10,000원 일시불" },
				}),
			],
			[
				"별이",
				parseDraft({
					is_expense: true,
					date: now.date,
					merchant: "[테스트] 행복마트",
					items: ["딸기"],
					amount: 7800,
					payment_method: "cash",
					category: "장보기",
					evidence: { amount: "합계 7,800" },
				}),
			],
		] as const;
		const beforeTotal = (await sheet.dailyTotal(now.date)).total;
		const rows: number[] = [];
		for (const [payer, draft] of tests) {
			rows.push(
				await sheet.append(
					ledgerRowFromDraft(draft, { payer, enteredBy: payer, enteredAt: now.stamp }),
				),
			);
		}
		log.push(`✅ 기록: ${JSON.stringify(rows)}번째 줄에 테스트 2건`);

		const total = await sheet.dailyTotal(now.date);
		if (total.total - beforeTotal !== 17800) throw new SheetError("합계가 맞지 않아요");
		log.push(
			`✅ 오늘 합계: ${total.total.toLocaleString("en-US")}원 (테스트 전 ${beforeTotal.toLocaleString("en-US")}원) / ${JSON.stringify(total.byPayer)}`,
		);

		const similar = await sheet.similar(now.date, 10000);
		log.push(
			`✅ 중복 후보(오늘·10,000원): ${JSON.stringify(similar.map((r) => [r.rowNumber, r.payer, r.merchantItems]))}`,
		);

		if (body.keep) {
			log.push("ℹ️ 테스트 줄을 남겨 두었어요");
		} else {
			const mine = (await sheet.records())
				.filter((r) => r.merchantItems.startsWith("[테스트]"))
				.sort((a, b) => b.rowNumber - a.rowNumber);
			for (const r of mine) await sheet.delete(r);
			log.push(`✅ 테스트 줄 ${mine.length}개를 지웠어요`);
		}
		return Response.json({ ok: true, log });
	} catch (error) {
		log.push(`❌ ${(error as Error).name}: ${(error as Error).message}`);
		return Response.json({ ok: false, log }, { status: 500 });
	}
}
