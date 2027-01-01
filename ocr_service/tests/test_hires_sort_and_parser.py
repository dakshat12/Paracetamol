from __future__ import annotations

import math
from pathlib import Path
import random
import sys

# Ensure ocr_service/ is importable as `app.*`
OCR_ROOT = Path(__file__).resolve().parent.parent
if str(OCR_ROOT) not in sys.path:
    sys.path.insert(0, str(OCR_ROOT))

from app.parser import (  # noqa: E402
    MedicineFuzzyMatcher,
    parse_duration,
    parse_food_instruction,
    parse_frequency,
    parse_prescription_lines,
)
from app.reading_order import (  # noqa: E402
    DetectedBox,
    lines_to_text,
    sort_boxes_reading_order,
)


def _make_rect_box(x: float, y: float, w: float, h: float, text: str, conf: float = 0.92) -> DetectedBox:
    return DetectedBox(
        quad=[[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
        text=text,
        confidence=conf,
    )


def _rotate_box(box: DetectedBox, angle_deg: float) -> DetectedBox:
    rad = math.radians(angle_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    rotated_quad = [
        [px * cos_a - py * sin_a, px * sin_a + py * cos_a]
        for px, py in box.quad
    ]
    return DetectedBox(quad=rotated_quad, text=box.text, confidence=box.confidence)


def test_reading_order_sort_shuffled_boxes():
    boxes = [
        _make_rect_box(220, 100, 70, 24, "650mg"),
        _make_rect_box(40, 150, 90, 24, "Tab."),
        _make_rect_box(40, 100, 70, 24, "Tab."),
        _make_rect_box(310, 100, 60, 24, "1-0-1"),
        _make_rect_box(120, 100, 90, 24, "Dolo"),
        _make_rect_box(140, 150, 110, 24, "Amoxicillin"),
        _make_rect_box(270, 150, 80, 24, "500mg"),
        _make_rect_box(360, 150, 50, 24, "TDS"),
    ]
    rng = random.Random(42)
    rng.shuffle(boxes)

    sorted_lines = sort_boxes_reading_order(
        boxes,
        page_angle_deg=0.0,
        handle_two_column_header=False,
    )
    text = lines_to_text(sorted_lines)
    assert text == "Tab. Dolo 650mg 1-0-1\nTab. Amoxicillin 500mg TDS"


def test_reading_order_sort_tilted_boxes_uses_projected_axes_not_raw_y():
    # Two horizontal lines tilted clockwise by 12 degrees.
    # Because of the 12-degree tilt, the rightmost word of line 1 has a LARGER raw y
    # than the leftmost word of line 2 — naive raw-y sorting would scramble them.
    unrotated = [
        _make_rect_box(50, 100, 80, 22, "Tab."),
        _make_rect_box(150, 100, 120, 22, "Crocin"),
        _make_rect_box(350, 100, 90, 22, "650mg"),
        _make_rect_box(50, 145, 80, 22, "Cap."),
        _make_rect_box(150, 145, 120, 22, "Omeprazole"),
        _make_rect_box(350, 145, 90, 22, "20mg"),
    ]
    tilt_deg = 12.0
    tilted = [_rotate_box(b, tilt_deg) for b in unrotated]
    rng = random.Random(7)
    rng.shuffle(tilted)

    # Projecting onto the 12-degree page angle recovers exact reading order
    sorted_lines = sort_boxes_reading_order(
        tilted,
        page_angle_deg=tilt_deg,
        handle_two_column_header=False,
    )
    text = lines_to_text(sorted_lines)
    assert text == "Tab. Crocin 650mg\nCap. Omeprazole 20mg"


def test_reading_order_two_column_header():
    boxes = [
        # Top-left clinic block
        _make_rect_box(20, 20, 120, 20, "Dr. Rao"),
        _make_rect_box(20, 50, 140, 20, "City Clinic"),
        # Top-right date/reg block (wide gap > 300 px)
        _make_rect_box(500, 20, 120, 20, "Date: 12/05"),
        _make_rect_box(500, 50, 120, 20, "Reg: 12345"),
        # Body lines
        _make_rect_box(20, 260, 200, 22, "Tab. Dolo 650mg 1-0-1"),
        _make_rect_box(20, 310, 220, 22, "Syp. Benadryl 5ml HS"),
    ]
    sorted_lines = sort_boxes_reading_order(boxes, page_angle_deg=0.0, handle_two_column_header=True)
    texts = [l.text for l in sorted_lines]
    assert texts[0] == "Dr. Rao"
    assert texts[1] == "City Clinic"
    assert texts[2] == "Date: 12/05"
    assert texts[3] == "Reg: 12345"
    assert texts[4] == "Tab. Dolo 650mg 1-0-1"
    assert texts[5] == "Syp. Benadryl 5ml HS"


def test_frequency_parser_patterns():
    f_101 = parse_frequency("Tab. Dolo 650mg 1-0-1 after food")
    assert f_101 is not None
    assert f_101.doses_per_day == 2
    assert f_101.suggested_times == ["08:00", "20:00"]

    f_111 = parse_frequency("1-1-1")
    assert f_111 is not None
    assert f_111.doses_per_day == 3
    assert f_111.suggested_times == ["08:00", "14:00", "20:00"]

    f_od = parse_frequency("OD before breakfast")
    assert f_od is not None and f_od.suggested_times == ["08:00"]

    f_bd = parse_frequency("BD")
    assert f_bd is not None and f_bd.suggested_times == ["08:00", "20:00"]

    f_tds = parse_frequency("TDS")
    assert f_tds is not None and f_tds.suggested_times == ["08:00", "14:00", "20:00"]

    f_qid = parse_frequency("QID")
    assert f_qid is not None and f_qid.doses_per_day == 4

    f_hs = parse_frequency("HS")
    assert f_hs is not None and f_hs.suggested_times == ["22:00"]

    f_sos = parse_frequency("SOS for fever")
    assert f_sos is not None and f_sos.as_needed is True and f_sos.suggested_times == []

    assert parse_food_instruction("Take after food") == "After food"
    assert parse_food_instruction("Before breakfast empty stomach") == "Before breakfast"
    assert parse_duration("for 5 days") == "5 days"
    assert parse_duration("x 2 weeks") == "2 weeks"
    assert parse_duration("x 7d") == "7 days"


def test_prescription_parser_matches_known_and_marks_unknown_not_checked():
    matcher = MedicineFuzzyMatcher()
    lines = [
        {"text": "Tab. Dolo 650 mg 1-0-1 after food for 5 days", "confidence": 0.91},
        {"text": "Cap. XyzUnknownDrug 100 mg OD for 3 days", "confidence": 0.62},
    ]
    parsed = parse_prescription_lines(lines, matcher=matcher)
    assert len(parsed) == 2

    dolo = parsed[0]
    assert dolo["strength"] == "650 mg"
    assert dolo["timing"] == "1-0-1"
    assert dolo["suggested_times"] == ["08:00", "20:00"]
    assert dolo["food_instruction"] == "After food"
    assert dolo["duration"] == "5 days"
    assert dolo["matched_in_checked_list"] is True
    assert dolo["matched_ingredient"] is not None
    assert dolo["check_status"] == "checked"

    unknown = parsed[1]
    assert unknown["matched_in_checked_list"] is False
    assert unknown["check_status"] == "not_checked"
    assert unknown["low_confidence"] is True
