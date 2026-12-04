"""구조 규칙 검사: core는 특정 채팅 창구 라이브러리를 모른다 (NFR-03)."""

import ast
from pathlib import Path

CORE_DIR = Path(__file__).resolve().parents[1] / "src" / "gachi" / "core"
FORBIDDEN_PREFIXES = ("telegram", "gachi.channels")


def imported_modules(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module)
    return names


def test_core_does_not_import_channel_libraries():
    violations = [
        f"{path.relative_to(CORE_DIR)} → {module}"
        for path in CORE_DIR.rglob("*.py")
        for module in imported_modules(path)
        if module.startswith(FORBIDDEN_PREFIXES)
    ]
    assert not violations, "core가 창구 라이브러리를 import함: " + ", ".join(violations)
