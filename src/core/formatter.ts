/** 사용자에게 보여 줄 한국어 문구 (요구사항 NFR-09: 짧고 친근한 존댓말). */
import { amountMatchesEvidence } from "./answers.ts";
import { DEFAULT_CATEGORIES, UNKNOWN_CATEGORY } from "./categories.ts";
import type { DailyTotal, LedgerRecord } from "./ledger.ts";
import type { InboxItem } from "./feedback.ts";
import { type ExpenseDraft, LEDGER_COLUMNS, merchantItemsLabel, paymentLabel } from "./models.ts";

/** 서비스 이름 (사용자에게 보이는 이름). 시트의 표시 글자 '같이장부'(output.ts)와는 다름 */
export const SERVICE_NAME = "공동가계부";

export const UNKNOWN_MARK = "❓";

export const won = (amount: number) => `${amount.toLocaleString("en-US")}원`;
const comma = (amount: number) => amount.toLocaleString("en-US");

export function shortDay(date: string | null, today: string): string {
	if (date == null) return UNKNOWN_MARK;
	const [y, m, d] = date.split("-").map(Number);
	return y === Number(today.slice(0, 4)) ? `${m}/${d}` : date;
}

/** 초안 요약 2~3줄. 모르는 값은 ❓ (FR-10). 수입은 🏦 입금 계좌, 💼 보낸 곳 (E2) */
export function summary(draft: ExpenseDraft, payer: string, today: string): string {
	const income = draft.kind === "income";
	const when = shortDay(draft.date, today) + (draft.time ? ` ${draft.time}` : "");
	const payIcon = income ? "🏦" : { card: "💳", cash: "💵", unknown: "💰" }[draft.payment_method];
	let amount = draft.amount != null ? won(draft.amount) : UNKNOWN_MARK;
	if (draft.transaction_type === "cancel" && draft.amount != null)
		amount = `-${amount} (결제 취소)`;
	const category = draft.category === UNKNOWN_CATEGORY ? UNKNOWN_MARK : draft.category;
	const place = merchantItemsLabel(draft) || UNKNOWN_MARK;

	const lines = [
		`📅 ${when}  👤 ${payer}  ${payIcon} ${paymentLabel(draft)}`,
		`${income ? "💼" : "🏪"} ${place}  🏷 ${category}  💰 ${amount}`,
	];
	const evidence = [...new Set(Object.values(draft.evidence))].map((p) => `"${p}"`).join(" · ");
	if (evidence) lines.push(`근거: ${evidence}`);
	return lines.join("\n");
}

/** 기록 전 확인 카드 (FR-12) + 날짜 확인(EX-04)·금액 확인(EX-11) 안내. */
export function confirmCard(draft: ExpenseDraft, payer: string, today: string): string {
	const income = draft.kind === "income";
	let text =
		(income ? "💰 수입으로 이렇게 기록할까요?\n" : "이렇게 기록할까요?\n") +
		summary(draft, payer, today);
	if (draft.date != null && draft.date !== today)
		text += `\n📌 오늘이 아닌 ${shortDay(draft.date, today)} ${income ? "수입" : "지출"}이에요.`;
	if (!amountMatchesEvidence(draft.amount, draft.evidence.amount)) {
		text += "\n⚠️ 금액이 근거 문구의 숫자와 달라요. 금액을 한 번 더 확인해 주세요.";
	}
	return text;
}

export type AskField = "amount" | "date" | "category";

const QUESTIONS: Record<AskField, string> = {
	amount: "금액을 못 읽었어요. 얼마였나요? (예: 12,000)",
	date: "날짜를 못 읽었어요. 언제 쓴 돈인가요? (예: 오늘, 어제, 11/29)",
	category:
		"품목(분류)을 잘 모르겠어요. 무엇을 구매하셨나요?\n아래에서 고르거나 직접 입력해 주세요. (예: 아이 실내화)",
};

const INCOME_QUESTIONS: Record<AskField, string> = {
	amount: QUESTIONS.amount,
	date: "날짜를 못 읽었어요. 언제 받은 돈인가요? (예: 오늘, 어제, 11/25)",
	category: "어떤 수입인지 모르겠어요.\n아래에서 고르거나 직접 입력해 주세요. (예: 월급)",
};

