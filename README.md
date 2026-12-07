# 같이장부

부부가 텔레그램에 카드 결제 문자를 붙여 넣거나 영수증 사진을 보내면, 날짜·금액·분류를 추출해 확인받은 뒤 공동 구글 시트 가계부에 기록하고 오늘 총지출을 알려 주는 에이전트입니다.
Cloudflare Workers(TypeScript)에서 24시간 동작합니다. PC를 켜 둘 필요가 없습니다.

- 기획: [`proposal.md`](proposal.md)
- 요구사항: [`docs/requirements.md`](docs/requirements.md)
- 준비·배포·운영 안내서: [`docs/setup-cloudflare.md`](docs/setup-cloudflare.md)
- 구조 그림: [`docs/architecture.html`](docs/architecture.html)
- 진행 현황: [`docs/progress.md`](docs/progress.md)
- 실사용 검증 체크리스트: [`docs/acceptance.md`](docs/acceptance.md)

## 개발 환경
Node.js 22 이상이 필요합니다. Cloudflare 로그인(`npx cf auth login`)이 되어 있어야 테스트와 개발 서버가 Workers AI에 연결됩니다.

```sh
npm install
cp .dev.vars.example .dev.vars   # 값 채우기 (git 제외)
```

## 자주 쓰는 명령
| 명령 | 하는 일 |
|---|---|
| `npm test` | 자동 테스트 (Workers 런타임, 가짜 LLM·가짜 시트) |
| `npm run typecheck` | 타입 검사 |
| `npm run dev` | PC 개발 서버 (`DEV_ROUTES=on`이면 `/dev/extract`, `/dev/check-sheet`) |
| `node scripts/check-extraction.ts --model <모델>` | 개발 서버로 실제 Workers AI 추출 정확도 비교 |
| `npm run build` | 빌드만 (배포 아님) |
| `npm run deploy` | Cloudflare에 배포 |

텔레그램에서는 `/start`(가계부 연결), `/sheet`(연결된 시트), `/sync`(일일 가계부 다시 반영), `/report`(사용 보고서)를 쓸 수 있습니다.

## 폴더 구조
```
src/
├─ index.ts        Worker 입구: 텔레그램 webhook, 개발 전용 경로
├─ telegram.ts     텔레그램 창구 (텔레그램 ↔ 공통 형식)
├─ chat/           채팅방 Durable Object: 입력 줄 세우기·순서대로 처리
├─ app.ts          설정으로 Agent 조립
└─ core/           창구·플랫폼과 무관한 에이전트 본체
   ├─ agent.ts     대화 흐름
   ├─ extractor.ts 추출(카드 문자 규칙 → LLM), 검증
   ├─ llm/         LLM 교체 구조 (Workers AI 어댑터)
   ├─ sheets.ts    구글 시트 가계부 규칙
   └─ output.ts    출력 가계부(`일일 가계부`) 변환
test/              자동 테스트, 가짜 LLM·가짜 시트
samples/           결제 문자·가상 영수증 샘플, expected/(정답)
scripts/           개발용 도구 (추출 정확도 비교)
docs/              요구사항, 안내서, 진행 현황
```
