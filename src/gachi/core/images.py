"""영수증 사진 전처리 (요구사항 FR-08).

- 휴대폰 사진의 회전 정보(EXIF)를 반영해 바로 세웁니다.
- 긴 변을 max_side 이하로 줄여 로컬 모델의 처리 시간을 줄입니다.
- JPEG로 다시 저장해 크기를 줄입니다. 원본은 디스크에 저장하지 않습니다 (§5.5 ⑦).
"""

import io

from PIL import Image, ImageOps, UnidentifiedImageError

DEFAULT_MAX_SIDE = 1000  # 2-1단계: CPU 로컬 모델 속도 때문에 1500 → 1000


class InvalidImage(ValueError):
    """이미지로 읽을 수 없는 파일."""


def prepare_receipt_image(data: bytes, *, max_side: int = DEFAULT_MAX_SIDE) -> bytes:
    try:
        with Image.open(io.BytesIO(data)) as image:
            image = ImageOps.exif_transpose(image)
            image = image.convert("RGB")
            image.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            image.save(out, format="JPEG", quality=85)
            return out.getvalue()
    except (UnidentifiedImageError, OSError) as error:
        raise InvalidImage("이미지를 읽을 수 없어요") from error
