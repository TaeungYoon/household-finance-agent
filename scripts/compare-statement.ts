// @ts-nocheck — Node.js로 실행하는 개발용 스크립트 (Workers 타입 검사 대상 아님)
/**
 * 카드 명세서(.xlsx)를 가계부의 지출내역과 비교합니다 (B1). AI는 쓰지 않습니다.
 * 가계부에 없는 결제는 시트의 임시 탭(`명세서 확인`)에 적어 두고, 거기서 체크한 것만 지출내역에 추가합니다 (B3).
 *
 * 준비: 명세서를 samples/real/ 에 넣기(커밋 안 됨), .dev.vars에 GOOGLE_SERVICE_ACCOUNT·STATEMENT_SHEET(시트 주소)
 * 1. 비교·임시 탭: npm run statement          (가장 최근에 넣은 명세서. 고르려면 뒤에 파일 이름이나 그 일부)
 * 2. 시트에서 확인: 넣을 줄에 체크, 분류 고치기
 * 3. 반영:         npm run statement:apply    (추가한 뒤 임시 탭 삭제)
 * 형식만 확인:     npm run statement -- --check
 * 그 밖의 옵션: [--sheet "시트 주소"] [--issuer 삼성] [--from 2026-12-06] [--yes: 묻지 않고 진행]
 *
 * 결과에 실제 결제 내용이 나오므로 화면을 공유하거나 커밋하지 마세요.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs, parseEnv } from "node:util";
import { nowIn } from "../src/core/dates.ts";
import { GoogleSheetsApi, parseServiceAccount, SheetError } from "../src/core/google.ts";
import { LEDGER_TAB, LedgerSheet, parseSheetId } from "../src/core/sheets.ts";
import { compareStatement, issuerFromLedger } from "../src/core/statement/compare.ts";
import { parseStatement } from "../src/core/statement/parse.ts";
import {
	applyReview,
	createReviewTab,
	readReview,
	REVIEW_TAB,
} from "../src/core/statement/review.ts";
import { readXlsx, StatementError } from "../src/core/statement/xlsx.ts";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		sheet: { type: "string" }, // 없으면 .dev.vars의 STATEMENT_SHEET
		check: { type: "boolean", default: false }, // 명세서 형식만 확인 (시트를 읽지 않음)
		tab: { type: "string", default: LEDGER_TAB },
		apply: { type: "boolean", default: false }, // 임시 탭에서 체크한 줄을 가계부에 추가
		yes: { type: "boolean", default: false }, // 묻지 않고 진행
		issuer: { type: "string" }, // 파일과 가계부 기록에서 카드사를 못 찾았을 때
		from: { type: "string" }, // 가계부를 쓰기 시작한 날
	},
});

const won = (n) => `${n.toLocaleString("en-US")}원`;
const lineText = (l) => `${l.date} ${l.merchant} ${won(l.amount)} (${l.sheet} ${l.row}번째 줄)`;
const recordText = (r) =>
	`${r.date} ${r.merchantItems} ${won(r.amount)} (가계부 ${r.rowNumber}번째 줄, ${r.paymentMethod || "결제수단 없음"})`;
const pairText = (p) => `${lineText(p.line)}\n     ↔ ${recordText(p.record)}`;
const show = (title, items, text) => {
	console.log(`\n${title}: ${items.length}건`);
	for (const item of items) console.log(`   ${text(item)}`);
};

const FOLDER = "samples/real";

/** 이름을 안 적으면 가장 최근에 넣은 .xlsx, 적으면 그 이름이 든 파일. 경로를 그대로 적어도 됨 */
function findFile(name) {
	if (name && existsSync(name)) return name;
	const files = (existsSync(FOLDER) ? readdirSync(FOLDER) : [])
		.filter((f) => /\.xlsx$/i.test(f) && !f.startsWith("~$")) // ~$는 엑셀이 열어 둔 파일의 임시 파일
		.map((f) => ({ name: f, at: statSync(`${FOLDER}/${f}`).mtimeMs }))
		.sort((a, b) => b.at - a.at);
	if (!files.length) throw new StatementError(`${FOLDER}/ 폴더에 명세서(.xlsx)가 없어요`);
	if (!name) return `${FOLDER}/${files[0].name}`;
	const plain = (f) => f.normalize("NFC").replace(/\.xlsx$/i, "");
	const found =
		files.filter((f) => plain(f.name) === plain(name))[0] ??
		(() => {
			const some = files.filter((f) => plain(f.name).includes(plain(name)));
			if (some.length > 1)
				throw new StatementError(
					`'${name}'이 든 파일이 여러 개예요: ${some.map((f) => f.name).join(", ")}`,
				);
			return some[0];
		})();
	if (!found) throw new StatementError(`'${name}' 파일을 ${FOLDER}/ 폴더에서 찾지 못했어요`);
	return `${FOLDER}/${found.name}`;
}

/** y라고 답해야 true. 키보드로 답할 수 없으면 시트를 바꾸지 않도록 false (한글 상태의 ㅛ도 받음) */
async function agree(question) {
	if (values.yes) return true;
	if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return /^(y|yes|ㅛ|네|예)$/i.test((await rl.question(question)).trim());
	} finally {
		rl.close();
	}
}

