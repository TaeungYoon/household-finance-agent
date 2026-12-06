# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

같이장부: 부부가 텔레그램으로 카드 결제 문자·영수증 사진을 보내면 확인 후 구글 시트에 기록하는 봇. Cloudflare Workers(TypeScript)에서 동작합니다.

## 작업 방식 (사용자가 정한 규칙)
- 답변·문서·코드 주석은 **한국어**, 쉬운 말로.
- 한 단계씩 진행 → 사용자 리뷰("리뷰완료") 후 커밋 → `main`으로 PR. **머지는 사용자가 함.** 브랜치는 `feature/…`, `fix/…`, `refactor/…`. 단계가 끝나면 진행 현황표를 보여 주고 `docs/progress.md`도 갱신.
- **먼저 확인받을 것**: 배포(`npm run deploy`), Worker 비밀값 변경, 텔레그램 webhook 변경, 운영 구글 시트 수정, 데이터 삭제. 데이터 삭제는 사용자가 직접 하도록 안내.
- 비밀값(봇 토큰, 서비스 계정 키 등)은 화면·로그·커밋에 절대 넣지 않음. `.env`, `.dev.vars`, `secrets/`, `samples/real/`은 커밋 금지. 실제 텔레그램 사용자 ID도 저장소에 넣지 않음.

## 명령
- `npm test` — vitest를 Workers 런타임(@cloudflare/vitest-plugin)에서 실행. 테스트는 `test/`.
- `npm run typecheck` — `cf workers types` 후 타입 검사.
- `npx vp fmt src test --write` — 포맷(탭 들여쓰기). `npx vp lint src test` — 기존 경고가 있으니 **새 경고만** 확인.
- `npm run build` — PC에서 빌드만(배포 아님). `npm run deploy` — 실제 배포(확인 후).
- `cf` CLI는 프로젝트 devDependency(1.0.0-rc.7)를 `npx cf …`로 사용. 전역 `cf`는 옛 버전이고, PowerShell에서는 `cf.cmd`.
- 운영 문서: `docs/setup-cloudflare.md`(배포·webhook·사용자 추가·실행 기록·출력설정).

## 주의할 점
- `src/gachi/`, `tests/`, `pyproject.toml`, `docs/setup.md`, `README.md`는 **예전 Python 버전**(C6 단계에서 삭제 예정). 수정하지 말고 TypeScript(`src/`의 나머지, `test/`)만 다룰 것.
- `src/core/`는 창구(텔레그램)·플랫폼과 무관하게 유지. `console`을 직접 쓰지 말고 주입받은 `log` 사용. 채팅방 상태는 `ChatData`(Durable Object 저장소)에 저장됨.
- 시트 규칙: 부부가 만든 기존 탭은 수정·삭제하지 않음. 예외는 `출력설정` 탭이 지정한 출력 탭의 "같이장부" 표시 줄뿐(FR-04, FR-22). 사용자 글자는 `safeText`로 수식 실행 방지.
- 시트 오류는 `sheetFailure(error)`로 받아 안내하고, 그 밖의 오류는 다시 던짐.
- 가짜 LLM(`test/fakeLlm.ts`)과 샘플은 테스트 전용. `src/`에서 import하면 배포본에 샘플 사진이 들어감.
- `cloudflare.config.ts`의 `compatibilityDate`는 테스트 런타임 최대치(2026-11-23)를 넘기면 안 됨.
- `DEV_ROUTES`는 비밀값(배포본 `off`). 개발 서버에서 Workers AI는 실제 Cloudflare에 연결되어 무료 사용량을 씀.
- Windows 환경: Bash 도구는 Git Bash. heredoc 안의 Python 스크립트로 이모지가 든 문자열을 바꾸면 일치하지 않을 수 있으니 그런 경우 Edit 도구 사용.
- 요구사항 번호(FR-xx, EX-xx, NFR-xx)는 `docs/requirements.md` 기준. 코드 주석에서 참조함.
