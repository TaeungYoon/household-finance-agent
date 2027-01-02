/**
 * 영어 공개 페이지 (/en/…). 한국어 페이지(ko.ts)를 옮긴 것이고, 처리방침·약관은 한국어가 원본입니다.
 * 봇은 한국어로만 답하므로 버튼 이름은 한국어 그대로 쓰고 뒤에 영어 뜻을 붙입니다.
 */
import { MAX_TEXT } from "../core/agent.ts";
import * as fmt from "../core/formatter.ts";
import { DEFAULT_LIMITS } from "../core/quota.ts";
import { chat, EDIT_EXAMPLE, RECORD_EXAMPLE, START_EXAMPLE } from "./chat.ts";
import { PRIVACY_DATE, TERMS_DATE } from "./dates.ts";
import { btn, faq, GUIDE_CSS, layout, note, SERVICE, startButton, steps } from "./layout.ts";

const S = SERVICE.en;
const KO = SERVICE.ko;

/** 한국어 원본이 우선한다는 안내 */
const OFFICIAL =
	'<p class="small">This is a translation for convenience. The <a href="__KO__">Korean version</a> is the official one.</p>';

export function about(contact: string): string {
	return layout(
		"en",
		"about",
		`About ${S}`,
		`<p>${S} (${KO}) is a Telegram bot for couples and families. Send it a card payment text or a receipt photo,
confirm what it read, and it writes the record into <b>your own Google Sheets budget</b>.</p>
<h2>How it works</h2>
<ol>
<li>Open the bot in Telegram and send <code>/start</code>.</li>
<li>Make a budget sheet from our template (make a copy), or connect one you already use.</li>
<li>Paste a payment text or send a receipt photo. A confirmation card appears; tap ${btn("✅ 기록", "Record")} to save it to the sheet.</li>
<li>Invite your partner with <code>/invite</code>, or add the bot to a group chat.</li>
</ol>
<p>See the <a href="/en/guide">user guide</a> for details.</p>
<h2>Good to know</h2>
<ul>
<li>It is in beta and free. There is a daily limit on how much it can read.</li>
<li>It reads Korean card and bank texts and Korean (KRW) receipts only. The bot replies in Korean.</li>
<li>AI can misread. Please check the confirmation card before you record.</li>
<li>Your records stay in your Google Sheet. To stop using it, send <code>/leave</code> to the bot.</li>
</ul>
<h2>Contact</h2>
<p>${contact}</p>`,
	);
}

