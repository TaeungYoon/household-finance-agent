/**
 * LLM 공통 형식 (요구사항 §4.1, NFR-10).
 * core는 이 파일의 형식만 사용하고, 제공사별 코드(가짜, Workers AI)는 각 어댑터 파일에만 둡니다.
 */

export interface LLMImage {
	data: Uint8Array;
	mediaType: string; // "image/jpeg" 등
}

export interface LLMRequest {
	system: string;
	userText: string;
	jsonSchema: Record<string, unknown>;
	images?: LLMImage[];
	purpose?: "extract" | "revise" | "categorize" | "weekly_comment";
	/** 모델에는 보내지 않는 참고 정보 (가짜 LLM과 로그에서만 사용) */
	context?: Record<string, unknown>;
}

export interface LLMResult {
	data: unknown;
	model: string;
	elapsedSeconds: number;
	inputTokens?: number;
	outputTokens?: number;
}

export interface LLMClient {
	readonly name: string;
	/** jsonSchema 형식의 JSON 객체를 돌려줍니다. 실패하면 아래 오류 중 하나를 던집니다. */
	generateStructured(request: LLMRequest): Promise<LLMResult>;
}

export class LLMError extends Error {}
/** 서비스 장애, 시간 초과, 사용량 초과 등으로 지금 쓸 수 없음 (EX-08). */
export class LLMUnavailable extends LLMError {}
/** 모델이 요청 처리를 거절함 (EX-08). */
export class LLMRefused extends LLMError {}
/** 정해진 JSON 형식으로 답하지 않음 (재시도 후에도 틀리면 EX-08). */
export class LLMBadOutput extends LLMError {}

export async function sha256Hex(data: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", data);
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function toBase64(data: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < data.length; i += 0x8000) {
		binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}
