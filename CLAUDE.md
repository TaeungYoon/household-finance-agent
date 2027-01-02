# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

같이장부(사용자에게 보이는 이름은 **공동가계부**, `fmt.SERVICE_NAME`): 부부가 텔레그램으로 카드 결제 문자·영수증 사진을 보내면 확인 후 구글 시트에 기록하는 봇. Cloudflare Workers(TypeScript)에서 동작합니다. 시트의 표시 글자 `같이장부`와 기존 `같이장부` 탭 이름은 기존 가계부가 쓰므로 바꾸지 않음.

## 작업 방식 (사용자가 정한 규칙)
- 답변·문서·코드 주석은 **한국어**, 쉬운 말로.
- 한 단계씩 진행 → 사용자 리뷰("리뷰완료") 후 커밋 → `main`으로 PR. **머지는 사용자가 함.** 브랜치는 `feature/…`, `fix/…`, `refactor/…`. 단계가 끝나면 진행 현황표를 보여 주고 `docs/progress.md`도 갱신.
- **먼저 확인받을 것**: 배포(`npm run deploy`), Worker 비밀값 변경, 텔레그램 webhook 변경, 운영 구글 시트 수정, 데이터 삭제. 데이터 삭제는 사용자가 직접 하도록 안내.
- 비밀값(봇 토큰, 서비스 계정 키 등)은 화면·로그·커밋에 절대 넣지 않음. `.env`, `.dev.vars`, `secrets/`, `samples/real/`은 커밋 금지. 실제 텔레그램 사용자 ID도 저장소에 넣지 않음.

## 명령
- `npm test` — vitest를 Workers 런타임(@cloudflare/vitest-plugin)에서 실행. 테스트는 `test/`.
  - 파일 하나만: `npx vp test run test/agent.test.ts`, 이름으로 고르기: `-t "테스트 이름"`.
  - 테스트도 `AI` 바인딩(`dev.remote: true`) 때문에 Cloudflare 원격 연결을 엽니다. 로그인(`npx cf auth login`)이나 `CLOUDFLARE_API_TOKEN`이 없으면 "Failed to start the remote proxy session"으로 **모든 테스트가 시작도 못 하고** 실패함(코드 문제 아님).
- `npm run dev` — PC 개발 서버(`.dev.vars` 필요, `.dev.vars.example` 참고). `DEV_ROUTES=on`이면 `/dev/extract`, `/dev/check-sheet` 사용 가능.
- `node scripts/check-extraction.ts --model <모델>` — 개발 서버를 켠 상태에서 실제 Workers AI로 샘플 추출 정확도 비교(무료 사용량 소모).
- `npm run statement [파일 이름 일부]` — `samples/real/`의 카드 명세서(.xlsx, 안 적으면 가장 최근 파일)와 `지출내역` 비교(B1·B3, AI 안 씀). 가계부에 없는 결제를 시트의 임시 탭 `명세서 확인`에 적고, 사용자가 체크하면 `npm run statement:apply`가 그 줄만 `지출내역`에 추가한 뒤 임시 탭을 지움 → 봇 `/sync`로 월별 탭 반영. 터미널에서 `y`로 답할 때만 시트를 바꿈(`--yes`는 묻지 않음, 사용자 확인 없이 쓰지 말 것). 시트 주소는 `.dev.vars`의 `STATEMENT_SHEET`, 형식만 보려면 `npm run statement -- --check`. 명세서는 봇(텔레그램)으로 받지 않기로 함(유출 걱정). 결과에 실제 결제 내용이 나옴. 코드는 `core/statement/`(엑셀 읽기 `xlsx.ts`, 표 읽기 `parse.ts`, 대조 `compare.ts`, 임시 탭 `review.ts`, 분류 추천 `suggest.ts`).
- `npm run typecheck` — `cf workers types` 후 타입 검사.
- `npx vp fmt src test --write` — 포맷(탭 들여쓰기). `npx vp lint src test` — 기존 경고가 있으니 **새 경고만** 확인.
- `npm run build` — PC에서 빌드만(배포 아님). `npm run deploy` — 실제 배포(확인 후). `npm run deploy:staging` — 시험용 Worker `gachi-staging`에 배포(G1, 이것도 확인 후). 공개 서비스 작업은 시험용에서 먼저 확인.
- `cf` CLI는 프로젝트 devDependency(1.0.0-rc.7)를 `npx cf …`로 사용. 전역 `cf`는 옛 버전이고, PowerShell에서는 `cf.cmd`.
- 운영 문서: `docs/setup-cloudflare.md`(배포·webhook·사용자 추가·실행 기록·출력설정·시험용 환경·비용 보호). 데모 영상 대본: `docs/demo-video.md`(+ `docs/demo/subtitles-ko.srt`, 설명용 그림 `docs/demo/screens/`는 `scripts/demo-screens.ts`로 다시 만듦), 봇 화면·버튼 이름을 바꾸면 함께 고침.

