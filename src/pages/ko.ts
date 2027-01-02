/**
 * 한국어 공개 페이지: 사용 안내(/guide), 소개(/about), 개인정보 처리방침(/privacy), 이용약관(/terms).
 * 내용을 바꾸면 dates.ts의 시행일도 바꾸고, 영어 페이지(en.ts)도 같이 고칩니다.
 * 사용 안내의 버튼 이름·한도는 봇과 같은 상수를 써서 어긋나지 않게 합니다. 봇 기능이 바뀌면 안내도 함께 고칩니다.
 */
import { MAX_TEXT } from "../core/agent.ts";
import * as fmt from "../core/formatter.ts";
import { DEFAULT_LIMITS } from "../core/quota.ts";
import { chat, EDIT_EXAMPLE, RECORD_EXAMPLE, START_EXAMPLE } from "./chat.ts";
import { PRIVACY_DATE, TERMS_DATE } from "./dates.ts";
import { btn, faq, GUIDE_CSS, layout, note, SERVICE, startButton, steps } from "./layout.ts";

const S = SERVICE.ko;

export function about(contact: string): string {
	return layout(
		"ko",
		"about",
		`${S} 소개`,
		`<p>${S}는 부부·가족이 텔레그램으로 카드 결제 문자나 영수증 사진을 보내면, 내용을 읽어 확인을 받은 뒤
<b>내 구글 시트 가계부</b>에 적어 주는 봇이에요.</p>
<h2>이렇게 써요</h2>
<ol>
<li>텔레그램에서 봇과 대화를 시작하고 <code>/start</code>를 보내요.</li>
<li>안내대로 구글 시트 가계부를 만들거나(사본 만들기) 쓰던 가계부를 연결해요.</li>
<li>결제 문자를 붙여 넣거나 영수증 사진을 보내면 확인 카드가 와요. [✅ 기록]을 누르면 시트에 적혀요.</li>
<li>같이 쓸 사람은 <code>/invite</code>로 초대하거나 봇을 단톡방에 넣어요.</li>
</ol>
<p>자세한 사용법은 <a href="/guide">사용 안내</a>를 봐 주세요.</p>
<h2>알아 두세요</h2>
<ul>
<li>지금은 시험 운영(베타) 중이고 무료예요. 하루에 쓸 수 있는 양에 한도가 있어요.</li>
<li>한국 카드·은행 문자와 한국 영수증만 읽을 수 있어요.</li>
<li>AI가 잘못 읽을 수 있어서, 시트에 적기 전에 꼭 확인 카드를 보고 기록해 주세요.</li>
<li>가계부 기록은 내 구글 시트에만 남아요. 그만 쓰려면 봇에게 <code>/leave</code>를 보내요.</li>
</ul>
<h2>문의</h2>
<p>${contact}</p>`,
	);
}

