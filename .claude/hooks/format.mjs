// Claude Code 훅: 파일을 쓰거나 고친 뒤 src/·test/의 .ts 파일이면 vp fmt(탭 들여쓰기)로 포맷합니다.
// 입력: 표준 입력으로 받은 훅 JSON (tool_input.file_path). 실패해도 작업을 막지 않습니다.
import { execSync } from "node:child_process";
import { relative } from "node:path";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const file = JSON.parse(raw || "{}").tool_input?.file_path ?? "";
const project = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const rel = relative(project, file).replace(/\\/g, "/");

// 안전한 경로 글자만 허용 (명령 문자열로 넘기므로)
if (/^(src|test)\/[\w./-]+\.ts$/.test(rel)) {
	execSync(`npx vp fmt "${rel}" --write`, { cwd: project, stdio: "ignore" });
}
