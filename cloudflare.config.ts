import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// 같이장부 Worker 설정 (요구사항 v2.0 §9)
// 시험용 환경 (G1): `--mode staging`이면 이름·D1·채팅방 저장소가 모두 따로인 `gachi-staging` Worker.
// 운영(`gachi`)과 비밀값도 따로입니다 (시험용 봇 토큰 등). 배포: `npm run deploy:staging`
export default defineConfig(({ mode }) => {
	const staging = mode === "staging";
	const name = staging ? "gachi-staging" : "gachi";
	return {
		worker: {
			name,
			compatibilityDate: "2026-11-23",
			entrypoint,
			// 실행 기록: 코드가 남기는 메시지(오류 종류, 등록되지 않은 사용자 ID)만 저장.
			// 요청 자체 기록은 끔 (요청 헤더의 webhook 비밀 토큰이 남지 않게, NFR-04)
			observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
			// 채팅방 하나 = Durable Object 하나 (SQLite 저장소). 상태와 입력 줄을 저장 (C4)
			exports: {
				ChatRoom: exports.durableObject({ storage: "sqlite" }),
			},
			// 예약 실행: 일요일 0시 UTC(서울 9시)에 하루 한도 기록 정리 (G3).
			// 주간 보고서는 G3-2b부터 채팅방마다 알람으로 보냄 (ChatRoom.alarm)
			triggers: [triggers.scheduled({ schedule: "0 0 * * SUN" })],
			env: {
				// "staging"이면 시험용 (첫 화면에 표시)
				STAGE: bindings.text(staging ? "staging" : "production"),
				TIMEZONE: bindings.text("Asia/Seoul"),
				// 허용 사용자와 결제자 이름 (예: telegram:111=철수,telegram:222=영희).
				// 개인 식별 정보라 코드에 넣지 않고 비밀값으로: PC는 .dev.vars, 배포본은 C5에서 넣습니다
				// G2-2부터: 새 가계부를 만들 수 있는 사람(베타 명단). 비우면 누구나. 운영자(/report)도 이 명단
				ALLOWED_USERS: bindings.secret(),
				// 운영자(G6-3): /report·/inbox·/announce, 오류 알림 받기. 베타 명단과 따로 (예: telegram:111).
				// 비우면 운영자 없음 (운영자 명령이 막히고 오류 알림이 가지 않음)
				ADMIN_USERS: bindings.secret(),
				// Workers AI (C2): llama-4-scout로 결정
				AI: bindings.ai({ dev: { remote: true } }), // PC 개발 중에도 실제 Workers AI 사용
				LLM_PROVIDER: bindings.text("workers-ai"),
				LLM_MODEL: bindings.text("@cf/meta/llama-4-scout-17b-16e-instruct"),
				LLM_TEXT_MODEL: bindings.text(""),
				// 구글 서비스 계정 키(JSON). PC는 .dev.vars, 배포본은 Worker 비밀값으로 넣습니다 (C3)
				GOOGLE_SERVICE_ACCOUNT: bindings.secret(),
				// 사용 기록 (C4). 결제 내용 없이 결과·시간만
				USAGE_DB: bindings.d1({ name: staging ? "gachi-usage-staging" : "gachi-usage" }),
				CHAT_ROOM: bindings.durableObject({ worker: name, exportName: "ChatRoom" }),
				// 텔레그램 (C5): 봇 토큰, webhook 비밀 토큰. 둘 다 Worker 비밀값으로만 넣습니다
				TELEGRAM_BOT_TOKEN: bindings.secret(),
				TELEGRAM_WEBHOOK_SECRET: bindings.secret(),
				// 개발 전용 경로(/dev/...). 값은 PC의 .dev.vars에만 있고(DEV_ROUTES=on), 배포본에는 넣지 않아 꺼져 있습니다.
				DEV_ROUTES: bindings.secret(),
				// 비용 보호 (G3)
				// 비상 스위치: "on"이면 AI를 부르지 않고 "잠시 쉬어요" 안내만. 비밀값이라 배포 없이 바로 켜고 끔
				SERVICE_PAUSED: bindings.secret(),
				// 모든 가구를 합친 하루 AI 호출 한도 (Workers AI 무료 10,000 neurons/일 ≈ 250~500건). 0이면 없음
				AI_DAILY_LIMIT: bindings.text("300"),
				// 시트 연결 쉽게 (G4): [새로 만들기]에서 사본을 만들 템플릿 시트 ID.
				// 운영자 구글 계정의 시트라 저장소에 넣지 않고 비밀값으로 둠. 비우면 빈 시트 안내
				TEMPLATE_SHEET_ID: bindings.secret(),
				// 공개 준비 (G6-1): 소개·개인정보 처리방침·이용약관 페이지의 운영자 연락처(이메일 등).
				// 개인 정보라 저장소에 넣지 않고 비밀값으로 둠. 비우면 "봇에서 /feedback" 안내
				OPERATOR_CONTACT: bindings.secret(),
				// 사용 안내 (/guide): 이 Worker의 공개 주소(https://…). 봇이 /help·첫 인사에 [📖 사용 안내] 버튼을 붙임.
				// 공개 저장소라 주소를 코드에 넣지 않고 비밀값으로 둠. 비우면(공백 한 칸) 버튼 없음
				PUBLIC_URL: bindings.secret(),
			},
		},
	};
});
