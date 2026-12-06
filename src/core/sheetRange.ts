/** 구글 시트 범위 표기 도우미 (A1 표기). 시트 모듈과 테스트용 가짜 시트가 같이 씁니다. */

/** 탭 이름 → 범위에 쓰는 따옴표 이름. 예: 지출내역 → '지출내역', it's → 'it''s' */
export const quote = (title: string): string => `'${title.replace(/'/g, "''")}'`;

/** 열 번호(0부터) → 열 문자. 예: 0 → A, 25 → Z, 26 → AA */
export function colLetters(index: number): string {
	let n = index + 1;
	let s = "";
	while (n > 0) {
		const r = (n - 1) % 26;
		s = String.fromCharCode(65 + r) + s;
		n = Math.floor((n - 1) / 26);
	}
	return s;
}

/** 열 문자 → 열 번호(0부터). 예: A → 0, AA → 26 */
export const colIndex = (letters: string): number =>
	[...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
