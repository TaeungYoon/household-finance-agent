/**
 * 공개 페이지 (G6-1): 소개(/about), 개인정보 처리방침(/privacy), 이용약관(/terms).
 * 운영자 연락처는 비밀값 OPERATOR_CONTACT (저장소에 넣지 않음). 비어 있으면 봇의 /feedback 안내.
 * 내용을 바꾸면 PRIVACY_DATE·TERMS_DATE도 바꾸고, 크게 바뀌면 봇 사용자에게 알림 (G6-2 /announce).
 */

/** 시행일. 공개하는 날에 맞춰 고침 */
export const PRIVACY_DATE = "2026년 12월 12일";
export const TERMS_DATE = "2026년 12월 12일";

const SERVICE = "같이장부";

function escapeHtml(text: string): string {
	return text.replace(
		/[&<>"']/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
	);
}

/** 연락처 한 줄: 이메일이면 메일 링크, 그 밖의 글자는 그대로, 없으면 /feedback 안내 */
export function contactHtml(contact: string | undefined): string {
	const value = contact?.trim();
	if (!value) return "봇에게 <code>/feedback</code> 명령으로 보내 주세요.";
	if (/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(value))
		return `<a href="mailto:${escapeHtml(value)}">${escapeHtml(value)}</a> 또는 봇의 <code>/feedback</code>`;
	return `${escapeHtml(value)} 또는 봇의 <code>/feedback</code>`;
}

function layout(title: string, body: string): string {
	return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · ${SERVICE}</title>
<style>
body { font-family: system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  max-width: 42rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; line-height: 1.7; color: #222; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
table { border-collapse: collapse; width: 100%; font-size: .95rem; }
th, td { border: 1px solid #ccc; padding: .4rem .5rem; text-align: left; vertical-align: top; }
nav a { margin-right: 1rem; } code { background: #f2f2f2; padding: 0 .25rem; border-radius: 3px; }
.small { color: #666; font-size: .9rem; }
</style>
</head>
<body>
<nav><a href="/about">소개</a><a href="/privacy">개인정보 처리방침</a><a href="/terms">이용약관</a></nav>
<h1>${escapeHtml(title)}</h1>
${body}
</body>
</html>`;
}

function about(contact: string): string {
	return layout(
		`${SERVICE} 소개`,
		`<p>${SERVICE}은 부부·가족이 텔레그램으로 카드 결제 문자나 영수증 사진을 보내면, 내용을 읽어 확인을 받은 뒤
<b>내 구글 시트 가계부</b>에 적어 주는 봇이에요.</p>
<h2>이렇게 써요</h2>
<ol>
<li>텔레그램에서 봇과 대화를 시작하고 <code>/start</code>를 보내요.</li>
<li>안내대로 구글 시트 가계부를 만들거나(사본 만들기) 쓰던 가계부를 연결해요.</li>
<li>결제 문자를 붙여 넣거나 영수증 사진을 보내면 확인 카드가 와요. [✅ 기록]을 누르면 시트에 적혀요.</li>
<li>같이 쓸 사람은 <code>/invite</code>로 초대하거나 봇을 단톡방에 넣어요.</li>
</ol>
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

function privacy(contact: string): string {
	return layout(
		"개인정보 처리방침",
		`<p>${SERVICE}(이하 "서비스")는 이용자의 개인정보를 아래와 같이 처리합니다.</p>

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

<p class="small">시행일: ${PRIVACY_DATE}</p>`,
	);
}

function terms(contact: string): string {
	return layout(
		"이용약관",
		`<h2>1. 서비스</h2>
<p>${SERVICE}은 텔레그램으로 받은 결제 문자·영수증을 읽어, 이용자가 확인한 내용을 이용자의 구글 시트에 기록하는 서비스입니다.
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

<p class="small">시행일: ${TERMS_DATE}. 이 약관은 대한민국 법을 따릅니다.</p>`,
	);
}

const PAGES: Record<string, (contact: string) => string> = {
	"/about": about,
	"/privacy": privacy,
	"/terms": terms,
};

/** 공개 페이지 주소면 HTML 응답, 아니면 null */
export function pageResponse(
	pathname: string,
	operatorContact: string | undefined,
): Response | null {
	const page = PAGES[pathname.replace(/\/+$/, "")];
	if (!page) return null;
	return new Response(page(contactHtml(operatorContact)), {
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "public, max-age=300",
			"x-content-type-options": "nosniff",
			"content-security-policy":
				"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
		},
	});
}
