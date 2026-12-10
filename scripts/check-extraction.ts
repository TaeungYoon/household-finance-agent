// @ts-nocheck — Node.js로 실행하는 개발용 스크립트 (Workers 타입 검사 대상 아님)
/**
 * 실제 Workers AI로 샘플을 추출해 정답과 비교합니다 (C2단계 모델 비교).
 *
 * 준비: .dev.vars에 DEV_ROUTES=on, 다른 창에서 `npx cf dev` 실행
 * 실행: node scripts/check-extraction.ts --model @cf/meta/llama-4-scout-17b-16e-instruct [--samples samples/real] [--only 이름]
 *
 * 비용: 호출마다 Workers AI 무료 사용량(하루 10,000 neurons)에서 차감됩니다. 표에 추정 neurons를 함께 보여 줍니다.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compare } from "../src/core/evaluation.ts";
import { parseDraft } from "../src/core/models.ts";

// 모델별 neurons / 100만 토큰 (입력, 출력) — Workers AI 요금표 2026-11 기준
const NEURONS_PER_M: Record<string, [number, number]> = {
	"@cf/meta/llama-4-scout-17b-16e-instruct": [24545, 77273],
	"@cf/mistralai/mistral-small-3.1-24b-instruct": [31876, 50488],
	"@cf/google/gemma-3-12b-it": [31371, 50560],
	"@cf/meta/llama-3.2-11b-vision-instruct": [4410, 61493],
};

const { values } = parseArgs({
	options: {
		model: { type: "string" },
		samples: { type: "string", default: "samples" },
		only: { type: "string" },
		url: { type: "string", default: "http://localhost:5173" },
		show: { type: "boolean", default: true },
	},
});
const model = values.model!;
const SAMPLE_TODAY = "2025-11-30";

const dir = values.samples!;
const expectedDir = join(dir, "expected");
const files = readdirSync(expectedDir)
	.filter((f) => f.endsWith(".json"))
	.sort();

let passed = 0;
let neuronsTotal = 0;
const times: Record<string, number[]> = { text: [], receipt: [] };
console.log(`모델: ${model}\n`);
for (const file of files) {
	const name = file.replace(/\.json$/, "");
	if (values.only && values.only !== name) continue;
	const spec = JSON.parse(readFileSync(join(expectedDir, file), "utf8"));
	const isImage = /\.(png|jpe?g|webp)$/i.test(spec.input);
	const body: Record<string, unknown> = { model, today: spec.today ?? SAMPLE_TODAY };
	if (isImage) {
		body.imageBase64 = readFileSync(join(dir, spec.input)).toString("base64");
		body.mediaType = spec.input.endsWith(".png") ? "image/png" : "image/jpeg";
	} else {
		body.text = readFileSync(join(dir, spec.input), "utf8");
	}
	const started = Date.now();
	const res = await fetch(`${values.url}/dev/extract`, {
		method: "POST",
		body: JSON.stringify(body),
	});
	const seconds = (Date.now() - started) / 1000;
	const out = (await res.json()) as {
		draft?: Record<string, unknown>;
		model?: string;
		error?: string;
		attempts?: number;
	};
	(isImage ? times.receipt : times.text).push(seconds);
	if (!res.ok || !out.draft) {
		console.log(`❌ ${name.padEnd(28)} ${seconds.toFixed(1).padStart(6)}초  ${out.error}`);
		continue;
	}
	const draft = parseDraft(out.draft);
	const wrong = compare(parseDraft(spec.draft), draft, spec.accept);
	const ok = Object.keys(wrong).length === 0;
	if (ok) passed++;
	const detail = Object.entries(wrong)
		.map(([k, [w, g]]) => `${k}: 정답 ${JSON.stringify(w)} / 모델 ${JSON.stringify(g)}`)
		.join(", ");
	console.log(
		`${ok ? "✅" : "❌"} ${name.padEnd(28)} ${seconds.toFixed(1).padStart(6)}초  [${out.model}, 시도 ${out.attempts}] ${detail}`,
	);
	if (values.show) {
		console.log(
			`   ↳ ${draft.date} ${draft.time} | ${draft.kind}/${draft.transaction_type} | ${draft.merchant} ${JSON.stringify(draft.items)} | ${draft.category} | ${draft.amount} | ${draft.payment_method}/${draft.card_issuer ?? ""}${draft.card_last4 ?? ""} | 빠짐 ${JSON.stringify(draft.missing_fields)}`,
		);
	}
	const tokens = out as { inputTokens?: number; outputTokens?: number };
	if (NEURONS_PER_M[model] && (tokens.inputTokens || tokens.outputTokens)) {
		neuronsTotal +=
			((tokens.inputTokens ?? 0) * NEURONS_PER_M[model][0] +
				(tokens.outputTokens ?? 0) * NEURONS_PER_M[model][1]) /
			1e6;
	}
}
const avg = (xs: number[]) =>
	xs.length ? `${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1)}초` : "-";
console.log(
	`\n정확도(핵심 필드 모두 맞음): ${passed}/${files.filter((f) => !values.only || f.startsWith(values.only)).length}`,
);
console.log(`평균 시간: 문자 ${avg(times.text)} / 영수증 ${avg(times.receipt)}`);
if (neuronsTotal)
	console.log(`추정 사용량: 약 ${Math.round(neuronsTotal)} neurons (하루 무료 10,000)`);