/** 빠진 값 하나만 묻습니다 (EX-02, EX-03). */
export function askField(
	field: AskField,
	draft: ExpenseDraft,
	payer: string,
	today: string,
): string {
	const questions = draft.kind === "income" ? INCOME_QUESTIONS : QUESTIONS;
	return summary(draft, payer, today) + "\n\n" + questions[field];
}

export function retryField(field: AskField): string {
	return {
		amount: "금액을 알아듣지 못했어요. 숫자로 알려 주세요. (예: 12,000)",
		date: "날짜를 알아듣지 못했어요. 오늘·어제 또는 11/29처럼 알려 주세요. (미래 날짜는 안 돼요)",
		category: "어떤 분류인지 모르겠어요. 아래 버튼에서 골라 주세요.",
	}[field];
}

/** 같은 날짜·같은 금액 기록이 있을 때 (EX-06). 판단은 사용자가 합니다. income: 수입 기록 (E3) */
export function duplicateQuestion(records: LedgerRecord[], today: string, income = false): string {
	const lines = [`⚠️ 이미 기록된 이 내역과 같은 ${income ? "입금" : "결제"}인가요?`];
	for (const r of records.slice(0, 3)) {
		const at = r.enteredAt.length >= 5 ? r.enteredAt.slice(-5) : r.enteredAt;
		lines.push(
			`• ${shortDay(r.date, today)} ${r.merchantItems} ${won(r.amount)} · ${r.enteredBy} 기록(${at})`,
		);
	}
	return lines.join("\n");
}

/** 승인취소·환불 문자 (EX-05). */
export function cancelQuestion(
	draft: ExpenseDraft,
	payer: string,
	today: string,
	target: LedgerRecord | null,
): string {
	let text = "결제 취소 문자예요.\n" + summary(draft, payer, today);
	if (target) {
		text += `\n\n원래 결제 기록: ${shortDay(target.date, today)} ${target.merchantItems} ${won(target.amount)} (${target.rowNumber}번째 줄)\n어떻게 할까요?`;
	} else {
		text += "\n\n원래 결제 기록은 찾지 못했어요. 마이너스 금액으로 기록할까요?";
	}
	return text;
}

/** 기록 완료 첫 줄 (FR-14) */
export const RECORDED = "기록했어요 ✅";
export const RECORDED_INCOME = "수입 기록했어요 ✅";

/** 오늘 총지출 (FR-15). 등록된 결제자는 0원이어도 보여 줍니다. */
/** 기록은 됐는데 시트를 다시 읽지 못했을 때 (합계 대신, G3-2) */
export function totalUnavailable(why: string): string {
	return `⚠️ 시트를 다시 읽지 못해서 합계는 못 보여 드려요. ${why}`;
}

export function dailyTotalText(total: DailyTotal, payers: string[]): string {
	const names = [...new Set([...payers, ...Object.keys(total.byPayer)])];
	const detail = names.map((n) => `${n} ${comma(total.byPayer[n] ?? 0)}`).join(" / ");
	return `오늘 총지출: ${won(total.total)} (${detail})`;
}

/** 한 달 수입 합계 (E2). total.day는 "YYYY-MM". 올해가 아니면 연도도 보여 줍니다 */
export function monthIncomeText(total: DailyTotal, payers: string[], today: string): string {
	const names = [...new Set([...payers, ...Object.keys(total.byPayer)])];
	const detail = names.map((n) => `${n} ${comma(total.byPayer[n] ?? 0)}`).join(" / ");
	const [y, m] = total.day.split("-").map(Number);
	const label = y === Number(today.slice(0, 4)) ? `${m}월` : `${y}년 ${m}월`;
	return `${label} 수입: ${won(total.total)} (${detail})`;
}

// ── 주간 보고서 (F2) ───────────────────────────────────────────────
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const dayWithDow = (date: string, today: string) =>
	`${shortDay(date, today)} ${DOW[new Date(`${date}T00:00:00Z`).getUTCDay()]}`;
const signed = (n: number) => (n > 0 ? `+${comma(n)}` : n < 0 ? `−${comma(-n)}` : "±0");

