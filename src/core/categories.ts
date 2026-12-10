/**
 * 지출·수입 분류표. 구글 시트의 `분류표` 탭이 기준이며, 탭이 비어 있을 때만 기본 분류표를 씁니다 (FR-09, §5.2).
 * 지출 분류는 A열, 수입 분류는 C열(E1)입니다.
 */

export const DEFAULT_CATEGORIES = [
	"장보기",
	"외식",
	"육아",
	"생활용품",
	"교통",
	"의료",
	"경조사",
	"도서 및 음반",
	"의복",
	"기타",
] as const;

/** 기본 수입 분류 (분류표 C열이 비어 있을 때, E1) */
export const DEFAULT_INCOME_CATEGORIES = [
	"급여",
	"상여",
	"용돈",
	"이자",
	"환급",
	"기타 수입",
] as const;

/** 분류를 정할 수 없을 때 쓰는 값. 이 값이면 기록하지 않고 사용자에게 묻습니다 (EX-03). */
export const UNKNOWN_CATEGORY = "모름";

/** 시트 `분류표` 탭 값 정리: 공백 제거, 빈 칸·중복·`모름` 제외, 남는 게 없으면 기본 분류표(defaults). */
export function resolveCategories(
	sheetValues: Iterable<string | null | undefined> | null | undefined,
	defaults: readonly string[] = DEFAULT_CATEGORIES,
): string[] {
	const result: string[] = [];
	for (const value of sheetValues ?? []) {
		if (value == null) continue;
		const name = String(value).trim();
		if (!name || name === UNKNOWN_CATEGORY || result.includes(name)) continue;
		result.push(name);
	}
	return result.length ? result : [...defaults];
}
