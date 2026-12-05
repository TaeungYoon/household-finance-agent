import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// 같이장부 Worker 설정 (요구사항 v2.0 §9)
// 단계별로 추가: C4 Durable Object·D1, C5 텔레그램 토큰(secret)
export default defineConfig({
	worker: {
		name: "gachi",
		compatibilityDate: "2026-11-23",
		entrypoint,
		env: {
			TIMEZONE: bindings.text("Asia/Seoul"),
			// Workers AI (C2). 모델은 C2 비교 결과로 정합니다.
			AI: bindings.ai({ dev: { remote: true } }), // PC 개발 중에도 실제 Workers AI 사용
			LLM_PROVIDER: bindings.text("workers-ai"),
			LLM_MODEL: bindings.text("@cf/meta/llama-4-scout-17b-16e-instruct"),
			LLM_TEXT_MODEL: bindings.text(""),
			// 구글 서비스 계정 키(JSON). PC는 .dev.vars, 배포본은 Worker 비밀값으로 넣습니다 (C3)
			GOOGLE_SERVICE_ACCOUNT: bindings.secret(),
			// 개발 전용 경로(/dev/...). 값은 PC의 .dev.vars에만 있고(DEV_ROUTES=on), 배포본에는 넣지 않아 꺼져 있습니다.
			DEV_ROUTES: bindings.secret(),
		},
	},
});