/** 주간 보고서 본문. 부부 합계만 (결제자별로 나누지 않음) */
export function weeklyReportText(
	summary: {
		range: { start: string; end: string };
		total: number;
		count: number;
		previousTotal: number;
		previousCount: number;
		categories: { name: string; amount: number; diff: number }[];
	},
	today: string,
	comment: string | null,
	/** 이번 달 예산 진행률 (B4). today는 보고서의 마지막 날 */
	budget: { today: string; spent: number; budget: number } | null = null,
): string {
	const { range } = summary;
	const lines = [
		`📊 주간 가계부 (${dayWithDow(range.start, today)} ~ ${dayWithDow(range.end, today)})`,
	];
	if (!summary.count) {
		lines.push("지난주에는 기록된 지출이 없어요.");
		if (budget) lines.push(budgetProgress(budget, today));
		return lines.join("\n");
	}
	let vs: string;
	const diff = summary.total - summary.previousTotal;
	if (!summary.previousCount) vs = "지난주 기록 없음";
	else if (diff === 0) vs = "지난주와 같아요";
	else {
		const pct =
			summary.previousTotal > 0
				? ` (${signed(Math.round((diff / summary.previousTotal) * 100))}%)`
				: "";
		vs = `지난주보다 ${won(Math.abs(diff))} ${diff > 0 ? "늘었어요" : "줄었어요"}${pct}`;
	}
	lines.push(`총지출 ${won(summary.total)} (${summary.count}건) · ${vs}`);
	lines.push("🏷 분류별 (지난주 대비)");
	for (const c of summary.categories)
		lines.push(
			`• ${c.name === UNKNOWN_CATEGORY ? UNKNOWN_MARK : c.name} ${won(c.amount)} (${signed(c.diff)})`,
		);
	if (budget) lines.push(budgetProgress(budget, today));
	if (comment) lines.push(`💬 ${comment}`);
	return lines.join("\n");
}

// ── 이번 달 예산 (B2) ──────────────────────────────────────────────
export const NO_BUDGET =
	"아직 정해 둔 예산이 없어요.\n" +
	"시트의 '설정' 탭에서 '지출 카테고리' 옆 '월간 목표 예산'에 금액을 적은 뒤 /budget 을 다시 보내 주세요.";

const percent = (spent: number, budget: number) => `${Math.round((spent / budget) * 100)}%`;

/** 주간 보고서의 예산 한 줄 (B4) */
function budgetProgress(b: { today: string; spent: number; budget: number }, today: string) {
	const month = Number(b.today.slice(5, 7));
	return `💰 ${month}월 예산 ${won(b.spent)} / ${won(b.budget)} (${percent(b.spent, b.budget)}, ${shortDay(b.today, today)}까지)`;
}

/** 기록 답장의 예산 알림 (B4): 80%나 예산을 넘어선 분류 */
export function budgetAlert({
	name,
	budget,
	spent,
}: {
	name: string;
	budget: number;
	spent: number;
}) {
	return spent > budget
		? `🔴 ${name} 이번 달 예산을 ${won(spent - budget)} 넘었어요 (${percent(spent, budget)})`
		: `🟡 ${name} 이번 달 예산의 ${percent(spent, budget)}를 썼어요 (${won(budget - spent)} 남음)`;
}

/** /budget 본문. 상태는 시트 대시보드와 같은 기준(80%부터 주의, 넘으면 초과) */
export function budgetText(s: {
	today: string;
	lines: { name: string; budget: number; spent: number }[];
	budget: number;
	spent: number;
	daysLeft: number;
	free: number;
	forecast: number | null;
}): string {
	const left = s.budget - s.spent;
	const text = [
		`💰 ${Number(s.today.slice(5, 7))}월 예산 (${shortDay(s.today, s.today)}까지)`,
		`쓴 돈 ${won(s.spent)} / ${won(s.budget)} (${percent(s.spent, s.budget)})`,
		left < 0 ? `⚠️ 예산을 ${won(-left)} 넘었어요` : `남은 예산 ${won(left)}`,
	];
	if (s.free >= 0)
		text.push(
			`아직 안 낸 고정지출을 빼면 하루 ${won(Math.floor(s.free / s.daysLeft))}씩 쓸 수 있어요 (${s.daysLeft}일 남음)`,
		);
	else if (left >= 0)
		text.push(`아직 안 낸 고정지출을 빼면, 생활비로 쓸 수 있는 돈은 ${won(-s.free)} 넘게 썼어요`);
	if (s.forecast !== null) {
		const about = Math.round(s.forecast / 10_000) * 10_000;
		const diff = about - s.budget;
		const vs = diff
			? `예산보다 ${won(Math.abs(diff))} ${diff > 0 ? "많아요" : "적어요"}`
			: "예산과 비슷해요";
		text.push(`📈 이대로면 월말에 약 ${won(about)} (${vs})`);
	}
	text.push("");
	for (const { name, budget, spent } of s.lines) {
		const label = name === UNKNOWN_CATEGORY ? UNKNOWN_MARK : name;
		if (!budget) text.push(`🔴 ${label} ${won(spent)} (예산 없음)`);
		else if (spent > budget)
			text.push(`🔴 ${label} ${won(spent - budget)} 초과 (${percent(spent, budget)})`);
		else
			text.push(
				`${spent / budget >= 0.8 ? "🟡" : "🟢"} ${label} ${won(budget - spent)} 남음 (${percent(spent, budget)})`,
			);
	}
	return text.join("\n");
}

