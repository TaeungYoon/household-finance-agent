---
name: deploy
description: 같이장부를 Cloudflare에 배포하고 정상 동작(기본 주소, 텔레그램 webhook)을 확인합니다. 사용자가 /deploy로 직접 요청할 때만 실행합니다.
disable-model-invocation: true
---

같이장부 Worker(`gachi`)를 배포합니다. 운영 중인 봇이 바뀌므로 순서를 지키세요. 추가 메모: $ARGUMENTS

1. **상태 확인**
   - `git status --short`와 `git log --oneline -1`로 현재 브랜치와 커밋을 봅니다.
   - `main`이 아니거나 커밋하지 않은 코드 변경(`src/`)이 있으면, 무엇이 배포되는지 사용자에게 알리고 계속할지 묻습니다.
2. **확인**: `npm test`와 `npm run typecheck`가 통과해야 합니다. 실패하면 배포하지 말고 보고합니다.
   - G6-3부터 운영자는 `ADMIN_USERS` 비밀값에 있는 사람만입니다. 이 Worker에 `ADMIN_USERS`를 넣었는지 사용자에게 확인하고, 아직이면 배포 전에 넣도록 안내합니다(`docs/setup-cloudflare.md` 6, 비밀값 변경은 사용자 확인 후).
3. **배포**: `npm run deploy` 출력에서 `Total Upload`, `Current Version ID`, `Deploy complete` 줄만 추립니다. 비밀값은 기존 값이 그대로 유지됩니다(새 비밀값이 필요하면 `docs/setup-cloudflare.md` 4절 참고, 사용자 확인 필수).
4. **점검**
   - 텔레그램 `getWebhookInfo`: 대기 건수와 최근 오류만 출력합니다. 봇 토큰은 `.env`의 `TELEGRAM_BOT_TOKEN`에서 읽되, **토큰과 요청 주소는 절대 출력하지 않습니다.**
   - 기본 주소 응답: `getWebhookInfo`의 `url`에서 `/telegram/webhook`을 뗀 주소(배포 주소는 저장소에 적지 않음)에 `curl -s -m 20 <주소>/` → "같이장부가 동작하고 있어요."
5. **보고**: 한국어 표(배포, 업로드 크기, 기본 주소 응답, webhook 대기·오류)로 결과를 알립니다. 문제가 있으면 `docs/setup-cloudflare.md` 5절(webhook 되돌리기)을 안내합니다.