export function privacy(contact: string): string {
	return layout(
		"en",
		"privacy",
		"Privacy policy",
		`${OFFICIAL.replace("__KO__", "/privacy")}
<p>${S} (the "Service") handles your personal information as follows.</p>

<h2>1. What we process and why</h2>
<table>
<tr><th>Item</th><th>Purpose</th><th>Kept for</th></tr>
<tr><td>Telegram user ID, Telegram name (or the name you set), chat ID</td><td>Checking budget members, showing who paid, replying</td><td>Until you delete the budget or leave it</td></tr>
<tr><td>ID and tab names of the Google Sheet you connect</td><td>Writing records</td><td>Until you delete the budget</td></tr>
<tr><td>Payment details waiting for confirmation (date, amount, store, category, etc. as read)</td><td>Keeping the confirmation card until you tap Record; undoing the last record</td><td>Deleted when recorded or cancelled, otherwise after 7 days</td></tr>
<tr><td>Usage log (result and processing time, chat ID). No payment details</td><td>Checking service quality</td><td>When you delete the budget, the chat ID is removed and only counts remain</td></tr>
<tr><td>Usage-stage dates (first start, sheet connected, first record), kept only with a random number, without user or chat IDs</td><td>Improving the service (how it is used)</td><td>Kept as anonymous counts</td></tr>
<tr><td>Daily usage counts</td><td>Daily limits (cost protection)</td><td>Deleted after 8 days</td></tr>
<tr><td>Feedback you send, and text formats sent with "잘못 읽었어요" (amount, store, name and card number masked)</td><td>Fixing errors, improving the service</td><td>Until handled (deleted at once if you ask)</td></tr>
</table>
<p>We do not store the original payment text. Receipt photos are kept in memory only while being read and are not stored.
Records in your Google Sheet are yours to manage (the sheet's <code>원문</code> column holds only the words used as evidence).</p>

<h2>2. Processors and transfers abroad</h2>
<p>To run the Service we use the companies below, and data is sent to and stored on servers outside Korea each time you use it.</p>
<table>
<tr><th>Company (country)</th><th>What they do</th><th>Items</th><th>Kept for</th></tr>
<tr><td>Cloudflare, Inc. (USA and Cloudflare data centers)</td><td>Running and storing the Service, reading texts and photos with AI (Workers AI)</td><td>All items in section 1, texts and photos to read</td><td>Same as section 1. AI processing is not stored</td></tr>
<tr><td>Google LLC (USA)</td><td>Reading and writing Google Sheets</td><td>Sheet ID, budget records</td><td>In your sheet until you delete them</td></tr>
<tr><td>Telegram (UAE and others)</td><td>Sending and receiving messages</td><td>Messages, user and chat IDs</td><td>Per Telegram's policy</td></tr>
</table>
<p class="small">Their privacy policies:
<a href="https://www.cloudflare.com/privacypolicy/">Cloudflare</a>,
<a href="https://policies.google.com/privacy">Google</a>,
<a href="https://telegram.org/privacy">Telegram</a>.
If you do not agree to the transfer abroad, please do not use the Service; it cannot work without it.</p>

<h2>3. Your rights and how to delete</h2>
<ul>
<li>Send <code>/leave</code> to the bot: the budget's creator deletes the budget information we store (connection, members, invites, pending cards); a member leaves the budget. Usage logs are made anonymous.</li>
<li>Your Google Sheet and its records are yours and we do not delete them. Remove the service account in the sheet's Share settings and we can no longer open it.</li>
<li>You can delete Telegram messages in Telegram.</li>
<li>For other requests (access, correction, deletion, stopping processing), contact us below.</li>
</ul>

<h2>4. How we protect it</h2>
<ul>
<li>Secret keys (bot token, service account key) are kept only in encrypted settings, never in code or logs.</li>
<li>Error logs do not include payment texts, amounts or card numbers.</li>
<li>Messages from people who are not members of a budget are not processed.</li>
</ul>

<h2>5. Children under 14</h2>
<p>Children under 14 may not use the Service.</p>

<h2>6. Contact (privacy officer)</h2>
<p>${contact}</p>

<p class="small">Effective: ${PRIVACY_DATE.en}</p>`,
	);
}

export function terms(contact: string): string {
	return layout(
		"en",
		"terms",
		"Terms of use",
		`${OFFICIAL.replace("__KO__", "/terms")}
<h2>1. The Service</h2>
<p>${S} reads payment texts and receipts sent through Telegram and writes the details you confirm into your Google Sheet.
It is in beta and free.</p>

<h2>2. Use</h2>
<ul>
<li>It is built for Korean card and bank texts and Korean receipts.</li>
<li>During the beta, only invited people can create a new budget.</li>
<li>To control costs there is a daily limit, and AI reading may be paused when needed.</li>
<li>The Service may change or stop without notice. Important changes are announced through the bot.</li>
</ul>

<h2>3. Your responsibilities</h2>
<ul>
<li>AI can misread. Details you record after checking the confirmation card are treated as confirmed by you.</li>
<li>You manage your Google Sheet, its records and its sharing settings.</li>
<li>Do not send other people's payment information without consent, or use the Service to disrupt it.</li>
</ul>

<h2>4. Limitation of liability</h2>
<p>The Service is provided free and as is. To the extent the law allows, we are not liable for misread or missing records
or for losses caused by interruptions. Please check important records in your sheet.</p>

<h2>5. Stopping</h2>
<p>You can stop at any time by sending <code>/leave</code> to the bot. We may stop your use if you break these terms.</p>

<h2>6. Privacy</h2>
<p>See the <a href="/en/privacy">privacy policy</a>.</p>

<h2>7. Contact</h2>
<p>${contact}</p>

<p class="small">Effective: ${TERMS_DATE.en}. These terms are governed by the laws of the Republic of Korea.</p>`,
	);
}

