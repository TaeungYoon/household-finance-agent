import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// 같이장부 Worker 설정 (요구사항 v2.0 §9)
// 단계별로 추가: C2 Workers AI, C3 구글 키(secret), C4 Durable Object·D1, C5 텔레그램 토큰(secret)
export default defineConfig({
	worker: {
		name: "gachi",
		compatibilityDate: "2026-11-23",
		entrypoint,
		env: {
			TIMEZONE: bindings.text("Asia/Seoul"),
		},
	},
});