## 구조 (메시지 한 건의 흐름)
1. `src/index.ts` — `POST /telegram/webhook`: 비밀 토큰 확인(`telegram.ts`의 `handleWebhook`, 누가 쓸 수 있는지는 core가 정함) 후 채팅방별 Durable Object(`ChatRoom`)의 `receive()`로 넘기고 **바로 200 응답**. 설정 오류도 5xx로 답하지 않음(텔레그램이 계속 재전송하므로).
2. `src/chat/ChatRoom.ts` — 채팅방 하나 = DO 하나. `receive()`는 줄에 넣고 알람만 걸고, 실제 처리는 `alarm()`에서. 로직은 `chat/processor.ts`의 `ChatProcessor`(줄·"읽는 중" 갱신·재시작 시 중복 기록 방지)에 있고, 창구(`Channel`)와 저장소(`KeyValue`)는 인터페이스라 테스트에서 가짜로 바꿔 끼움.
3. `src/app.ts`의 `buildAgent(env)`가 의존성을 조립 → `core/agent.ts`의 `Agent.handle(메시지, ChatData) → Reply[]`. 흐름: 가구·멤버 확인(`core/members.ts`: 단톡방 승인, 초대, 베타 명단) → (시트 미연결이면) 온보딩 → 추출 → 빠진 값 묻기 → 확인 카드 → [기록] → 중복 확인 → 시트 기록 → 오늘 총지출 → 출력 탭 반영(`outputSync.ts`).
- 추출(`core/extractor.ts`): 카드 문자는 먼저 `cardParser.ts`, 은행 입금 문자는 `depositParser.ts`의 정규식으로 읽고 LLM에는 분류만 맡김. 초안의 `kind`가 지출(`expense`)·수입(`income`)을 구분하고, 수입은 `수입내역` 탭·분류표 C열을 씀. 규칙에 안 맞거나 영수증 사진이면 LLM이 전체 추출. LLM 답은 `models.ts`(zod)로 검증하고 틀리면 1회 재시도. 짧은 답(금액·날짜)은 `answers.ts`가 LLM 없이 읽음.
- LLM: `core/llm/base.ts`의 `LLMClient`만 core가 앎. 제공사 코드는 `llm/workersAi.ts`, 선택은 `llm/factory.ts`(`LLM_PROVIDER`). 사진용 모델과 글자용 모델(`LLM_TEXT_MODEL`)을 따로 둘 수 있음.
- 시트: `core/google.ts`(REST·서비스 계정 JWT, `SheetsApi` 인터페이스) 위에 `core/sheets.ts`(`지출내역`·`분류표` 등 가계부 규칙)와 `core/output.ts`(`출력설정` 탭 규칙대로 출력 탭 다시 쓰기). 사용자 문구는 모두 `core/formatter.ts`.
- 버튼: `Reply.choices`(눌리면 `action`으로 돌아옴)와 `Reply.links`(주소 열기 `url`·글자 복사 `copy`, 돌아오지 않음, G4). 온보딩의 템플릿 사본 링크는 비밀값 `TEMPLATE_SHEET_ID`. 출력설정 결제자 칸의 `{멤버1}`·`{멤버2}`는 가구 멤버 순서(만든 사람 먼저, `withMembers`).
- 가구(G2): `core/households.ts`. 시트 하나와 멤버들을 묶고, 채팅방 여러 개가 한 가구에 연결됨. 저장은 D1(`chat/households.ts`, 표 `households`·`household_members`·`household_chats`·`household_invites`), 테스트는 `MemoryHouseholdStore`. 시트 연결의 원본은 가구이고, `ChatData.link`·`payers`는 처리할 때마다 복사해 둔 값. 시트 하나는 한 가구에만 연결됨.
- 비용 보호(G3): `core/quota.ts`. AI를 부르기 전(추출·수정·분류 답) 비상 스위치(`SERVICE_PAUSED`)와 하루 한도(가구별 사진 30·글 100, 전체 `AI_DAILY_LIMIT`)를 확인. 숫자는 D1 `daily_counts`(`chat/quota.ts`).
- 사용 기록: `core/usage.ts` → D1(`USAGE_DB`). 결과·시간만, 결제 내용은 남기지 않음.
- 운영자에게 보내기(G5-1): `core/feedback.ts`의 `Feedback`. [🙋 잘못 읽었어요]는 `maskFormat`으로 가린 형식만(원문은 초안에도 안 남김), `/feedback` 의견, D1 `inbox`(`chat/inbox.ts`) + 운영자 1:1 알림(`notify`), 운영자 `/inbox`.
- 그만 쓰기(G6-1): `/leave` → `Membership.leave()`. 만든 사람은 `deleteHousehold`(채팅방 키 반환) → `usage.forget`(채팅방 ID만 "지움") → `forgetChats`(다른 채팅방 DO `ChatRoom.forget()`). 멤버는 `removeMember`(+1:1이면 `detachChat`). 가구가 지워진 채팅방은 `ChatData.inHousehold`로 남은 `link`에서 가구를 다시 만들지 않음. 공개 페이지 `/quickstart`(빠른 시작)·`/guide`(사용 안내)·`/about`·`/privacy`·`/terms`와 영어판 `/en/…`(봇 열기 링크는 `botUsernameOf`): 주소 나누기는 `src/pages.ts`, 내용은 `src/pages/ko.ts`·`en.ts`, 공통 틀·언어 전환은 `layout.ts`, 대화 예시는 `chat.ts`(실제 봇 문구 함수로 그림)(연락처 비밀값 `OPERATOR_CONTACT`). 봇 기능·문구를 바꾸면 `/guide` 한국어·영어도 고침. `/help`·첫 인사의 [📖 사용 안내] 버튼은 비밀값 `PUBLIC_URL`(Worker 주소)이 있을 때만.
- 운영 도구(G6-2): 오류 알림 `core/alerts.ts`의 `Alerts.raise(종류, 내용)`(같은 종류 1시간에 한 번, D1 `alerts`, 숫자는 0으로) — Agent `alert`, 처리기 옵션 `alert`, `GoogleSheetsApi` 5번째 인자. `/announce`는 `ChatData.outbox`에 넣고 `ChatProcessor.outboxTick()`이 알람마다 20곳씩. 지표는 `core/metrics.ts`의 `FunnelStore`(D1 `funnel`, 무작위 번호·날짜만), `/report` 5번.
- 보안(G6-3): 점검 결과는 `docs/security-review.md`. 운영자는 `ADMIN_USERS`(비밀값)만, 베타 명단과 따로. 1,000자 넘는 글은 AI에 안 보냄(`MAX_TEXT`). 새 버튼 동작을 넣으면 누가 누를 수 있는지 확인(버튼 값은 위조될 수 있다고 봄).
- 주간 보고서(F2, G3-2b): 채팅방 DO 알람 하나를 입력 처리와 같이 씀. `ChatRoom.alarm()` → `drain()` 뒤 `ChatProcessor.weeklyTick()`이 일요일 9:00~9:10(채팅방마다 `nextWeeklyAt`)이면 `Agent.scheduledWeeklyReport()`(가구당 한 곳: `HouseholdStore.reportChat`, 단톡방 먼저) → 다음 주 알람. 입력이 오면 미래 알람을 지금으로 당김. 예약 실행 `scheduled()`(`0 0 * * SUN`)은 하루 한도 기록 정리만.
- 이번 달 예산(B2): `core/budget.ts`의 `budgetCommand()`(`/budget`). 예산의 원본은 시트 `설정` 탭(대시보드와 같은 값), 봇은 읽기만. 고정지출로 보는 분류는 이름으로 정함(`FIXED`). 예산 알림(B4)은 `budgetCrossed()`가 기록 답장에 한 줄(80%·100%를 넘어선 순간만), 값은 `readAfterChange`가 같은 요청으로 읽음. 주간 보고서는 `readBudget()`으로 토요일까지의 진행률 한 줄.
- 기록 삭제(F1): 기록 답장의 [↩️ 방금 기록 취소]와 `/delete`. 버튼 대상은 `ChatData.removals`에 7일 보관, `LedgerSheet.delete()`는 같은 내용의 줄을 다시 찾아 지움.
- 테스트: 대화 흐름은 `test/harness.ts`(가짜 LLM + `fakeSheetsApi.ts` + 고정 시각)로. 가짜 LLM은 `samples/expected/*.json` 정답을 키워드(문자)·SHA-256(사진)으로 찾아 돌려주므로, 샘플을 추가하면 정답 파일도 함께 추가. 새 샘플을 `sample()`이 못 찾으면 변환 캐시 탓이니 `node_modules/.vitest-cache`를 지우고 다시 실행.

