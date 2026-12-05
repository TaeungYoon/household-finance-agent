# 같이장부

부부가 카드 결제 문자를 붙여 넣거나 영수증 사진을 보내면, 날짜·금액·분류를 추출해 확인받은 뒤 공동 구글 시트 가계부에 기록하고 오늘 총지출을 알려 주는 에이전트입니다.

- 기획: [`proposal.md`](proposal.md)
- 요구사항: [`docs/requirements.md`](docs/requirements.md)
- 준비 안내서(0단계): [`docs/setup.md`](docs/setup.md)
- 진행 현황: [`docs/progress.md`](docs/progress.md)
- 실사용 검증 체크리스트(7단계): [`docs/acceptance.md`](docs/acceptance.md)

## 개발 환경 (Windows, PowerShell)
Python 3.11 이상이 필요합니다.

```powershell
cd C:\Project\AxSchool\challenge\household-finance-agent
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
```

## 자주 쓰는 명령
| 명령 | 하는 일 |
|---|---|
| `python -m gachi.main` | 같이장부 실행 (`.env`의 `CHANNEL`: telegram 또는 cli) |
| `python -m gachi.tools.usage_report` | 실사용 보고서 (그대로 기록한 비율, 처리 시간, 많이 고친 값, 사용한 날) |
| `pytest` | 자동 테스트 실행 |
| `python -m gachi.channels.cli` | 터미널에서 봇과 대화해 보기 (`/as 별이`, `/photo 파일`, 번호로 선택) |
| `python -m gachi.tools.check_sheet <시트 주소>` | 실제 구글 시트 연결 점검 |
| `python -m gachi.config` | `.env` 설정 점검 (비밀 값은 표시하지 않음) |
| `python -m gachi.core.extractor <파일> --today 2025-11-30` | 결제 문자(.txt)·영수증 사진 하나를 추출해 보기 |
| `python -m gachi.tools.check_extraction [--provider ollama --model gemma3:4b]` | 샘플 전체를 정답과 비교 (정확도·처리 시간) |

## 폴더 구조
```
src/gachi/
├─ config.py          .env 설정 읽기·점검
├─ core/              창구(텔레그램 등)와 무관한 에이전트 본체
│  ├─ categories.py   분류표
│  ├─ models.py       추출 결과(ExpenseDraft), 시트 한 줄(LedgerRow)
│  ├─ extractor.py    프롬프트·스키마·검증, extract()/revise()
│  ├─ images.py       영수증 사진 회전·크기 조정
│  └─ llm/            LLM 교체 구조: base(공통 형식), fake(가짜), factory
└─ tools/             개발용 도구 (추출 점검)
samples/              결제 문자·가상 영수증 샘플, expected/(정답)
tests/                자동 테스트
docs/                 요구사항, 준비 안내서, 진행 현황
```
4단계에서 `core/agent.py`(대화 흐름), `core/types.py`(창구 공통 형식), `core/store.py`(채팅방↔시트 연결), `channels/cli.py`(터미널 창구)가 추가되었습니다. 6단계에서 `channels/telegram.py`(텔레그램 창구)와 `main.py`(실행 진입점)가 추가되었습니다.
