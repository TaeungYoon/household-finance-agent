# C0단계: Cloudflare 준비 안내서

같이장부를 PC 대신 Cloudflare에서 24시간 돌리기 위한 준비입니다. 비용은 들지 않습니다(무료 플랜).
웅이님이 직접 하실 일은 **1~2번**이고, 나머지는 개발하면서 제가 진행합니다.

| # | 할 일 | 누가 | 예상 시간 |
|---|---|---|---|
| 1 | Cloudflare 계정 만들기 | 웅이님 | 5분 |
| 2 | `cf` CLI 설치와 로그인 | 웅이님 | 5분 |
| 3 | Workers AI 비전 모델 이용 동의 | 제가 (C2단계) | — |
| 4 | D1 데이터베이스 만들기 | 제가 (C4단계) | — |
| 5 | 비밀값(봇 토큰, 구글 키) 올리기 | 제가 (C5단계, 웅이님 확인 후) | — |
| 6 | PC 봇 끄고 텔레그램 webhook 연결 | 제가 (C5단계) | — |

> ⚠️ 비밀값(봇 토큰, 구글 서비스 계정 키)은 Cloudflare의 **Worker 비밀값(secret)**으로만 올립니다. 코드나 GitHub에는 넣지 않습니다.

---

## 1. Cloudflare 계정 만들기
1. https://dash.cloudflare.com/sign-up 에서 이메일과 비밀번호로 가입합니다.
2. 받은 메일함에서 **이메일 인증**을 합니다.
3. 요금제를 묻는 화면이 나오면 **Free**를 고릅니다. 도메인(웹사이트 주소)은 필요 없으니 건너뛰어도 됩니다.
4. 대시보드 왼쪽 메뉴에서 **Workers & Pages**를 한 번 열어 둡니다. 처음 열면 `<이름>.workers.dev` 형태의 무료 주소(서브도메인)를 정하라고 할 수 있습니다. 원하는 이름을 정하면 됩니다(예: `woong-gachi`).

## 2. `cf` CLI 설치와 로그인
`cf`는 Cloudflare의 공식 명령줄 도구입니다. 이 PC에는 Node.js v24가 이미 설치되어 있어서 바로 설치할 수 있습니다.

PowerShell에서 실행하거나, Claude Code 입력창에 `!`를 붙여 실행하세요(예: `! npm install --global cf`).
```powershell
npm install --global cf
cf --version
cf auth login
```
- `cf auth login`을 실행하면 브라우저가 열립니다. 1번에서 만든 계정으로 로그인하고 **허용**을 누릅니다.
- 끝나면 아래 명령으로 확인합니다. 계정 이메일과 계정 ID가 보이면 성공입니다.
  ```powershell
  cf auth whoami
  ```

> `cf`는 이미 설치되어 있는 `wrangler`의 로그인을 같이 쓰지 않습니다. `cf auth login`을 따로 해야 합니다.

---

## 완료 체크리스트
- [ ] 1 Cloudflare 계정 가입과 이메일 인증
- [ ] 1-4 `workers.dev` 서브도메인 정하기 (화면에 나온 경우)
- [ ] 2 `cf --version`이 나옴
- [ ] 2 `cf auth whoami`에 계정이 보임

끝나면 알려 주세요. 제가 `cf auth whoami`로 로그인을 확인하고 C1단계(TypeScript 뼈대)를 시작하겠습니다.

## 참고: 그동안 PC 봇은?
C5단계에서 Cloudflare 봇으로 바꿀 때까지는 **지금 PC 봇을 그대로 쓰셔도 됩니다.** 텔레그램 봇은 polling(PC)과 webhook(Cloudflare) 중 한 가지 방식으로만 받을 수 있어서, C5단계에서 PC 봇을 끄고 바꿉니다. 그 전까지 쌓인 실사용 기록(`data/usage.jsonl`)은 PC 쪽 보고서로 확인하면 됩니다.