// ── 기록 삭제 (F1) ─────────────────────────────────────────────────
type RecordKind = "expense" | "income";

/** 삭제 버튼 이름: "12/10 맥도날드 10,000원", 수입은 앞에 💰 */
export function removalLabel(kind: RecordKind, r: LedgerRecord, today: string): string {
	const what = (r.merchantItems || r.category || UNKNOWN_MARK).slice(0, 18);
	return `${kind === "income" ? "💰 " : ""}${shortDay(r.date, today)} ${what} ${won(r.amount)}`;
}

/** 지우기 전 확인 */
export function removalQuestion(kind: RecordKind, r: LedgerRecord, today: string): string {
	const income = kind === "income";
	return [
		`이 ${income ? "수입" : "지출"} 기록을 지울까요?`,
		`📅 ${shortDay(r.date, today)}  👤 ${r.payer}  ${income ? "🏦" : "💳"} ${r.paymentMethod}`,
		`${income ? "💼" : "🏪"} ${r.merchantItems || UNKNOWN_MARK}  🏷 ${r.category}  💰 ${won(r.amount)}`,
		`(${r.enteredBy} 입력, ${r.enteredAt})`,
	].join("\n");
}

export function removedText(kind: RecordKind, r: LedgerRecord, today: string): string {
	return `지웠어요 🗑 (${removalLabel(kind, r, today)})`;
}

export const REMOVE_LIST = "어떤 기록을 지울까요? (최근에 기록한 10건)";
export const NOTHING_TO_REMOVE = "지울 기록이 없어요.";
export const REMOVE_KEPT = "지우지 않았어요.";
export const UNDO_LABEL = "↩️ 방금 기록 취소";

// ── 온보딩 (FR-01~03) ──────────────────────────────────────────────
/** 한국 전용 안내 (G5-2) */
export const KOREA_ONLY = "🇰🇷 한국 카드사·은행 문자와 원화 영수증을 읽어요.";

export const WELCOME =
	"안녕하세요, 공동가계부예요 👋\n" +
	"결제 문자·영수증을 보내면 확인한 뒤 구글 시트 가계부에 적어 드려요.\n" +
	`${KOREA_ONLY}\n\n` +
	"가계부를 새로 만들까요, 쓰던 구글 시트 가계부를 쓸까요?";

// ── 도움말 (G5-2) ──────────────────────────────────────────────
/** /help: 자주 쓰는 것만. 고급 명령은 [⚙️ 더 보기] */
export const HELP =
	"📒 공동가계부 쓰는 법\n" +
	"• 카드 결제 문자를 붙여 넣거나 영수증 사진을 보내면 → 확인 카드 → [✅ 기록]\n" +
	'• 입금 문자나 "월급 380만원 들어왔어" → 수입으로 기록\n' +
	"• 잘못 기록했으면 바로 [↩️ 방금 기록 취소], 지난 기록은 /delete\n" +
	"• /weekly 지난주 요약 (일요일 아침에 자동으로도 와요)\n" +
	"• /budget 이번 달 남은 예산\n" +
	"• /invite 같이 쓸 사람 초대\n" +
	"• /feedback 운영자에게 의견 보내기\n\n" +
	KOREA_ONLY;

export const HELP_MORE_LABEL = "⚙️ 더 보기";
/** 사용 안내 페이지(/guide) 링크 버튼 */
export const GUIDE_LABEL = "📖 사용 안내";

