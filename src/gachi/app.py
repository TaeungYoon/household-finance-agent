"""설정으로 Agent를 조립합니다. 모든 창구 어댑터가 같은 방법으로 Agent를 만듭니다."""

from gachi.config import Settings
from gachi.core.agent import Agent
from gachi.core.extractor import Extractor
from gachi.core.llm.factory import create_llms
from gachi.core.sheets import open_spreadsheet, service_account_email
from gachi.core.store import ChatStore
from gachi.core.usage import UsageLog


def build_agent(settings: Settings) -> Agent:
    llm, text_llm = create_llms(settings)
    key_file = settings.google_service_account_file
    return Agent(
        settings=settings,
        extractor=Extractor(llm, text_llm=text_llm),
        store=ChatStore(settings.data_dir / "chats.json"),
        open_sheet=lambda sheet_id: open_spreadsheet(key_file, sheet_id),
        service_email=service_account_email(key_file),
        usage=UsageLog(settings.data_dir / "usage.jsonl"),
    )
