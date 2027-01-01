from __future__ import annotations

from dataclasses import dataclass, field
import math
from statistics import median
from typing import Any


@dataclass(frozen=True)
class DetectedBox:
    """Quadrilateral text box with 4 corner points [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]."""

    quad: list[list[float]]
    text: str = ""
    confidence: float = 0.0

    @property
    def center(self) -> tuple[float, float]:
        xs = [p[0] for p in self.quad]
        ys = [p[1] for p in self.quad]
        return (sum(xs) / len(xs), sum(ys) / len(ys))

    @property
    def width(self) -> float:
        xs = [p[0] for p in self.quad]
        return max(xs) - min(xs)

    @property
    def height(self) -> float:
        ys = [p[1] for p in self.quad]
        return max(ys) - min(ys)

    @property
    def bbox(self) -> list[float]:
        xs = [p[0] for p in self.quad]
        ys = [p[1] for p in self.quad]
        return [round(min(xs), 1), round(min(ys), 1), round(max(xs), 1), round(max(ys), 1)]


@dataclass
class SortedLine:
    boxes: list[DetectedBox] = field(default_factory=list)
    v_center: float = 0.0
    u_min: float = 0.0

    @property
    def text(self) -> str:
        return " ".join(b.text.strip() for b in self.boxes if b.text.strip()).strip()

    @property
    def confidence(self) -> float:
        scored = [b.confidence for b in self.boxes if b.text.strip()]
        if not scored:
            return 0.0
        return round(sum(scored) / len(scored), 3)

    @property
    def bbox(self) -> list[float]:
        if not self.boxes:
            return [0.0, 0.0, 0.0, 0.0]
        x1 = min(b.bbox[0] for b in self.boxes)
        y1 = min(b.bbox[1] for b in self.boxes)
        x2 = max(b.bbox[2] for b in self.boxes)
        y2 = max(b.bbox[3] for b in self.boxes)
        return [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)]


def project_point(x: float, y: float, angle_deg: float) -> tuple[float, float]:
    """Project (x, y) onto deskewed page axes (u = along line, v = top-to-bottom)."""
    rad = math.radians(angle_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    u = x * cos_a + y * sin_a
    v = -x * sin_a + y * cos_a
    return u, v


def _cluster_into_lines(
    projected: list[tuple[DetectedBox, float, float]],
    line_tolerance: float,
) -> list[SortedLine]:
    if not projected:
        return []

    # Sort by projected vertical coordinate v first
    ordered = sorted(projected, key=lambda item: (item[2], item[1]))
    lines: list[SortedLine] = []

    for box, u, v in ordered:
        placed = False
        best_line: SortedLine | None = None
        best_dist = float("inf")
        for line in lines:
            dist = abs(v - line.v_center)
            if dist <= line_tolerance and dist < best_dist:
                best_dist = dist
                best_line = line
        if best_line is not None:
            best_line.boxes.append(box)
            # Recompute running mean v_center for stability
            n = len(best_line.boxes)
            best_line.v_center = ((best_line.v_center * (n - 1)) + v) / n
            best_line.u_min = min(best_line.u_min, u)
            placed = True
        if not placed:
            lines.append(SortedLine(boxes=[box], v_center=v, u_min=u))

    # Sort boxes within each line left-to-right by projected u
    for line in lines:
        line.boxes.sort(key=lambda b: project_point(*b.center, 0.0)[0])

    # Sort lines top-to-bottom by v_center
    lines.sort(key=lambda l: (l.v_center, l.u_min))
    return lines


def sort_boxes_reading_order(
    boxes: list[DetectedBox],
    page_angle_deg: float = 0.0,
    line_tolerance_ratio: float = 0.5,
    handle_two_column_header: bool = True,
) -> list[SortedLine]:
    """HIRES-SORT reading-order algorithm.

    1. Projects box centers onto deskewed axes using `page_angle_deg` (not raw y).
    2. Clusters boxes into lines with tolerance `line_tolerance_ratio * median_box_height` (~0.5x).
    3. Handles simple two-column headers in the top 25% of the page when a wide horizontal gap exists.
    4. Sorts each line left-to-right by projected u, then lines top-to-bottom by projected v.
    """
    if not boxes:
        return []

    heights = [max(1.0, b.height) for b in boxes]
    med_height = median(heights)
    tolerance = max(4.0, line_tolerance_ratio * med_height)

    projected: list[tuple[DetectedBox, float, float]] = []
    for box in boxes:
        cx, cy = box.center
        u, v = project_point(cx, cy, page_angle_deg)
        projected.append((box, u, v))

    # Optional simple two-column header handling (top 25% of vertical span)
    v_values = [item[2] for item in projected]
    v_min, v_max = min(v_values), max(v_values)
    v_span = max(1.0, v_max - v_min)
    header_cutoff = v_min + 0.25 * v_span

    header_items = [item for item in projected if item[2] <= header_cutoff]
    body_items = [item for item in projected if item[2] > header_cutoff]

    header_lines: list[SortedLine] = []
    if handle_two_column_header and len(header_items) >= 4:
        # Check if header has a clear horizontal gap (> 3x median height) splitting left & right columns
        by_u = sorted(header_items, key=lambda item: item[1])
        u_coords = [item[1] for item in by_u]
        max_gap = 0.0
        split_idx = -1
        for idx in range(len(u_coords) - 1):
            # Account for box widths so adjacent words aren't mistaken for a column gap
            left_right_edge = u_coords[idx] + by_u[idx][0].width * 0.5
            right_left_edge = u_coords[idx + 1] - by_u[idx + 1][0].width * 0.5
            gap = right_left_edge - left_right_edge
            if gap > max_gap:
                max_gap = gap
                split_idx = idx

        if max_gap > max(3.5 * med_height, 60.0) and split_idx >= 1 and split_idx < len(by_u) - 2:
            left_col = by_u[: split_idx + 1]
            right_col = by_u[split_idx + 1 :]
            left_lines = _cluster_into_lines(left_col, tolerance)
            right_lines = _cluster_into_lines(right_col, tolerance)
            for line in left_lines:
                line.boxes.sort(key=lambda b: project_point(*b.center, page_angle_deg)[0])
            for line in right_lines:
                line.boxes.sort(key=lambda b: project_point(*b.center, page_angle_deg)[0])
            header_lines = left_lines + right_lines
        else:
            header_lines = _cluster_into_lines(header_items, tolerance)
            for line in header_lines:
                line.boxes.sort(key=lambda b: project_point(*b.center, page_angle_deg)[0])
    else:
        body_items = projected

    body_lines = _cluster_into_lines(body_items, tolerance)
    for line in body_lines:
        line.boxes.sort(key=lambda b: project_point(*b.center, page_angle_deg)[0])

    return header_lines + body_lines


def lines_to_text(lines: list[SortedLine]) -> str:
    return "\n".join(line.text for line in lines if line.text)


def lines_to_json(
    lines: list[SortedLine],
    low_confidence_threshold: float = 0.75,
) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for line in lines:
        if not line.text:
            continue
        words = []
        for box in line.boxes:
            if not box.text.strip():
                continue
            words.append(
                {
                    "text": box.text.strip(),
                    "confidence": round(box.confidence, 3),
                    "low_confidence": box.confidence < low_confidence_threshold,
                    "bbox": box.bbox,
                }
            )
        line_conf = line.confidence
        result.append(
            {
                "text": line.text,
                "confidence": line_conf,
                "low_confidence": line_conf < low_confidence_threshold,
                "bbox": line.bbox,
                "words": words,
            }
        )
    return result