/** [⚙️ 더 보기]: 메뉴에 없는 명령 (admin이면 운영자 명령도) */
export function helpMore(admin: boolean): string {
	const lines = [
		"⚙️ 더 보기",
		"• /sheet 연결된 시트 보기, 다른 시트로 바꾸기",
		"• /name 새이름 — 내 이름(결제자) 바꾸기",
		"• /sync 시트의 '출력설정' 탭대로 가계부 탭 다시 쓰기 (달마다 정리되는 가계부를 쓸 때)",
		"• /start 처음 안내 다시 보기",
		"• /leave 공동가계부 그만 쓰기 (만든 분: 가계부 지우기, 멤버: 나가기)",
	];
	if (admin)
		lines.push("", "운영자: /report 사용 보고서·지표, /inbox 받은 의견·문자 형식, /announce 공지");
	return lines.join("\n");
}

export function templatePreview(): string {
	return (
		"이런 가계부를 만들어 드릴게요.\n" +
		`• 지출내역 탭: ${LEDGER_COLUMNS.slice(0, 7).join(" | ")}\n` +
		`• 분류표 탭: ${DEFAULT_CATEGORIES.join(", ")} (직접 수정 가능)`
	);
}

export const COPY_TEMPLATE_LABEL = "📄 가계부 사본 만들기";
export const COPY_EMAIL_LABEL = "📋 공유할 이메일 복사";

/**
 * 시트 공유 안내 (FR-02, G4). how: template(템플릿 사본 링크 버튼이 있음) / blank(빈 시트) / existing(쓰던 가계부)
 */
export function shareSteps(serviceEmail: string, how: "template" | "blank" | "existing"): string {
	const first = {
		template:
			"이런 가계부를 드릴게요: 지출내역·분류표 탭과 달마다 정리되는 가계부 탭.\n\n" +
			"1) 아래 [📄 가계부 사본 만들기]를 눌러 구글에서 [사본 만들기]를 눌러 주세요 (내 구글 드라이브에 생겨요)",
		blank: "1) sheets.new 에서 빈 시트를 만들어 주세요",
		existing: "1) 가계부 시트를 열어 주세요",
	}[how];
	return (
		`${first}\n` +
		`2) 오른쪽 위 [공유] → 아래 이메일을 '편집자'로 추가해 주세요 ([📋 공유할 이메일 복사]를 누르면 복사돼요)\n` +
		`   ${serviceEmail}\n` +
		`3) 시트 주소(브라우저 주소창)를 복사해서 여기에 붙여 넣어 주세요`
	);
}

/** 다른 가구가 쓰는 시트를 연결하려 할 때 (G2: 시트 하나 = 가구 하나) */
export const SHEET_TAKEN =
	"이 시트는 이미 다른 가계부에서 쓰고 있어요. 다른 시트 주소를 보내 주세요. (그 가계부를 같이 쓰려면 가계부를 만든 분께 초대를 받아 주세요)";

// ── 가구·멤버 (G2-2) ──────────────────────────────────────────────
/** 베타 명단에 없는 사람이 새 가계부를 만들려 할 때 */
export const BETA_CLOSED =
	"지금은 초대받은 분만 공동가계부를 쓸 수 있어요 🙏\n가계부를 쓰고 있는 분께 초대 링크(/invite)를 받아 주세요.";

/** 1:1 대화의 베타 안내 뒤에 붙는 내 ID (G7): 운영자가 베타 명단(ALLOWED_USERS)에 그대로 넣는 형식 */
export function betaIdText(userKey: string): string {
	return `베타에 참여하고 싶으면 아래 ID를 운영자에게 보내 주세요.\n내 ID: ${userKey}`;
}
export const COPY_ID_LABEL = "📋 내 ID 복사";

/** 가계부를 만든 사람만 할 수 있는 일 */
export const CHOOSE_HOUSEHOLD = "이 채팅방에서 어떤 가계부를 쓸까요?";

export const OWNER_ONLY = "가계부를 만든 분만 할 수 있어요.";

// ── 그만 쓰기 (G6-1, /leave) ───────────────────────────────────
export const LEAVE_OWNER_LABEL = "🗑 가계부 지우기";
export const LEAVE_MEMBER_LABEL = "👋 나가기";
export const LEAVE_KEEP_LABEL = "그만두기";

