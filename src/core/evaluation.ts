/**
 * 추출 정확도 비교 (C2단계 모델 비교, scripts/check-extraction.ts가 사용).
 * 사용자가 고치지 않고 저장하려면 맞아야 하는 필드(KEY_FIELDS)와 가맹점을 비교합니다.
 */
import { type ExpenseDraft, parseDraft } from "./models.ts";

export const KEY_FIELDS = [
	"is_expense",
	"kind",
	"transaction_type",
	"date",
	"amount",
	"payment_method",
	"category",
] as const;

export type Wrong = Record<string, [unknown, unknown]>; // 필드 → [정답, 모델 답]

/** 정답 파일의 허용값을 ExpenseDraft 필드 형식으로 바꿉니다. */
function coerce(name: string, value: unknown): unknown {
	return (parseDraft({ is_expense: true, [name]: value }) as Record<string, unknown>)[name];
}

export function compare(
	expected: ExpenseDraft,
	actual: ExpenseDraft,
	accept: Record<string, unknown[]> = {},
): Wrong {
	const wrong: Wrong = {};
	const fields = expected.is_expense ? KEY_FIELDS : (["is_expense"] as const);
	for (const name of fields) {
		const want = (expected as Record<string, unknown>)[name];
		const got = (actual as Record<string, unknown>)[name];
		const allowed = [want, ...(accept[name] ?? []).map((v) => coerce(name, v))];
		if (!allowed.includes(got)) wrong[name] = [want, got];
	}
	if (expected.is_expense && expected.merchant) {
		// 공백 무시, 가상 영수증의 '○'(가게 이름 가림 표시)와 영문 'O'는 같은 글자로 봄
		const squash = (s: string | null) => (s ?? "").replace(/\s/g, "").replace(/[○◯]/g, "O");
		const got = squash(actual.merchant);
		const want = squash(expected.merchant);
		if (!got || (!got.includes(want) && !want.includes(got)))
			wrong.merchant = [expected.merchant, actual.merchant];
	}
	return wrong;
}
