/** 시트에서 읽은 기록의 형식 (C3단계 sheets.ts가 채웁니다). */

export interface LedgerRecord {
	rowNumber: number;
	date: string;
	payer: string;
	paymentMethod: string;
	merchantItems: string;
	category: string;
	amount: number;
	evidence: string;
	enteredAt: string;
	enteredBy: string;
}

export interface DailyTotal {
	day: string;
	total: number;
	byPayer: Record<string, number>;
	count: number;
}
