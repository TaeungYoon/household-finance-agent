---
name: verify
description: 같이장부 변경을 리뷰에 올리기 전에 테스트·타입 검사·lint·PC 빌드를 순서대로 돌려 결과를 표로 보고합니다. 코드를 고친 뒤 "확인해줘", 리뷰 요청 전, 커밋 전에 사용합니다.
---

저장소 루트에서 아래를 순서대로 실행하고, 결과를 한국어 표(항목 | 결과 | 메모)로 보고하세요. 실패해도 나머지 단계는 계속 돌리고, 실패 원인을 짧게 적습니다.

1. **테스트**: `npm test` — 마지막의 `Tests  N passed (N)` 줄과 실패(`FAIL`, `×`)만 추립니다. "Vite servers from exiting" 경고는 무시합니다.
2. **타입 검사**: `npm run typecheck` — `pass:` 또는 오류 줄. `tsgolint ... 액세스가 거부되었습니다`가 나오면 한 번 다시 실행합니다(일시적인 파일 잠금).
3. **lint**: `npx vp lint src test` — 기존 경고(`src/core/models.ts`, `src/core/usage.ts`, 일부 테스트의 `no-base-to-string`·`no-misused-spread`)는 빼고 **이번 변경으로 새로 생긴 경고만** 보고합니다. 판단이 어려우면 `git diff --name-only`의 파일에 있는 경고만 봅니다.
4. **PC 빌드**: `npm run build` — 번들 크기(gzip) 줄. 배포가 아닙니다.
5. **비밀값 점검**: `git status --short`와 `git diff --cached --name-only`에 `.env`, `.dev.vars`, `secrets/`, `samples/real/`, `.cloudflare/`가 없는지 확인합니다.

추가 규칙:
- 줄바꿈(LF/CRLF) 경고나 내용 변화 없이 `M`으로 보이는 파일은 무시해도 됩니다(`git diff --stat`으로 확인).
- 배포(`npm run deploy`)는 하지 않습니다. 배포는 사용자가 `/deploy`로 요청합니다.
