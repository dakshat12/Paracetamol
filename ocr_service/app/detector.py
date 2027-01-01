from __future__ import annotations

import os
from typing import Any

from app.reading_order import DetectedBox

try:
    import cv2  # type: ignore[import-untyped]
    import numpy as np  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover
    cv2 = None
    np = None

MAX_CROPS_PER_PAGE = int(os.environ.get("OCR_MAX_CROPS", "64"))
MIN_BOX_WIDTH = 12
MIN_BOX_HEIGHT = 8


def _box_iou(a: list[float], b: list[float]) -> float:
    x1 = max(a[0], b[0])
    y1 = max(a[1], b[1])
    x2 = min(a[2], b[2])
    y2 = min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    if inter <= 0.0:
        return 0.0
    area_a = max(1.0, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1.0, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / (area_a + area_b - inter)


def filter_and_merge_boxes(
    boxes: list[DetectedBox],
    max_crops: int = MAX_CROPS_PER_PAGE,
) -> list[DetectedBox]:
    """Filter noise boxes, merge overlapping boxes, and group nearby word boxes into line crops."""
    valid = [
        b
        for b in boxes
        if b.width >= MIN_BOX_WIDTH and b.height >= MIN_BOX_HEIGHT and (b.width * b.height) >= 120
    ]
    if not valid:
        return []

    # Sort top-to-bottom then left-to-right for deterministic merging
    valid.sort(key=lambda b: (b.bbox[1], b.bbox[0]))

    merged: list[list[float]] = []
    for box in valid:
        b = box.bbox
        bh = b[3] - b[1]
        did_merge = False
        for i, existing in enumerate(merged):
            eh = existing[3] - existing[1]
            # Check vertical overlap and horizontal proximity (group words on same line)
            v_overlap = min(b[3], existing[3]) - max(b[1], existing[1])
            min_h = max(1.0, min(bh, eh))
            h_gap = max(b[0] - existing[2], existing[0] - b[2])
            if _box_iou(b, existing) > 0.25 or (
                v_overlap / min_h >= 0.55 and h_gap <= max(1.8 * min_h, 24.0)
            ):
                merged[i] = [
                    min(existing[0], b[0]),
                    min(existing[1], b[1]),
                    max(existing[2], b[2]),
                    max(existing[3], b[3]),
                ]
                did_merge = True
                break
        if not did_merge:
            merged.append(list(b))

    result: list[DetectedBox] = []
    for x1, y1, x2, y2 in merged[:max_crops]:
        result.append(
            DetectedBox(
                quad=[[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
            )
        )
    return result


class TextDetector:
    """Step 3: Detection-only text detector (PaddleOCR DBNet with OpenCV morphological fallback)."""

    def __init__(self) -> None:
        self._paddle_det: Any = None
        self._initialized = False
        self.backend_name = "uninitialized"

    def _lazy_init(self) -> None:
        if self._initialized:
            return
        self._initialized = True
        use_paddle = os.environ.get("OCR_USE_PADDLE_DET", "true").lower() in ("1", "true", "yes")
        if use_paddle:
            try:
                from paddleocr import PaddleOCR  # type: ignore[import-untyped]

                self._paddle_det = PaddleOCR(
                    det=True,
                    rec=False,
                    cls=False,
                    use_angle_cls=False,
                    lang="en",
                    show_log=False,
                )
                self.backend_name = "paddleocr_dbnet"
                return
            except Exception:
                self._paddle_det = None
        self.backend_name = "opencv_line_fallback"

    def detect(self, image_bgr: Any) -> list[DetectedBox]:
        self._lazy_init()
        if cv2 is None or np is None:
            return []

        raw_boxes: list[DetectedBox] = []

        if self._paddle_det is not None:
            try:
                det_result = self._paddle_det.ocr(image_bgr, rec=False, cls=False)
                if det_result and isinstance(det_result, list):
                    page_boxes = det_result[0] if det_result and isinstance(det_result[0], list) else det_result
                    for quad in page_boxes:
                        if isinstance(quad, list) and len(quad) == 4:
                            pts = [[float(p[0]), float(p[1])] for p in quad]
                            raw_boxes.append(DetectedBox(quad=pts))
            except Exception:
                raw_boxes = []

        if not raw_boxes:
            raw_boxes = self._detect_opencv_fallback(image_bgr)

        return filter_and_merge_boxes(raw_boxes, max_crops=MAX_CROPS_PER_PAGE)

    def _detect_opencv_fallback(self, image_bgr: Any) -> list[DetectedBox]:
        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        thresh = cv2.adaptiveThreshold(
            gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 12
        )
        # Connect characters into single-line blobs
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (22, 4))
        dilated = cv2.dilate(thresh, kernel, iterations=1)
        contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes: list[DetectedBox] = []
        for cnt in contours:
            x, y, w, h = cv2.boundingRect(cnt)
            if w < MIN_BOX_WIDTH or h < MIN_BOX_HEIGHT:
                continue
            boxes.append(
                DetectedBox(
                    quad=[
                        [float(x), float(y)],
                        [float(x + w), float(y)],
                        [float(x + w), float(y + h)],
                        [float(x), float(y + h)],
                    ]
                )
            )
        return boxes