/** 봇 열기 단계. bot(봇 아이디)을 알면 t.me 링크 버튼, 모르면 검색 안내 */
/** 베타 기간 안내 (G7) / During the beta: the bot shows your ID; send it to the person who invited you */
const BETA_NOTE = note(
	"tip",
	"🧪 During the beta",
	`If the bot replies <b>"초대받은 분만 쓸 수 있어요"</b> (only invited people can use it) after START, copy <b>내 ID</b> (your ID) below it with ${btn(fmt.COPY_ID_LABEL, "Copy my ID")} and send it to the person who invited you. You don't need to look up your ID anywhere else. Once they say you're on the list, send <code>/start</code> again.`,
);

function openBot(bot?: string): string {
	return openSteps(bot) + BETA_NOTE;
}

function openSteps(bot?: string): string {
	if (!bot)
		return steps([
			`Tap the bot link you were given, or type the bot's username into Telegram's search (🔍) at the top.`,
			`Tap <b>START</b> at the bottom of the chat and the greeting appears. No button? Send <code>/start</code>.`,
		]);
	return `<p><a class="open" href="https://t.me/${bot}">📲 Open in Telegram</a></p>
${steps([
	`On your phone, tap the button above. The bot's chat opens in the Telegram app. Reading this on a computer? Search for <code>@${bot}</code> in Telegram on your phone.`,
	`Tap <b>START</b> at the bottom of the chat. This sends <code>/start</code> and the greeting appears. No button? Send <code>/start</code> yourself.`,
])}`;
}

export function guide(contact: string, bot?: string): string {
	const { photo, text } = DEFAULT_LIMITS;
	const tip = (body: string) => note("tip", "💡 Good to know", body);
	const warn = (body: string) => note("warn", "⚠️ Please check", body);
	return layout(
		"en",
		"guide",
		`${S} user guide`,
		`<p class="lead">Send a card payment text or a receipt photo in Telegram, confirm it, and it is written into <b>your own Google Sheets budget</b>.
Made for couples to use together.</p>
${tip(`The bot replies in Korean and reads Korean card and bank texts and KRW receipts only. Button names below are shown in Korean, as you will see them, with their meaning in brackets.`)}

<div class="quick">
<div class="card"><span class="num">1</span><h3>Create a budget</h3><p>Send <code>/start</code> to the bot and connect a sheet.</p></div>
<div class="card"><span class="num">2</span><h3>Send a payment</h3><p>Paste a card text or send a receipt photo.</p></div>
<div class="card"><span class="num">3</span><h3>Check and record</h3><p>Look at the card and tap ${btn("✅ 기록", "Record")}.</p></div>
</div>

<ul class="toc">
<li><a href="#ready">Before you start</a></li>
<li><a href="#start">Get started</a></li>
<li><a href="#record">Record</a></li>
<li><a href="#fix">Fix or delete</a></li>
<li><a href="#together">Use together</a></li>
<li><a href="#sheet">Your sheet</a></li>
<li><a href="#weekly">Weekly report</a></li>
<li><a href="#budget">Monthly budget</a></li>
<li><a href="#faq">FAQ</a></li>
<li><a href="#commands">Commands</a></li>
</ul>

<section id="ready">
<h2>Before you start</h2>
<p>You need two things. If you have them, skip to <a href="#start">Get started</a>.</p>
<h3>📱 Install Telegram and sign up</h3>
${steps([
	`On your phone, search for <b>Telegram</b> in the <b>App Store</b> (iPhone) or <b>Play Store</b> (Android) and install it.`,
	`Open Telegram and tap <b>Start Messaging</b>.`,
	`Enter your phone number, then the code you receive.`,
	`Enter your name and you're signed up. This name is recorded as <b>who paid</b> in your budget (change it later with <code>/name</code>).`,
])}
${tip(`To use it on a computer too, get Telegram for desktop at <a href="https://telegram.org/apps">telegram.org</a> and log in with the account you made on your phone.`)}
<h3>📊 A Google account</h3>
<p>Your budget is a <b>Google Sheet</b>, so you need a Google (Gmail) account. If you don't have one, <a href="https://accounts.google.com/signup">create a Google account</a>.
The <b>Google Sheets</b> app makes it easy to check your budget on your phone.</p>
</section>