/** 가계부를 만든 분의 /leave: 가구 전체를 지움 */
export function leaveOwnerQuestion(otherMembers: string[]): string {
	const others = otherMembers.length
		? `\n• ${otherMembers.join(", ")}님도 더 이상 이 가계부를 쓸 수 없어요`
		: "";
	return (
		"공동가계부에서 이 가계부를 지울까요?\n" +
		"• 공동가계부에 저장된 연결·멤버·초대, 이 가계부의 채팅방들에 남은 확인 대기 카드를 지워요" +
		others +
		"\n• 사용 기록은 채팅방을 알 수 없게 바꾸고 숫자만 남겨요" +
		"\n• 구글 시트와 그 안의 기록은 지우지 않아요 (내 시트라서 그대로 남아요)"
	);
}

/** 멤버의 /leave: 나만 빠짐 */
export function leaveMemberQuestion(ownerName: string): string {
	return (
		`${ownerName}님의 가계부에서 나갈까요?\n` +
		"• 이 가계부에 더 기록할 수 없고, 다시 쓰려면 초대를 받아야 해요\n" +
		"• 이미 시트에 적힌 기록은 그대로 남아요"
	);
}

export const LEAVE_KEPT = "그대로 둘게요 🙂";
export const NOTHING_TO_LEAVE = "이 채팅방에 연결된 가계부가 없어요.";

/** 가구를 지운 뒤: 시트 공유는 직접 끊도록 안내 (봇은 시트 공유를 바꿀 수 없음) */
export function householdDeletedText(serviceEmail: string): string {
	return (
		"공동가계부에서 가계부를 지웠어요 🗑\n\n" +
		"마지막으로 구글 시트의 [공유]에서 아래 이메일을 지워 주세요. 그러면 공동가계부가 시트를 더 열 수 없어요.\n" +
		`   ${serviceEmail}\n\n` +
		"다시 쓰고 싶으면 언제든 /start 를 보내 주세요."
	);
}

export function leftText(ownerName: string): string {
	return `${ownerName}님의 가계부에서 나갔어요 👋\n다시 같이 쓰려면 ${ownerName}님께 초대 링크(/invite)를 받아 주세요.`;
}

export function useHouseholdLabel(ownerName: string): string {
	return `🏠 ${ownerName}님의 가계부를 여기서 쓰기`;
}

export function joinQuestion(name: string, ownerName: string): string {
	return `${name}님이 이 가계부를 같이 쓰고 싶어 해요.\n${ownerName}님, 멤버로 추가할까요? (멤버가 되면 결제자 이름으로 '${name}'을 써요)`;
}

export function joinedText(name: string): string {
	return `${name}님이 가계부 멤버가 됐어요 🎉 이제 결제 문자나 영수증 사진을 보내 주세요.`;
}

export function joinRejectedText(name: string): string {
	return `${name}님은 추가하지 않았어요.`;
}

export const INVITE_INVALID =
	"초대 링크가 만료됐거나 이미 쓰인 링크예요. 가계부를 쓰는 분께 새 링크(/invite)를 받아 주세요.";

export const ALREADY_MEMBER = "이미 이 가계부의 멤버예요.";

export function inviteText(link: string, days: number): string {
	return `아래 링크를 같이 쓸 분께 보내 주세요. 링크를 누르면 이 가계부의 멤버가 돼요.\n${link}\n(한 번만 쓸 수 있고 ${days}일 동안 유효해요. 단톡방이라면 그냥 방에 초대해도 돼요)`;
}

export function attachedText(ownerName: string): string {
	return `✅ 이 채팅방에서 ${ownerName}님의 가계부를 같이 써요. 결제 문자나 영수증 사진을 보내 주세요.`;
}

export function nameText(name: string): string {
	return `지금 이름은 '${name}'이에요. 바꾸려면 /name 새이름 처럼 보내 주세요. (예: /name 영희)`;
}

export function renamedText(name: string): string {
	return `이제 '${name}'(으)로 기록할게요. 이미 기록된 줄의 이름은 그대로예요.`;
}

export const NAME_INVALID = "이름은 1~12자로, 쉼표(,) 없이 적어 주세요. 예: /name 영희";

export const ADMIN_ONLY = "운영자만 볼 수 있어요.";

// ── 운영자 공지 (G6-2, /announce) ────────────────────────────────
export const ANNOUNCE_USAGE =
	"공지할 내용을 명령 뒤에 써 주세요. 예: /announce 오늘 밤 10시에 10분쯤 점검해요\n가구마다 한 곳(단톡방 먼저)으로 가요.";