export function privacy(contact: string): string {
	return layout(
		"ko",
		"privacy",
		"개인정보 처리방침",
		`<p>${S}(이하 "서비스")는 이용자의 개인정보를 아래와 같이 처리합니다.</p>

<h2>1. 처리하는 개인정보와 목적</h2>
<table>
<tr><th>항목</th><th>목적</th><th>보유 기간</th></tr>
<tr><td>텔레그램 사용자 ID, 텔레그램 이름(또는 직접 정한 이름), 채팅방 ID</td><td>가계부 멤버 확인, 결제자 표시, 답장 보내기</td><td>가계부를 지우거나 멤버에서 나갈 때까지</td></tr>
<tr><td>연결한 구글 시트 ID와 탭 이름</td><td>가계부 기록</td><td>가계부를 지울 때까지</td></tr>
<tr><td>확인 대기 중인 결제 내용(날짜·금액·가맹점·분류 등 읽은 결과)</td><td>[✅ 기록]을 누르기 전까지 확인 카드 유지, 방금 기록 취소</td><td>기록·취소하면 바로, 아니면 7일 뒤 삭제</td></tr>
<tr><td>사용 기록(처리 결과·처리 시간, 채팅방 ID). 결제 내용은 없음</td><td>서비스 품질 확인</td><td>가계부를 지우면 채팅방 ID를 지우고 숫자만 남김</td></tr>
<tr><td>이용 단계 날짜(처음 시작·시트 연결·첫 기록 날짜). 무작위 번호로만 남기고 사용자·채팅방 ID는 없음</td><td>서비스 개선(얼마나 쓰는지)</td><td>누구인지 알 수 없는 숫자로 계속 보관</td></tr>
<tr><td>하루 사용량 숫자</td><td>하루 한도(비용 보호)</td><td>8일 뒤 삭제</td></tr>
<tr><td>운영자에게 보낸 의견, [잘못 읽었어요]로 보낸 문자 형식(금액·가맹점·이름·카드번호를 가린 것)</td><td>오류 고치기, 서비스 개선</td><td>처리가 끝날 때까지 (삭제를 요청하면 바로)</td></tr>
</table>
<p>결제 문자 원문은 저장하지 않습니다. 영수증 사진은 텔레그램에서 받아 읽는 동안에만 메모리에 두고 저장하지 않습니다.
시트에 기록된 내용은 이용자의 구글 시트에 있고, 이용자가 직접 관리합니다(시트의 <code>원문</code> 칸에는 근거 문구만 적습니다).</p>

<h2>2. 처리를 맡기는 곳과 국외 이전</h2>
<p>서비스를 제공하는 데 꼭 필요해서 아래 회사에 처리를 맡기며, 정보가 해외 서버로 전송·저장됩니다.
이용할 때마다 네트워크로 전송됩니다.</p>
<table>
<tr><th>받는 회사 (국가)</th><th>맡기는 일</th><th>항목</th><th>보유 기간</th></tr>
<tr><td>Cloudflare, Inc. (미국 등 Cloudflare 데이터센터)</td><td>서비스 실행·저장, AI로 문자·사진 읽기(Workers AI)</td><td>1번의 모든 항목, 읽을 문자·사진</td><td>1번과 같음. AI 처리는 저장하지 않음</td></tr>
<tr><td>Google LLC (미국)</td><td>구글 시트 읽기·쓰기</td><td>시트 ID, 기록할 가계부 내용</td><td>이용자의 시트에 이용자가 지울 때까지</td></tr>
<tr><td>Telegram (아랍에미리트 등)</td><td>메시지 주고받기</td><td>대화 내용, 사용자·채팅방 ID</td><td>텔레그램 정책에 따름</td></tr>
</table>
<p class="small">각 회사의 개인정보 처리방침:
<a href="https://www.cloudflare.com/privacypolicy/">Cloudflare</a>,
<a href="https://policies.google.com/privacy">Google</a>,
<a href="https://telegram.org/privacy">Telegram</a>.
국외 이전을 원하지 않으면 서비스를 이용하지 않으면 되고, 이 경우 서비스를 쓸 수 없습니다.</p>

<h2>3. 이용자의 권리와 삭제 방법</h2>
<ul>
<li>봇에게 <code>/leave</code>: 가계부를 만든 분은 서비스에 저장된 가계부 정보(연결·멤버·초대·확인 대기 카드)를 지우고, 멤버는 가계부에서 나갑니다. 사용 기록은 채팅방을 알 수 없게 바꿉니다.</li>
<li>구글 시트와 그 안의 기록은 이용자의 것이라 서비스가 지우지 않습니다. 시트의 [공유]에서 서비스 계정을 지우면 서비스가 더 이상 시트를 열 수 없습니다.</li>
<li>텔레그램 대화는 텔레그램에서 직접 지울 수 있습니다.</li>
<li>그 밖의 열람·정정·삭제·처리 정지 요청은 아래 문의처로 보내 주세요.</li>
</ul>

<h2>4. 안전하게 지키는 방법</h2>
<ul>
<li>비밀 열쇠(봇 토큰·서비스 계정 키)는 코드와 기록에 넣지 않고 암호화된 설정에만 둡니다.</li>
<li>오류 기록에는 결제 원문·금액·카드번호를 남기지 않습니다.</li>
<li>가계부 멤버가 아닌 사람의 메시지는 처리하지 않습니다.</li>
</ul>

<h2>5. 만 14세 미만</h2>
<p>만 14세 미만은 서비스를 이용할 수 없습니다.</p>

<h2>6. 문의처 (개인정보 보호 책임)</h2>
<p>${contact}</p>

<p class="small">시행일: ${PRIVACY_DATE.ko}</p>`,
	);
}