<section id="start">
<h2>Get started</h2>
<p>You only do this once. It takes about 5 minutes.</p>
<h3>Step 1 · Open the bot</h3>
${openBot(bot)}
${chat(START_EXAMPLE, "en")}
<h3>Step 2 · Connect your budget</h3>
${steps([
	`Under the greeting, tap ${btn("✨ 새로 만들기", "Create new")}.`,
	`Tap ${btn(fmt.COPY_TEMPLATE_LABEL, "Make a copy")}, then <b>Make a copy</b> on the Google page. A budget sheet appears in your Google Drive.`,
	`Back in the bot, tap ${btn(fmt.COPY_EMAIL_LABEL, "Copy email to share")}.`,
	`In the sheet, tap <b>Share</b> (top right), paste the email and add it as an <b>Editor</b>.`,
	`Copy the sheet's address (in the Google Sheets app: <b>Share → Copy link</b>) and send it to the bot. When you see <b>"가계부 준비 완료!"</b> (budget ready), you're done.`,
])}
${tip(`Already have a Google Sheets budget? In step 1 tap ${btn("📄 쓰던 가계부 사용", "Use my budget")} and continue from step 4.`)}
</section>

<section id="record">
<h2>Record a payment</h2>
<div class="quick">
<div class="card"><h3>💳 Card text</h3><p>Long-press the text message, copy it and paste it as is.</p></div>
<div class="card"><h3>🧾 Receipt photo</h3><p>Take a clear photo and send it.</p></div>
<div class="card"><h3>✍️ Type it</h3><p>Send something like "점심 김밥 12000" (lunch, gimbap, 12000).</p></div>
<div class="card"><h3>💰 Income</h3><p>Send a deposit text or "월급 380만원 들어왔어" (salary 3.8M won came in).</p></div>
</div>
${chat(RECORD_EXAMPLE, "en")}
${steps([
	`A <b>confirmation card</b> appears. Check the date, who paid, store, category and amount.`,
	`If it's right, tap ${btn("✅ 기록", "Record")}. It is written to the sheet and you get today's total.`,
	`If something is wrong, tap ${btn("✏️ 수정", "Edit")} and send the fix, e.g. "금액은 12,000원" (amount is 12,000).`,
])}
${tip("If the amount, date or category can't be read, the bot asks first. If the same amount on the same day is already recorded, it asks again so it isn't recorded twice.")}
</section>

<section id="fix">
<h2>Fix or delete a record</h2>
${chat(EDIT_EXAMPLE, "en")}
<table>
<tr><th>If…</th><th>Do this</th></tr>
<tr><td>The record you just made is wrong</td><td>Tap ${btn(fmt.UNDO_LABEL, "Undo last record")} on the reply.</td></tr>
<tr><td>You want to delete an older record</td><td>Send <code>/delete</code> and pick from the latest 10.</td></tr>
<tr><td>You cancelled a card payment</td><td>Send the cancellation text. You can choose to delete the original record.</td></tr>
<tr><td>The bot keeps misreading a text</td><td>Tap ${btn(fmt.WRONG_READ_LABEL, "It misread")} to tell us. Only the format is sent; amount, store and names are masked.</td></tr>
</table>
${tip("You can also edit or delete rows directly in Google Sheets.")}
</section>

