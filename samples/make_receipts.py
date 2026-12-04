"""테스트용 가상 영수증 이미지를 만듭니다.

실제 영수증이 아니라 글자만 찍은 가짜 영수증입니다. 실제 사진 샘플은
`samples/real/`(git 제외)에 따로 넣어 2-1단계에서 정확도를 확인합니다.

실행:  python samples/make_receipts.py
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
FONT_PATH = "C:/Windows/Fonts/malgun.ttf"

RECEIPTS: dict[str, list[str]] = {
    "receipt_happy_mart.png": [
        "행복마트",
        "서울시 ○○구 ○○로 12",
        "2025-11-30 17:42",
        "--------------------------",
        "딸기 1팩            5,000",
        "우유 900ml          2,800",
        "--------------------------",
        "합계                7,800",
        "현금                7,800",
        "거스름돈                0",
        "감사합니다",
    ],
    "receipt_simple_store.png": [
        "간 이 영 수 증",
        "",
        "상호: ○○상회",
        "",
        "금액: 15,000원",
        "",
        "위 금액을 영수함",
    ],
    "receipt_pharmacy_yesterday.png": [
        "온누리약국",
        "2025-11-29 20:15",
        "--------------------------",
        "감기약              6,000",
        "밴드                2,500",
        "--------------------------",
        "합계                8,500",
        "카드(현대) 5678     8,500",
    ],
}


def render(lines: list[str], path: Path) -> None:
    font = ImageFont.truetype(FONT_PATH, 28)
    width, line_height, margin = 520, 44, 30
    image = Image.new("RGB", (width, margin * 2 + line_height * len(lines)), "white")
    draw = ImageDraw.Draw(image)
    for i, line in enumerate(lines):
        draw.text((margin, margin + i * line_height), line, fill="black", font=font)
    image.save(path, optimize=True)


if __name__ == "__main__":
    import sys

    sys.stdout.reconfigure(encoding="utf-8")
    for name, lines in RECEIPTS.items():
        render(lines, HERE / name)
        print("만듦:", name)
