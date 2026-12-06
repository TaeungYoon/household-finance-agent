# Cloudflare 준비·배포·운영 안내서

같이장부는 Cloudflare Workers에서 24시간 동작합니다 (요구사항 v2.0 §9). 무료 플랜으로 운영합니다.
- 배포 주소: https://gachi.ytw0201.workers.dev
- 구성: Worker `gachi` + 채팅방 Durable Object `ChatRoom` + D1 `gachi-usage` + Workers AI(`llama-4-scout`)

> ⚠️ 비밀값(봇 토큰, 구글 서비스 계정 키, webhook 비밀 토큰, 허용 사용자)은 Cloudflare의 **Worker 비밀값(secret)**으로만 올립니다. 코드나 GitHub에는 넣지 않습니다. PC에서 개발할 때는 git에서 제외된 `.dev.vars`에 둡니다.

| # | 할 일 | 언제 |
|---|---|---|
| 1 | Cloudflare 계정 만들기 | 처음 한 번 (완료) |
| 2 | `cf` CLI 로그인 | 처음 한 번 (완료) |
| 3 | PC에서 개발·시험 | 코드를 고칠 때 |
| 4 | 배포 | 코드를 고친 뒤 |
| 5 | 텔레그램 webhook 연결·되돌리기 | 처음 한 번 (완료) / 문제가 생겼을 때 |
| 6 | 사용자 추가 (별이님) | 별이님이 텔레그램에 가입하면 |
| 7 | 실행 기록 보기 | 이상할 때 |

---

## 1. Cloudflare 계정 만들기 (완료)
1. https://dash.cloudflare.com/sign-up 에서 가입하고 이메일 인증을 합니다.
2. 요금제는 **Free**를 고릅니다. 도메인은 필요 없습니다.

## 2. `cf` CLI 로그인 (완료)
프로젝트에 `cf`가 개발용 의존성으로 들어 있어서 `npx cf …`로 씁니다.
```powershell
npm install
npx cf auth login
npx cf auth whoami
```
> PowerShell에서 `cf`가 "스크립트를 실행할 수 없음" 오류를 내면 `npx cf` 또는 `cf.cmd`로 실행합니다.

## 3. PC에서 개발·시험
1. `.dev.vars.example`을 `.dev.vars`로 복사하고 값을 채웁니다 (git 제외).
2. 자동 테스트와 타입 검사:
   ```powershell
   npm test
   npm run typecheck
   ```
3. 개발 서버(개발 전용 경로 `/dev/extract`, `/dev/check-sheet` 사용 가능):
   ```powershell
   npx cf dev --port 8788
   node scripts/check-extraction.ts --model @cf/meta/llama-4-scout-17b-16e-instruct --url http://localhost:8788
   ```
   Workers AI는 PC에서도 실제 Cloudflare에 연결되어 무료 사용량에서 조금 차감됩니다.

## 4. 배포
```powershell
npm run deploy
```
- 이미 배포된 Worker를 다시 올릴 때는 비밀값이 그대로 유지됩니다.
- **처음 배포**(또는 Worker를 새로 만들 때)는 비밀값을 함께 올려야 합니다. 아래 키를 가진 JSON 파일을 만들어 `npx cf deploy --secrets-file <파일>`로 올리고, 파일은 바로 지웁니다.
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`(임의의 긴 문자열), `ALLOWED_USERS`, `GOOGLE_SERVICE_ACCOUNT`(키 JSON 한 줄), `DEV_ROUTES`(배포본은 `off`)
- 배포 후 확인: 주소를 열면 "같이장부가 동작하고 있어요."가 보여야 합니다.

## 5. 텔레그램 webhook (완료)
텔레그램이 메시지를 Cloudflare 주소로 보내도록 등록합니다. 비밀 토큰이 맞는 요청만 처리합니다.
- 등록: `setWebhook`에 `url=https://gachi.ytw0201.workers.dev/telegram/webhook`, `secret_token=<TELEGRAM_WEBHOOK_SECRET>`, `allowed_updates=["message","callback_query"]`
- 확인: `getWebhookInfo`에서 주소와 "최근 오류"를 봅니다.
- **되돌리기**: `deleteWebhook`을 부르면 webhook이 꺼집니다. 그러면 PC 봇(polling) 방식으로 다시 쓸 수 있습니다. 단, C6단계에서 Python 코드를 지운 뒤에는 PC 봇이 없습니다.

이 작업들은 봇 토큰이 필요하므로 저에게 요청하시면 토큰을 화면에 띄우지 않고 진행합니다.

## 6. 사용자 추가 (별이님)
1. 별이님이 텔레그램에 가입하고, 봇(`@household_finance_agent_bot`)에게 아무 메시지나 보냅니다.
2. 봇은 등록되지 않은 사용자에게 답하지 않고, 실행 기록에 `허용되지 않은 사용자의 메시지를 무시함: telegram:숫자`를 남깁니다 (7번 참고). 이 숫자가 별이님 ID입니다.
3. 허용 사용자 비밀값을 고칩니다 (예: `telegram:웅이ID=웅이,telegram:별이ID=별이`).
   ```powershell
   npx cf workers secrets update ALLOWED_USERS --worker gachi --type secret_text --text "telegram:…=웅이,telegram:…=별이"
   ```
   PC의 `.dev.vars`의 `ALLOWED_USERS`도 같은 값으로 맞춰 둡니다.
4. 단톡방에 별이님을 초대합니다. 단톡방은 1:1 대화와 다른 채팅방이라 `/start`로 가계부를 한 번 연결해야 합니다.

## 7. 실행 기록 보기
- Cloudflare 대시보드 → **Workers & Pages** → `gachi` → **Observability(로그)**
- 기록에는 코드가 남기는 메시지만 있습니다. 처리 오류의 종류, 등록되지 않은 사용자 ID가 여기에 해당하고, 결제 내용과 비밀값은 남지 않습니다.
- 사용량·정확도는 텔레그램 **`/report`**로 확인합니다.

## 8. 출력 가계부 (`일일 가계부`) 변환
- `지출내역`은 입력 데이터, `일일 가계부`는 출력입니다. 변환 규칙은 시트의 **`출력설정`** 탭과 **`분류표` B열(가계부 분류)**에 있습니다.
- 출력 형식을 바꾸면(열 이름·위치, 카테고리 이름 등) 코드를 고칠 필요 없이 이 두 곳만 고치고 텔레그램에서 **`/sync`**를 보냅니다.
- `출력설정` 탭 구성
  - `[기본]` 출력 탭, 표시 열·표시 글자(같이장부가 쓴 줄 알아보기), 대응 없는 분류
  - `[열 대응]` 출력 머리글 → 넣을 값 (`{날짜}` `{결제자}` `{결제수단}` `{가맹점/품목}` `{분류}` `{금액}` `{원문}` `{입력시각}` `{입력자}` 또는 고정 글자)
  - `[사용자 대응]` 웅이→남편, 별이→아내
  - `[결제수단 대응]` 위에서부터 처음 맞는 줄 (예: 공동카드 끝 4자리를 맨 위에 `1234 | | 공동카드`)
- 머리글 줄은 자동으로 찾습니다. 표시 글자(`같이장부`)로 시작하는 줄만 같이장부가 다시 쓰고, 직접 쓴 줄(수입 등)은 건드리지 않습니다.
- 텔레그램 명령 메뉴에 `/sync`를 보이게 하려면 BotFather → `/setcommands`에 `sync - 일일 가계부 다시 반영`을 추가합니다.