export function terms(contact: string): string {
	return layout(
		"ko",
		"terms",
		"이용약관",
		`<h2>1. 서비스</h2>
<p>${S}는 텔레그램으로 받은 결제 문자·영수증을 읽어, 이용자가 확인한 내용을 이용자의 구글 시트에 기록하는 서비스입니다.
지금은 시험 운영(베타) 중이며 무료입니다.</p>

<h2>2. 이용</h2>
<ul>
<li>한국 카드·은행 문자와 한국 영수증을 기준으로 만들었습니다.</li>
<li>시험 운영 중에는 초대받은 분만 새 가계부를 만들 수 있습니다.</li>
<li>비용을 지키기 위해 하루 사용량에 한도가 있고, 필요하면 AI 읽기를 잠시 멈출 수 있습니다.</li>
<li>서비스는 예고 없이 바뀌거나 멈출 수 있습니다. 중요한 변경은 봇으로 미리 알립니다.</li>
</ul>

<h2>3. 이용자의 책임</h2>
<ul>
<li>AI가 잘못 읽을 수 있습니다. 확인 카드를 보고 [✅ 기록]을 누른 내용은 이용자가 확인한 것으로 봅니다.</li>
<li>구글 시트와 그 안의 기록, 시트 공유 설정은 이용자가 관리합니다.</li>
<li>다른 사람의 결제 정보를 동의 없이 보내거나, 서비스를 방해하는 용도로 쓰면 안 됩니다.</li>
</ul>

<h2>4. 책임의 한계</h2>
<p>서비스는 있는 그대로 무료로 제공되며, 잘못 읽거나 기록되지 않은 내용, 서비스 중단으로 생긴 손해에 대해
법이 허용하는 범위에서 책임지지 않습니다. 중요한 기록은 시트에서 직접 확인해 주세요.</p>

<h2>5. 그만 쓰기</h2>
<p>언제든 봇에게 <code>/leave</code>를 보내 그만 쓸 수 있습니다. 약관을 어기면 이용을 멈출 수 있습니다.</p>

<h2>6. 개인정보</h2>
<p><a href="/privacy">개인정보 처리방침</a>을 따릅니다.</p>

<h2>7. 문의</h2>
<p>${contact}</p>

<p class="small">시행일: ${TERMS_DATE.ko}. 이 약관은 대한민국 법을 따릅니다.</p>`,
	);
}

/** 봇 열기 단계. bot(봇 아이디)을 알면 t.me 링크 버튼, 모르면 검색 안내 */
/** 베타 기간 안내 (G7): 명단 밖이면 봇이 내 ID를 보여 주고, 그걸 초대한 분께 보냄 */
const BETA_NOTE = note(
	"tip",
	"🧪 베타 기간에는 이렇게 해요",
	`START를 눌렀는데 <b>"초대받은 분만 쓸 수 있어요"</b>가 오면, 그 아래 <b>내 ID</b>를 ${btn(fmt.COPY_ID_LABEL)} 버튼으로 복사해 초대해 준 분께 보내 주세요. ID를 따로 찾을 필요는 없어요. 명단에 넣었다는 답을 받으면 <code>/start</code>를 다시 보내면 돼요.`,
);

function openBot(bot?: string): string {
	return openSteps(bot) + BETA_NOTE;
}

function openSteps(bot?: string): string {
	if (!bot)
		return steps([
			`운영자에게 받은 봇 링크를 누르거나, 텔레그램 위쪽 검색(🔍)에 봇 아이디를 넣어 ${S} 봇을 찾아요.`,
			`봇 대화창 아래의 <b>START</b>를 누르면 첫 인사가 와요. 버튼이 안 보이면 <code>/start</code>를 보내요.`,
		]);
	return `<p><a class="open" href="https://t.me/${bot}">📲 텔레그램에서 ${S} 열기</a></p>
${steps([
	`휴대폰에서 위 버튼을 누르면 텔레그램 앱에 ${S} 대화창이 열려요. PC로 이 페이지를 보고 있다면, 휴대폰 텔레그램 위쪽 검색(🔍)에 <code>@${bot}</code>을 넣어 찾아요.`,
	`대화창 아래의 <b>START</b>를 눌러요. 봇에게 <code>/start</code>가 보내지고 첫 인사가 와요. 버튼이 안 보이면 <code>/start</code>를 직접 보내요.`,
])}`;
}

