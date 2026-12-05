"""같이장부 실행 진입점: .env의 CHANNEL에 맞는 창구로 실행합니다.

    python -m gachi.main
"""

import logging
import sys

from gachi.config import ConfigError, describe, load_settings


def setup_logging() -> None:
    logging.basicConfig(format="%(asctime)s %(levelname)s %(name)s: %(message)s", level=logging.INFO)
    # httpx는 요청 주소를 기록하는데, 텔레그램 주소에는 봇 토큰이 들어 있어 남기지 않습니다 (NFR-04)
    for noisy in ("httpx", "httpcore", "telegram", "apscheduler"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    setup_logging()
    try:
        settings = load_settings()
    except ConfigError as error:
        print(f"❌ {error}")
        raise SystemExit(1)
    print("같이장부를 시작해요\n" + describe(settings) + "\n")

    if settings.channel == "cli":
        from gachi.channels.cli import main as cli_main

        cli_main()
        return

    from gachi.app import build_agent
    from gachi.channels.telegram import run

    run(settings, build_agent(settings))


if __name__ == "__main__":
    main()
