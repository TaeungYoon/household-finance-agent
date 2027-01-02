/**
 * 명세서에만 있는 결제의 분류 추천 (B3). AI 없이 지난 기록과 가게 이름으로 고릅니다.
 * 추천일 뿐이라 사용자가 임시 탭에서 확인합니다. 모르면 비워 둡니다.
 */
import type { LedgerRecord } from "../ledger.ts";
import { cleanMerchant, similarMerchant } from "./compare.ts";

/** 이름으로 업종을 알 수 있는 가게 → 기본 분류표의 분류. 위에서부터 처음 맞는 것 */
const KEYWORDS: [RegExp, string][] = [
	// (?!일|자): "시내과일", "동안과자점"을 병원으로 보지 않게
	[/약국|병원|의원|(내|외|안|치|소아|피부|이비인후)과(?!일|자)/, "의료"],
	[/버스|지하철|철도|코레일|택시|하이패스|고속도로|주유소|주차|티머니|교통/, "교통"],
	[/키즈|어린이집|유치원/, "육아"],
	[
		/식당|분식|칼국수|국수|갈비|보쌈|족발|치킨|피자|국밥|냉면|숯불|장어|고깃집|고기집|횟집|초밥|스시|김밥|버거|롯데리아|맥도날드|맘스터치|배달의민족|우아한형제들|쿠팡이츠|요기요/,
		"외식",
	],
	[/카페|커피|스타벅스|투썸|이디야|파리바게뜨|파리바게트|뚜레쥬르|베이커리|제과/, "외식"],
	[/다이소|올리브영/, "생활용품"],
	// (?<!스): "스마트…"를 마트로 보지 않게
	[
		/(?<!스)마트|슈퍼|트레이더스|코스트코|gs25|지에스25|^cu|씨유|세븐일레븐|코리아세븐|편의점/,
		"장보기",
	],
	[/문고|서점/, "도서 및 음반"],
	[/유니클로|에프알엘코리아|스파오|무신사/, "의복"],
	[/알림서비스/, "기타"],
];

/** 목록에서 가장 많이 나온 값. 같으면 먼저 나온 것 */
export function mostCommon(values: string[]): string | null {
	const counts = new Map<string, number>();
	for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * 1. 같은 이름의 지난 기록 2. 한쪽 이름이 다른 쪽에 든 기록 3. 이름으로 알 수 있는 업종 4. 이름이 조금 비슷한 기록.
 * 4번은 지점 이름만 겹쳐도 비슷해질 수 있어(롯데리아 한빛역점 ↔ 롯데슈퍼 한빛역점) 업종보다 뒤에 봄.
 * 지금 분류표에 없는 분류는 추천하지 않음
 */
export function suggestCategory(
	merchant: string,
	records: LedgerRecord[],
	categories: string[],
): string | null {
	const name = cleanMerchant(merchant);
	if (!name) return null;
	const usable = records
		.filter((r) => categories.includes(r.category))
		.map((r) => ({ ...r, name: cleanMerchant(r.merchantItems) }))
		.filter((r) => r.name);
	const from = (same: (r: (typeof usable)[number]) => boolean) =>
		mostCommon(usable.filter(same).map((r) => r.category));
	const keyword = KEYWORDS.find(([pattern]) => pattern.test(name))?.[1];
	return (
		from((r) => r.name === name) ??
		from((r) => r.name.includes(name) || name.includes(r.name)) ??
		(keyword && categories.includes(keyword) ? keyword : null) ??
		from((r) => similarMerchant(merchant, r.merchantItems))
	);
}
