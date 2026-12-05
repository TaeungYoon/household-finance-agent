from test_agent import BYEOL, SHEET_URL, WOONG, Harness, sample

from gachi.channels.cli import CliSession
from gachi.core.llm.factory import SAMPLES_DIR


def test_cli_full_conversation(tmp_path):
    h = Harness(tmp_path)
    out: list[str] = []
    session = CliSession(h.agent, {WOONG: "웅이", BYEOL: "별이"}, write=out.append)
    session.run([
        "/start",
        "2",  # ✨ 없어요, 새로 만들래요
        SHEET_URL,
        sample("card_mcdonalds.txt").replace("\n", "\\n"),
        "1",  # ✅ 기록
        "/as 별이",
        f"/photo {SAMPLES_DIR / 'receipt_happy_mart.png'}",
        "1",
        "/quit",
        "이 줄은 처리되지 않음",
    ])
    text = "\n".join(out)
    assert "[2] ✨ 없어요, 새로 만들래요" in text
    assert "준비 완료" in text
    assert "영수증 읽는 중" in text
    assert "오늘 총지출: 17,800원 (웅이 10,000 / 별이 7,800)" in text
    assert "이 줄은" not in text


def test_cli_rejects_unknown_user_and_bad_choice(tmp_path):
    h = Harness(tmp_path)
    out: list[str] = []
    session = CliSession(h.agent, {WOONG: "웅이"}, write=out.append)
    session.run(["/as 철수", "/start", "9", "/photo C:/없는/파일.jpg"])
    text = "\n".join(out)
    assert "없는 이름" in text
    assert "1~2 중에서" in text
    assert "파일이 없어요" in text