<section id="together">
<h2>Use it together</h2>
<div class="quick">
<div class="card"><h3>👨‍👩‍👧 In a group chat</h3><p>Add the bot to your couple's group chat. When your partner first sends a message, the budget's creator gets an ${btn("✅ 멤버로 추가", "Add as member")} button.</p></div>
<div class="card"><h3>🔗 With an invite link</h3><p>The creator sends <code>/invite</code> and forwards the link. Tapping it makes your partner a member.</p></div>
</div>
${tip(`The payer's name is your Telegram name. Change it with <code>/name NewName</code>. An invite link works once, for 7 days.`)}
</section>

<section id="sheet">
<h2>Your budget sheet</h2>
<table>
<tr><th>Tab</th><th>What's in it</th></tr>
<tr><td>Month tab (e.g. 2026-12)</td><td>The month at a glance. Created automatically with the first record of a new month.</td></tr>
<tr><td><code>지출내역</code> (expenses)</td><td>The raw expense records the bot writes.</td></tr>
<tr><td><code>수입내역</code> (income)</td><td>The raw income records. Created with the first income.</td></tr>
<tr><td><code>분류표</code> (categories)</td><td>Category names. You can edit them.</td></tr>
<tr><td><code>출력설정</code> (output settings)</td><td>How records are copied into the month tab.</td></tr>
</table>
${warn(`At first, <b>the creator = husband</b> and <b>the next member = wife</b>. If it's the other way round, swap 남편 (husband) and 아내 (wife) next to <code>{멤버1}</code>·<code>{멤버2}</code> in the <code>출력설정</code> tab and send <code>/sync</code>.`)}
${tip("The bot never touches tabs you made or rows you wrote yourself.")}
</section>

<section id="weekly">
<h2>Weekly report</h2>
<p>Every Sunday around 9 a.m. (Korea time) you get last week's spending summary: total, by category, and compared with the week before.
It goes to your group chat if you have one. Send <code>/weekly</code> to see it any time.</p>
</section>

<section id="budget">
<h2>This month's budget</h2>
<p>In the <code>설정</code> (settings) tab of your sheet, fill in <b>월간 목표 예산</b> (monthly target) next to each <b>지출 카테고리</b> (spending category). Then send <code>/budget</code> to see what you've spent this month and what's left in each category.</p>
<p>Bills you pay once a month, such as housing, phone, education and insurance, are set aside first. The rest is shown as how much you can spend per day. From the 7th you also see an estimate for the end of the month.</p>
<p>When a record takes a category past 80% or 100% of its budget, the bot tells you once in its reply. For once-a-month bills it only tells you when you go over. The weekly report also shows how much of the month's budget is used.</p>
${tip("Only spending recorded with the bot is counted, not rows you typed into a month tab yourself.")}
</section>

<section id="faq">
<h2>FAQ</h2>
${faq('It says "시트를 열 수 없어요" (can\'t open the sheet)', "Check that the bot's email is added as an <b>Editor</b> in the sheet's <b>Share</b> settings, then send the sheet address again.")}
${faq('It says "오늘은 더 처리할 수 없어요" (no more today)', `To control costs, each budget can send up to ${photo} receipt photos and ${text} texts a day. Please try again tomorrow. Texts longer than ${MAX_TEXT.toLocaleString("en-US")} characters are not read.`)}
${faq("What if the AI misreads?", `You can fix it on the confirmation card before tapping ${btn("✅ 기록", "Record")}. After recording, use ${btn(fmt.UNDO_LABEL, "Undo last record")} or <code>/delete</code>.`)}
${faq("How do I switch to another sheet?", "The budget's creator sends <code>/sheet</code> and taps the change button.")}
${faq("Where is my payment information stored?", `Records stay only in your Google Sheet. The original payment text is not stored. See the <a href="/en/privacy">privacy policy</a>.`)}
${faq("How do I stop using it?", `Send <code>/leave</code>. The creator taps ${btn(fmt.LEAVE_OWNER_LABEL, "Delete budget")}, a member taps ${btn(fmt.LEAVE_MEMBER_LABEL, "Leave")}. Your sheet and records stay, so also remove the bot's email from the sheet's Share settings.`)}
${faq("It says only invited people can use it", "During the beta, only invited people can create a new budget. Copy <b>내 ID</b> (your ID) from your 1:1 chat with the bot with " + btn(fmt.COPY_ID_LABEL, "Copy my ID") + " and send it to the person who invited you (the operator). Once you are on the list, start again with /start. To join a budget someone already uses, ask them for an <code>/invite</code> link.")}
${faq("Does it cost anything?", "It's free during the beta.")}
</section>