export function guide(contact: string, bot?: string): string {
	const { photo, text } = DEFAULT_LIMITS;
	const tip = (body: string) => note("tip", "💡 알아 두면 좋아요", body);
	const warn = (body: string) => note("warn", "⚠️ 꼭 확인하세요", body);
	return layout(
		"ko",
		"guide",
		`${S} 사용 안내`,
		`<p class="lead">결제 문자나 영수증 사진을 텔레그램으로 보내면, 확인을 받아 <b>내 구글 시트 가계부</b>에 적어 드려요.
부부가 함께 쓰도록 만들었어요.</p>

<div class="quick">
<div class="card"><span class="num">1</span><h3>가계부 만들기</h3><p>봇에게 <code>/start</code>를 보내고 안내대로 시트를 연결해요.</p></div>
<div class="card"><span class="num">2</span><h3>결제 보내기</h3><p>카드 문자를 붙여 넣거나 영수증 사진을 보내요.</p></div>
<div class="card"><span class="num">3</span><h3>확인하고 기록</h3><p>확인 카드를 보고 ${btn("✅ 기록")}을 누르면 끝이에요.</p></div>
</div>

<ul class="toc">
<li><a href="#ready">준비하기</a></li>
<li><a href="#start">시작하기</a></li>
<li><a href="#record">기록하기</a></li>
<li><a href="#fix">고치기·지우기</a></li>
<li><a href="#together">함께 쓰기</a></li>
<li><a href="#sheet">시트 보기</a></li>
<li><a href="#weekly">주간 보고서</a></li>
<li><a href="#budget">이번 달 예산</a></li>
<li><a href="#faq">자주 묻는 질문</a></li>
<li><a href="#commands">명령 모음</a></li>
</ul>

<section id="ready">
<h2>준비하기</h2>
<p>시작하기 전에 두 가지가 있어야 해요. 이미 있으면 <a href="#start">시작하기</a>로 넘어가요.</p>
<h3>📱 텔레그램 설치하고 가입하기</h3>
${steps([
	`휴대폰의 앱 스토어(아이폰은 <b>App Store</b>, 안드로이드는 <b>Play 스토어</b>)에서 <b>Telegram</b>을 검색해 설치해요.`,
	`텔레그램을 열고 <b>Start Messaging</b>을 눌러요. 텔레그램 화면은 영어로 나와요.`,
	`휴대폰 번호를 넣고, 문자 등으로 온 인증 번호를 넣어요.`,
	`이름을 적으면 가입이 끝나요. 이 이름이 가계부에 <b>결제한 사람</b>으로 적혀요(나중에 <code>/name</code>으로 바꿀 수 있어요).`,
])}
${tip(`PC에서도 쓰고 싶으면 <a href="https://telegram.org/apps">telegram.org</a>에서 PC용 텔레그램을 받아, 휴대폰으로 가입한 계정으로 로그인해요.`)}
<h3>📊 구글 계정</h3>
<p>가계부가 <b>구글 시트</b>라서 구글 계정(Gmail)이 있어야 해요. 없으면 <a href="https://accounts.google.com/signup">구글 계정 만들기</a>에서 만들어요.
휴대폰에서 가계부를 자주 볼 거라면 <b>Google Sheets</b>(구글 시트) 앱을 깔아 두면 편해요.</p>
</section>

<section id="start">
<h2>시작하기</h2>
<p>처음 한 번만 하면 돼요. 5분쯤 걸려요.</p>
<h3>1단계 · ${S} 봇 열기</h3>
${openBot(bot)}
${chat(START_EXAMPLE, "ko")}
<h3>2단계 · 가계부 연결하기</h3>
${steps([
	`첫 인사 아래의 ${btn("✨ 새로 만들기")}를 눌러요.`,
	`${btn(fmt.COPY_TEMPLATE_LABEL)}를 누르고, 구글 화면에서 <b>사본 만들기</b>를 눌러요. 내 구글 드라이브에 가계부가 생겨요.`,
	`봇으로 돌아와 ${btn(fmt.COPY_EMAIL_LABEL)}를 눌러요.`,
	`가계부 시트 오른쪽 위 <b>공유</b>를 누르고, 복사한 이메일을 붙여 넣어 <b>편집자</b>로 추가해요.`,
	`시트 주소를 복사해 봇에게 보내요(구글 시트 앱이면 <b>공유 → 링크 복사</b>). <b>"가계부 준비 완료!"</b>가 오면 끝이에요.`,
])}
${tip(`이미 쓰는 구글 시트 가계부가 있으면 1번에서 ${btn("📄 쓰던 가계부 사용")}을 누르고, 4번부터 하면 돼요.`)}
</section>

<section id="record">
<h2>결제 기록하기</h2>
<div class="quick">
<div class="card"><h3>💳 카드 문자</h3><p>문자를 길게 눌러 복사한 뒤 그대로 붙여 넣어요.</p></div>
<div class="card"><h3>🧾 영수증 사진</h3><p>글씨가 잘 보이게 찍어서 보내요.</p></div>
<div class="card"><h3>✍️ 직접 쓰기</h3><p>"점심 김밥 12000"처럼 보내요.</p></div>
<div class="card"><h3>💰 수입</h3><p>입금 문자나 "월급 380만원 들어왔어"를 보내요.</p></div>
</div>
${chat(RECORD_EXAMPLE, "ko")}
${steps([
	`보내면 <b>확인 카드</b>가 와요. 날짜·결제한 사람·가게·분류·금액을 봐 주세요.`,
	`맞으면 ${btn("✅ 기록")}을 눌러요. 시트에 적히고 오늘 쓴 돈 합계를 알려 줘요.`,
	`틀린 곳이 있으면 ${btn("✏️ 수정")}을 누르고 "금액은 12,000원", "분류는 육아야"처럼 보내요.`,
])}
${tip("금액·날짜·분류를 읽지 못하면 봇이 먼저 물어봐요. 같은 날 같은 금액이 이미 있으면 두 번 적지 않도록 한 번 더 물어봐요.")}
</section>

<section id="fix">
<h2>기록 고치기·지우기</h2>
${chat(EDIT_EXAMPLE, "ko")}
<table>
<tr><th>이럴 때</th><th>이렇게 해요</th></tr>
<tr><td>방금 기록한 게 틀렸어요</td><td>기록 답장의 ${btn(fmt.UNDO_LABEL)}를 눌러요.</td></tr>
<tr><td>며칠 전 기록을 지우고 싶어요</td><td><code>/delete</code>를 보내고, 최근 10건 중에서 골라요.</td></tr>
<tr><td>카드 결제를 취소했어요</td><td>승인취소 문자를 보내요. 원래 기록을 지울지 고를 수 있어요.</td></tr>
<tr><td>봇이 문자를 잘못 읽어요</td><td>${btn(fmt.WRONG_READ_LABEL)}를 눌러 알려 주세요. 금액·가게·이름은 가리고 형식만 보내요.</td></tr>
</table>
${tip("구글 시트에서 직접 고치거나 지워도 괜찮아요.")}
</section>

<section id="together">
<h2>부부가 함께 쓰기</h2>
<div class="quick">
<div class="card"><h3>👨‍👩‍👧 단톡방에서</h3><p>부부 단톡방에 봇을 초대해요. 배우자가 처음 메시지를 보내면, 가계부를 만든 분에게 ${btn("✅ 멤버로 추가")} 버튼이 가요.</p></div>
<div class="card"><h3>🔗 초대 링크로</h3><p>가계부를 만든 분이 <code>/invite</code>를 보내고, 받은 링크를 배우자에게 전해요. 누르면 바로 멤버가 돼요.</p></div>
</div>
${tip(`결제한 사람 이름은 텔레그램 이름으로 적어요. 바꾸려면 <code>/name 새이름</code>을 보내요. 초대 링크는 한 번만, 7일 동안 쓸 수 있어요.`)}
</section>

<section id="sheet">
<h2>가계부 시트 살펴보기</h2>
<table>
<tr><th>탭</th><th>들어 있는 것</th></tr>
<tr><td>달 탭 (예: 2026-12)</td><td>그달 가계부를 한눈에 보는 곳이에요. 새 달 첫 기록 때 저절로 생겨요.</td></tr>
<tr><td><code>지출내역</code></td><td>봇이 적는 지출 원본이에요.</td></tr>
<tr><td><code>수입내역</code></td><td>수입 원본이에요. 첫 수입 때 생겨요.</td></tr>
<tr><td><code>분류표</code></td><td>분류 이름을 정하는 곳이에요. 고쳐도 돼요.</td></tr>
<tr><td><code>출력설정</code></td><td>달 탭에 어떻게 옮길지 정하는 곳이에요.</td></tr>
</table>
${warn(`처음에는 <b>가계부를 만든 분 = 남편</b>, <b>다음에 들어온 분 = 아내</b>로 적어요. 반대라면 <code>출력설정</code> 탭에서 <code>{멤버1}</code>·<code>{멤버2}</code> 옆의 남편·아내를 바꾸고 <code>/sync</code>를 보내 주세요.`)}
${tip("직접 만드신 다른 탭과 직접 적은 줄은 건드리지 않아요.")}
</section>

<section id="weekly">
<h2>주간 보고서</h2>
<p>매주 일요일 아침 9시쯤 지난주 지출 요약(합계, 분류별, 지난주와 비교)이 와요. 단톡방이 있으면 단톡방으로 가요.
언제든 <code>/weekly</code>를 보내 바로 볼 수도 있어요.</p>
</section>

<section id="budget">
<h2>이번 달 예산</h2>
<p>시트의 <code>설정</code> 탭에서 <b>지출 카테고리</b> 옆 <b>월간 목표 예산</b>에 금액을 적어 두고 <code>/budget</code>을 보내면, 이번 달에 쓴 돈과 분류별 남은 예산을 알려 줘요.</p>
<p>주거·통신·교육·보험처럼 한 번에 내는 돈은 따로 빼 두고, 나머지 생활비를 하루에 얼마씩 쓸 수 있는지 계산해요. 7일부터는 월말 예상 금액도 보여 줘요.</p>
<p>지출을 기록하다가 어떤 분류가 예산의 80%나 100%를 넘으면 기록 답장에서 한 번 알려 줘요. 한 번에 내는 돈은 예산을 넘을 때만 알려요. 주간 보고서에도 그달 예산을 얼마나 썼는지 나와요.</p>
${tip("봇으로 기록한 지출만 세요. 달 탭에 직접 적은 줄은 들어가지 않아요.")}
</section>

<section id="faq">
<h2>자주 묻는 질문</h2>
${faq('"시트를 열 수 없어요"라고 해요', "시트 <b>공유</b>에 봇 이메일이 <b>편집자</b>로 들어 있는지 확인하고, 시트 주소를 다시 보내 주세요.")}
${faq('"오늘은 더 처리할 수 없어요"라고 해요', `비용을 지키려고 하루에 가계부마다 영수증 사진 ${photo}장, 글 ${text}건까지 읽어요. 내일 다시 보내 주세요. ${MAX_TEXT.toLocaleString("ko-KR")}자가 넘는 긴 글은 읽지 않아요.`)}
${faq("AI가 잘못 읽으면 어떡하나요?", `확인 카드를 보고 ${btn("✅ 기록")}을 누르기 전에 고칠 수 있어요. 기록한 뒤에도 ${btn(fmt.UNDO_LABEL)}나 <code>/delete</code>로 지울 수 있어요.`)}
${faq("다른 시트로 바꾸고 싶어요", "가계부를 만든 분이 <code>/sheet</code>를 보내고 바꾸기 버튼을 눌러요.")}
${faq("내 결제 정보는 어디에 저장되나요?", `기록은 내 구글 시트에만 남아요. 결제 문자 원문은 저장하지 않아요. 자세한 내용은 <a href="/privacy">개인정보 처리방침</a>을 봐 주세요.`)}
${faq("그만 쓰고 싶어요", `<code>/leave</code>를 보내요. 가계부를 만든 분은 ${btn(fmt.LEAVE_OWNER_LABEL)}, 멤버는 ${btn(fmt.LEAVE_MEMBER_LABEL)}를 눌러요. 구글 시트와 기록은 그대로 남으니, 시트 공유에서 봇 이메일도 지워 주세요.`)}
${faq('"초대받은 분만 쓸 수 있어요"라고 나와요', "지금은 시험 운영(베타) 중이라 초대받은 분만 새 가계부를 만들 수 있어요. 봇과의 1:1 대화에 나온 <b>내 ID</b>를 " + btn(fmt.COPY_ID_LABEL) + " 버튼으로 복사해 초대해 준 분(운영자)께 보내 주세요. 명단에 넣으면 /start부터 다시 하면 돼요. 이미 가계부를 쓰는 분과 함께 쓰려면 그분께 <code>/invite</code> 링크를 받으면 돼요.")}
${faq("요금이 있나요?", "지금은 시험 운영(베타) 중이라 무료예요. 한국 카드사·은행 문자와 원화 영수증만 읽어요.")}
</section>

<section id="commands">
<h2>명령 모음</h2>
<table>
<tr><th>명령</th><th>하는 일</th></tr>
<tr><td><code>/help</code></td><td>쓰는 법 보기</td></tr>
<tr><td><code>/delete</code></td><td>지난 기록 지우기</td></tr>
<tr><td><code>/weekly</code></td><td>지난주 요약 보기</td></tr>
<tr><td><code>/budget</code></td><td>이번 달 남은 예산 보기</td></tr>
<tr><td><code>/invite</code></td><td>함께 쓸 사람 초대 링크</td></tr>
<tr><td><code>/name 새이름</code></td><td>내 이름 바꾸기</td></tr>
<tr><td><code>/sheet</code></td><td>연결된 시트 보기·바꾸기</td></tr>
<tr><td><code>/sync</code></td><td>출력설정대로 달 탭 다시 정리</td></tr>
<tr><td><code>/feedback 내용</code></td><td>운영자에게 의견 보내기</td></tr>
<tr><td><code>/leave</code></td><td>그만 쓰기</td></tr>
</table>
<p>더 궁금한 점: ${contact}</p>
</section>`,
		GUIDE_CSS,
	);
}