function openLedger() {
	const env = parseEnv(readFileSync(".dev.vars", "utf8"));
	const sheet = values.sheet ?? env.STATEMENT_SHEET;
	if (!sheet) throw new StatementError(".dev.vars에 STATEMENT_SHEET(시트 주소)를 적어 주세요");
	const api = new GoogleSheetsApi(parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT));
	return { api, ledger: new LedgerSheet(api, parseSheetId(sheet), values.tab) };
}

/** 임시 탭에서 체크한 줄 → 가계부 → 임시 탭 삭제 */
async function apply() {
	const { api, ledger } = openLedger();
	const review = await readReview(api, ledger.spreadsheetId);
	show("가계부에 넣을 결제", review.rows, (r) =>
		[r.date, r.merchantItems, won(r.amount), r.category, r.payer].join(" · "),
	);
	console.log(
		`합계 ${won(review.rows.reduce((sum, r) => sum + r.amount, 0))}, 체크하지 않은 ${review.unchecked}건은 넣지 않아요`,
	);
	const question = review.rows.length
		? `\n'${values.tab}'에 넣고 '${REVIEW_TAB}' 탭을 지울까요? (y = 예, Enter = 취소) `
		: `\n체크한 줄이 없어요. 넣지 않고 '${REVIEW_TAB}' 탭만 지울까요? (y = 예, Enter = 취소) `;
	if (!(await agree(question))) return console.log("취소했어요. 시트는 그대로예요.");
	const { added, recorded } = await applyReview(api, ledger, review, nowIn("Asia/Seoul").stamp);
	show(
		"그사이 이미 기록되어 뺀 결제",
		recorded,
		(r) => `${r.date} ${r.merchantItems} ${won(r.amount)}`,
	);
	console.log(`\n✅ ${added.length}건을 넣고 '${REVIEW_TAB}' 탭을 지웠어요.`);
	if (added.length) console.log("텔레그램 봇에 /sync 를 보내면 월별 탭에도 반영돼요.");
}

/** 명세서를 읽어 비교하고, 원하면 임시 탭을 만듦 */
async function compare() {
	const file = findFile(positionals[0]);
	console.log(`명세서: ${file}`);
	const statement = parseStatement(
		await readXlsx(new Uint8Array(readFileSync(file))),
		nowIn("Asia/Seoul").date,
	);
	if (values.issuer) statement.issuer = values.issuer;
	const { lines, parts } = statement;
	console.log(`카드사 ${statement.issuer ?? "파일에 없음"}, 결제 ${lines.length}건`);
	for (const p of parts) {
		const stated =
			p.statedTotal === null
				? "적힌 합계 없음"
				: `적힌 합계 ${won(p.statedTotal)} ${p.statedTotal === p.sum ? "✅" : "⚠️ 다름"}`;
		console.log(
			`- '${p.sheet}' ${p.count}줄(앞 탭과 겹쳐 뺌 ${p.repeated}), 합 ${won(p.sum)} / ${stated}`,
		);
		console.log(`  찾은 열 ${JSON.stringify(p.columns)}`);
		if (p.unread.length) console.log(`  ⚠️ 못 읽은 줄: ${p.unread.join(", ")}`);
	}

	if (!values.check) {
		const { api, ledger } = openLedger();
		const records = await ledger.records();
		if (!statement.issuer) {
			statement.issuer = issuerFromLedger(statement, records);
			console.log(
				statement.issuer
					? `카드사: 가계부 기록을 보고 ${statement.issuer}(으)로 정했어요`
					: "카드사를 정하지 못했어요. 알면 뒤에 --issuer 카드사 를 붙여 주세요",
			);
		}
		const c = compareStatement(statement, records, values.from);
		console.log(`\n비교 기간 ${c.from} ~ ${c.to}`);
		console.log(`✅ 일치: ${c.matched.length}건`);
		show("❗ 가계부에 없음", c.statementOnly, lineText);
		show("❗ 금액이 다름", c.amountDiffers, pairText);
		show("❗ 취소됐는데 가계부에 남음", c.cancelledInStatement, pairText);
		show("❗ 두 번 적었을 수 있음", c.maybeDuplicate, recordText);
		show("❓ 명세서에 없음", c.ledgerOnly, recordText);
		show("❓ 가게 이름이 다름 (금액·날짜는 같음)", c.nameDiffers, pairText);
		show("❓ 어느 카드인지 모르는 기록", c.unknownCard, recordText);
		show("ℹ️ 원래 결제를 못 찾은 취소", c.cancelOnly, lineText);
		show("ℹ️ 연회비·수수료", c.fees, lineText);
		console.log(`\nℹ️ 가계부 시작(${c.ledgerStart}) 전 결제: ${c.beforeLedger.length}건`);

		if (!c.statementOnly.length) return;
		const question = `\n가계부에 없는 ${c.statementOnly.length}건을 시트의 '${REVIEW_TAB}' 임시 탭에 적을까요? (y = 예, Enter = 아니요) `;
		if (!(await agree(question))) return;
		await createReviewTab(api, ledger, c, records, {
			issuer: statement.issuer,
			stamp: nowIn("Asia/Seoul").stamp,
		});
		console.log(
			`\n✅ 시트에 '${REVIEW_TAB}' 탭을 만들었어요. 넣을 줄에 체크한 뒤 npm run statement:apply 를 실행해 주세요.`,
		);
	}
}

try {
	await (values.apply ? apply() : compare());
} catch (error) {
	if (!(error instanceof StatementError || error instanceof SheetError)) throw error;
	console.error(`❌ ${error.message}`);
	process.exitCode = 1;
}