export const ANNOUNCE_BUSY = "앞의 공지를 아직 보내고 있어요. 다 보낸 뒤에 다시 해 주세요.";
export const ANNOUNCE_KEPT = "공지를 보내지 않았어요.";

/** 받는 사람에게 가는 모양 */
export function announcement(text: string): string {
	return `📢 공동가계부 알림\n\n${text}`;
}

export function announcePreview(text: string, count: number): string {
	return `이렇게 ${count}곳(가구마다 한 곳)에 보낼게요.\n\n${announcement(text)}`;
}

export function announceSendLabel(count: number): string {
	return `📢 ${count}곳에 보내기`;
}

export function announceStarted(count: number): string {
	return count
		? `📢 ${count}곳에 보내기 시작했어요. 다 보내면 알려 드릴게요.`
		: "보낼 가구가 없어요.";
}

export function announceDone(sent: number, failed: number): string {
	const tail = failed
		? ` (보내지 못한 곳 ${failed}곳: 봇을 내보냈거나 막은 채팅방일 수 있어요)`
		: "";
	return `📢 공지를 ${sent}곳에 보냈어요.${tail}`;
}

export const ASK_SHEET_URL =
	"시트 주소를 글로 붙여 넣어 주세요. (https://docs.google.com/spreadsheets/d/…)";

export function sheetInfoText(sheetId: string, ledgerTab: string): string {
	return `지금 연결된 가계부예요: https://docs.google.com/spreadsheets/d/${sheetId}/edit
(기록 탭: ${ledgerTab})`;
}

/** 시트 연결 완료. memberSlots: 출력설정의 {멤버N} → 출력 값 (템플릿 사본, G4) */
export function linkedText(ledgerTab: string, memberSlots: [number, string][] = []): string {
	let text = "✅ 가계부 준비 완료! 이제 결제 문자나 영수증 사진을 보내주세요. (쓰는 법: /help)";
	if (ledgerTab !== "지출내역")
		text += `\n(기존 '지출내역' 탭은 그대로 두고 '${ledgerTab}' 탭에 기록할게요)`;
	if (memberSlots.length) {
		const who = (n: number) =>
			n === 1 ? "가계부를 만든 분(나)" : n === 2 ? "다음에 들어온 분" : `${n}번째로 들어온 분`;
		text +=
			"\n\n👫 달마다 정리되는 가계부에는 이렇게 적혀요: " +
			memberSlots.map(([n, value]) => `${who(n)} → ${value}`).join(", ") +
			"\n반대라면 시트의 '출력설정' 탭 [사용자 대응]에서 바꿔 주세요. 같이 쓸 분은 /invite 로 초대해요.";
	}
	return text;
}

// ── 출력 가계부 (D1, FR-22) ────────────────────────────────────────
/** 기록·삭제 뒤 출력 반영 실패 (기록은 됨). tab: 출력 탭 이름 (설정을 읽기 전에 실패하면 null) */
export function outputSyncFailed(
	tab: string | null,
	why: string,
	kind: "expense" | "income" = "expense",
): string {
	const ledger = kind === "income" ? "수입내역" : "지출내역";
	return `⚠️ ${tab ?? "출력 가계부"} 반영은 실패했어요 (${why}). ${ledger}에는 기록됐어요. /sync 로 다시 해 주세요`;
}

export function outputNotConfigured(configTab: string): string {
	return `'${configTab}' 탭이 없어서 지출내역에만 기록하고 있어요. 출력 가계부를 쓰려면 '${configTab}' 탭을 만들어 주세요`;
}

/** /sync 결과. skippedIncome: 출력설정에 {구분}이 없어서 출력하지 않은 수입 기록 수 (E3) */
export function outputSynced(
	results: { tab: string; written: number; cleared: number; income: number }[],
	skippedIncome = 0,
): string {
	const hint = skippedIncome
		? `\nℹ️ 수입 ${skippedIncome}건은 출력하지 않았어요. '출력설정' [열 대응]의 '구분' 값을 {구분}으로 바꾸면 함께 나와요`
		: "";
	if (!results.length)
		return "출력 가계부에 반영할 기록이 없어요 (출력설정의 '시작 달' 이후 기록 없음)" + hint;
	const tabs = results.map((r) => `'${r.tab}'`).join("·");
	const written = results.reduce((sum, r) => sum + r.written, 0);
	const income = results.reduce((sum, r) => sum + r.income, 0);
	const cleared = results.reduce((sum, r) => sum + r.cleared, 0);
	const what = income ? `지출 ${written - income}건·수입 ${income}건` : `지출내역 ${written}건`;
	const note = cleared ? ` (지워진 기록 ${cleared}줄 정리)` : "";
	return `${tabs} 탭에 ${what}을 다시 반영했어요 ✅${note}${hint}`;
}