<section id="commands">
<h2>Commands</h2>
<table>
<tr><th>Command</th><th>What it does</th></tr>
<tr><td><code>/help</code></td><td>How to use</td></tr>
<tr><td><code>/delete</code></td><td>Delete an older record</td></tr>
<tr><td><code>/weekly</code></td><td>Last week's summary</td></tr>
<tr><td><code>/budget</code></td><td>What's left of this month's budget</td></tr>
<tr><td><code>/invite</code></td><td>Invite link for your partner</td></tr>
<tr><td><code>/name NewName</code></td><td>Change your name</td></tr>
<tr><td><code>/sheet</code></td><td>See or change the connected sheet</td></tr>
<tr><td><code>/sync</code></td><td>Rebuild the month tab from the output settings</td></tr>
<tr><td><code>/feedback message</code></td><td>Send feedback to the operator</td></tr>
<tr><td><code>/leave</code></td><td>Stop using it</td></tr>
</table>
<p>Questions: ${contact}</p>
</section>`,
		GUIDE_CSS,
	);
}

/**
 * 빠른 시작 (랜딩형, 영어): 한국어 quickstart()와 같은 구성.
 * Quick start (landing style): only the essentials. Details are in the user guide
 */
export function quickstart(contact: string, bot?: string): string {
	const start = startButton(bot, "📲 Start in Telegram", "👇 See how to start");
	return layout(
		"en",
		"quickstart",
		`${S} quick start`,
		`<div class="hero">
<h1>Paste a text.<br>Budget done.</h1>
<p class="sub">A Telegram budget bot for couples.<br>Start in 5 minutes.</p>
${start}
<p class="need">You need: the Telegram app · a Google account (<a href="/en/guide#ready">how to get ready</a>)<br>
The bot replies in Korean and reads Korean card and bank texts and KRW receipts.</p>
</div>

<div class="quick">
<div class="card"><span class="num">1</span><h3>Create a budget</h3><p>Make a copy of the Google Sheets budget and share it with the bot.</p></div>
<div class="card"><span class="num">2</span><h3>Send a payment</h3><p>Paste a card payment text or send a receipt photo.</p></div>
<div class="card"><span class="num">3</span><h3>Check and record</h3><p>Look at the confirmation card and tap ${btn("✅ 기록", "Record")} once.</p></div>
</div>

${chat(RECORD_EXAMPLE, "en")}

<section id="how">
<h2>How to start</h2>
<h3>Open the bot</h3>
${openBot(bot)}
<h3>Create your budget</h3>
${steps([
	`${btn("✨ 새로 만들기", "Create new")} → ${btn(fmt.COPY_TEMPLATE_LABEL, "Make a copy")} → <b>Make a copy</b> on the Google page.`,
	`Tap ${btn(fmt.COPY_EMAIL_LABEL, "Copy email to share")} in the bot → paste it in the sheet's <b>Share</b> and add as <b>Editor</b>.`,
	`Send the sheet's address to the bot and you'll see <b>"가계부 준비 완료!"</b> (budget ready).`,
])}
</section>

<section id="together">
<h2>Use it together</h2>
<div class="quick">
<div class="card"><h3>👨‍👩‍👧 Group chat</h3><p>Add the bot to your couple's group chat and you can both record.</p></div>
<div class="card"><h3>🔗 Invite link</h3><p>Send your partner the link from <code>/invite</code>.</p></div>
</div>
</section>

<div class="closing">
<h2>Ready?</h2>
${bot ? start : ""}
<p class="need">Learn more: <a href="/en/guide">user guide</a> · <code>/help</code> in the bot<br>Contact: ${contact}</p>
</div>`,
		GUIDE_CSS,
		false,
	);
}
