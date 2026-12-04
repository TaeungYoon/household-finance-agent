# 진행 현황

✅ 완료 · 🔄 진행 중 / 리뷰 대기 · ⬜ 대기

| 단계 | 내용 | 상태 | 메모 |
|---|---|---|---|
| R | 요구사항 문서 (`docs/requirements.md`) | ✅ 완료 | v1.0 확정. 결정: Claude API 미사용(가짜 LLM + Ollama), 결제자 웅이·별이, 중복은 사용자에게 질문, 시트 원문은 근거 문구만 |
| 0 | 준비: 텔레그램 봇 토큰, 구글 서비스 계정, Ollama 설치, `.env` | 🔄 사용자 작업 중 | 안내서 `docs/setup.md`, `.env.example`, `.gitignore`(.env·secrets/ 제외) 작성. 체크리스트 완료 후 점검 |
| 1 | 프로젝트 뼈대: requirements, config, models, categories | ⬜ | |
| 2 | 추출기 (`core/extractor.py`) + LLM 구조(`core/llm/`) + 가짜 LLM + 샘플 정답 | ⬜ | 모델 없이 테스트 |
| 2-1 | 로컬 모델: `core/llm/ollama.py` + 후보 모델 2개 비교 → 하나 선택, NFR-01 목표 확정 | ⬜ | 정확도·처리 시간·메모리 측정 |
| 3 | 시트 연동 (`core/sheets.py`) + 템플릿 작성 | ⬜ | |
| 4 | core 대화 흐름 + CLI 어댑터 | ⬜ | 가짜 LLM으로 |
| 5 | 예외 처리 (EX-01~11), 입력 처리 순서(FR-21) | ⬜ | |
| 6 | 텔레그램 어댑터 | ⬜ | 가짜 LLM → 로컬 모델 순서로 확인 |
| 7 | 실사용 검증 (로컬 모델로 10건 중 8건) | ⬜ | 미달 시 §4.2 대안 검토 |