## 주의할 점
- 예전 Python 버전은 C6에서 삭제됨(git 기록에만 남음). `docs/requirements.md`·`docs/progress.md`의 Ollama·`.py` 언급은 단계별 기록이라 그대로 둠.
- PC의 `.env`는 webhook 점검용 `TELEGRAM_BOT_TOKEN`만 둠(`/deploy` 스킬이 읽음). 운영 비밀값은 Worker 비밀값, PC 개발용은 `.dev.vars`.
- `src/core/`는 창구(텔레그램)·플랫폼과 무관하게 유지. `console`을 직접 쓰지 말고 주입받은 `log` 사용. 채팅방 상태는 `ChatData`(Durable Object 저장소)에 저장됨.
- 시트 규칙: 부부가 만든 기존 탭은 수정·삭제하지 않음. 예외는 `출력설정` 탭이 지정한 출력 탭의 "같이장부" 표시 줄뿐이고, 월별 탭(`{연}-{월}`)이면 `양식 탭`을 복사해 새 달 탭을 만듦(FR-04, FR-22). 지우는 탭은 명세서 비교가 직접 만든 임시 탭 `명세서 확인`뿐(B3). 사용자 글자는 `safeText`로 수식 실행 방지.
- 시트 오류는 `sheetFailure(error)`로 받아 안내하고, 그 밖의 오류는 다시 던짐.
- 구글 시트 한도: 서비스 계정 하나로 모든 가구 시트를 다루므로 **서비스 전체가 분당 읽기 60·쓰기 60**을 나눠 씀. 여러 탭은 `batchGetValues` 한 번으로 읽고(없는 탭이 끼면 전체 실패하니 `listSheets`로 먼저 확인), 요청 수는 `test/sheetCalls.test.ts`가 고정함. 429는 `GoogleSheetsApi`가 기다렸다가 다시 보냄.
- 가짜 LLM(`test/fakeLlm.ts`)과 샘플은 테스트 전용. `src/`에서 import하면 배포본에 샘플 사진이 들어감.
- `cloudflare.config.ts`의 `compatibilityDate`는 테스트 런타임 최대치(2026-11-23)를 넘기면 안 됨.
- `DEV_ROUTES`는 비밀값(배포본 `off`). 개발 서버에서 Workers AI는 실제 Cloudflare에 연결되어 무료 사용량을 씀.
- Windows PC에서 작업할 때: Bash 도구는 Git Bash. heredoc 안의 Python 스크립트로 이모지가 든 문자열을 바꾸면 일치하지 않을 수 있으니 그런 경우 Edit 도구 사용.
- 요구사항 번호(FR-xx, EX-xx, NFR-xx)는 `docs/requirements.md` 기준. 코드 주석에서 참조함.