export const NOT_EXPENSE =
	"지출 내역이 아닌 것 같아요. 결제·입금 문자나 영수증 사진, 또는 '월급 380만원 들어왔어'처럼 보내주세요 🙂";
// ── 비용 보호 (G3) ─────────────────────────────────────────────
export const PAUSED =
	"지금 공동가계부가 잠시 쉬고 있어요 🙏 곧 다시 열게요. (확인을 기다리는 내역의 버튼은 그대로 쓸 수 있어요)";
export const SERVICE_BUSY =
	"오늘은 쓰는 분이 많아 더 처리하지 못해요 🙏 내일 다시 보내 주세요. (확인을 기다리는 내역의 버튼은 그대로 쓸 수 있어요)";
export function dailyLimitText(kind: "photo" | "text", limit: number): string {
	const what = kind === "photo" ? `영수증 사진은 하루 ${limit}장` : `하루 ${limit}건`;
	return `오늘은 더 처리할 수 없어요. 한 가계부에서 ${what}까지 읽어요 🙏 내일 다시 보내 주세요.`;
}

export const LLM_FAILED = "지금 처리하지 못했어요. 잠시 후 다시 보내주세요.";
export const EXPIRED = "만료된 요청이에요. 다시 보내주세요.";
export const TOO_LONG = "글이 너무 길어요 (1,000자까지). 결제 문자 하나씩 보내 주세요.";
export const ASK_CORRECTION =
	"고칠 내용을 알려 주세요. 예: '분류는 육아야', '금액은 12,000원', '날짜는 11/29'";
export const CANCELLED = "기록하지 않았어요.";
export const INVALID_IMAGE = "사진을 읽을 수 없어요. 다른 사진으로 다시 보내주세요.";
export const INTERRUPTED =
	"⚠️ 앞의 입력을 처리하다가 중단됐어요. 시트에 기록됐는지 확인하고, 안 됐으면 다시 보내 주세요.";
export const QUEUED = "⏳ 앞의 내역을 읽고 있어요. 순서대로 처리할게요.";
export const READING_RECEIPT = "🧾 영수증 읽는 중이에요… (10초쯤 걸려요)";

// ── 운영자에게 보내기 (G5-1) ─────────────────────────────────────
export const WRONG_READ_LABEL = "🙋 잘못 읽었어요";

/** [잘못 읽었어요]를 누르면: 보낼 내용을 그대로 보여 주고 묻기 */
export function formatReportQuestion(masked: string): string {
	return (
		"이 문자의 형식을 운영자에게 보내서 다음부터 잘 읽게 할게요.\n" +
		"숫자는 0으로, 이름·가게 같은 글자는 ○로 바꿨어요. 아래 내용만 보내요:\n\n" +
		masked
	);
}

export const FEEDBACK_SENT = "보냈어요. 고마워요 🙏";
export const FEEDBACK_KEPT = "보내지 않았어요.";
export const FEEDBACK_UNAVAILABLE = "지금은 의견을 받을 수 없어요.";
export const ASK_FEEDBACK =
	"운영자에게 보낼 의견을 다음 메시지로 적어 주세요. (불편한 점, 바라는 기능 무엇이든 좋아요)";

/** 운영자 알림 (1:1) */
export function inboxNotice(item: InboxItem): string {
	return item.kind === "format"
		? `📨 잘못 읽은 문자 형식 (${item.note})\n\n${item.text}`
		: `📨 새 의견 (${item.note})\n\n${item.text}`;
}

/** /inbox: 최근 받은 것 */
export function inboxText(items: InboxItem[], total: number): string {
	if (!items.length) return "받은 의견·문자 형식이 없어요.";
	const lines = items.map(
		(i) =>
			`• ${i.at} ${i.kind === "format" ? `문자 형식 (${i.note})` : `의견 (${i.note})`}\n${i.text}`,
	);
	return [`📨 받은 의견·문자 형식 (최근 ${items.length}건 / 모두 ${total}건)`, ...lines].join(
		"\n\n",
	);
}