/**
 * 빠른 시작 (랜딩형): 맨 위 큰 제목·시작 버튼 → 3단계 카드 → 대화 예시 → 시작 방법 → 함께 쓰기 → 마무리 버튼.
 * 처음 온 분(지인 초대)이 보는 첫 페이지라 꼭 필요한 것만. 자세한 내용은 사용 안내(/guide)
 */
export function quickstart(contact: string, bot?: string): string {
	const start = startButton(bot, "📲 텔레그램에서 시작하기", "👇 시작하는 방법 보기");
	return layout(
		"ko",
		"quickstart",
		`${S} 빠른 시작`,
		`<div class="hero">
<h1>문자 붙여 넣으면<br>가계부 끝.</h1>
<p class="sub">부부가 함께 쓰는 텔레그램 가계부 봇.<br>5분이면 시작해요.</p>
${start}
<p class="need">필요한 것: 텔레그램 앱 · 구글 계정 (<a href="/guide#ready">준비 방법</a>)</p>
</div>

<div class="quick">
<div class="card"><span class="num">1</span><h3>가계부 만들기</h3><p>구글 시트 가계부 사본을 만들고 봇과 공유해요.</p></div>
<div class="card"><span class="num">2</span><h3>결제 보내기</h3><p>카드 결제 문자를 붙여 넣거나 영수증 사진을 보내요.</p></div>
<div class="card"><span class="num">3</span><h3>확인하고 기록</h3><p>확인 카드를 보고 ${btn("✅ 기록")} 한 번이면 시트에 적혀요.</p></div>
</div>

${chat(RECORD_EXAMPLE, "ko")}

<section id="how">
<h2>시작하는 방법</h2>
<h3>봇 열기</h3>
${openBot(bot)}
<h3>가계부 만들기</h3>
${steps([
	`${btn("✨ 새로 만들기")} → ${btn(fmt.COPY_TEMPLATE_LABEL)} → 구글 화면에서 <b>사본 만들기</b>.`,
	`봇의 ${btn(fmt.COPY_EMAIL_LABEL)} → 시트의 <b>공유</b>에 붙여 넣고 <b>편집자</b>로 추가.`,
	`시트 주소를 봇에게 보내면 <b>"가계부 준비 완료!"</b>`,
])}
</section>

<section id="together">
<h2>부부가 함께</h2>
<div class="quick">
<div class="card"><h3>👨‍👩‍👧 단톡방</h3><p>부부 단톡방에 봇을 초대하면 둘 다 기록할 수 있어요.</p></div>
<div class="card"><h3>🔗 초대 링크</h3><p><code>/invite</code>로 받은 링크를 배우자에게 보내요.</p></div>
</div>
</section>

<div class="closing">
<h2>준비됐나요?</h2>
${bot ? start : ""}
<p class="need">더 알아보기: <a href="/guide">사용 안내</a> · 봇에서 <code>/help</code><br>문의: ${contact}</p>
</div>`,
		GUIDE_CSS,
		false,
	);
}
