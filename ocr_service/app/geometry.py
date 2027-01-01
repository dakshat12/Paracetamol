from __future__ import annotations

from dataclasses import dataclass, field
import math
from typing import Any

try:
    import cv2  # type: ignore[import-untyped]
    import numpy as np  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover
    cv2 = None
    np = None


BLUR_THRESHOLD = 55.0
MIN_INK_RATIO = 0.0025
MIN_EDGE_RATIO = 0.0015


@dataclass
class QualityMetrics:
    blur_score: float
    ink_ratio: float
    edge_ratio: float
    blank: bool
    is_blurry: bool
    warnings: list[str] = field(default_factory=list)


def assess_image_quality(image_bgr: Any) -> QualityMetrics:
    """Step 1: Quality gate — blank-page filter + Laplacian variance blur score."""
    if cv2 is None or np is None:
        return QualityMetrics(
            blur_score=100.0,
            ink_ratio=0.05,
            edge_ratio=0.05,
            blank=False,
            is_blurry=False,
        )

    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY) if len(image_bgr.shape) == 3 else image_bgr
    h, w = gray.shape[:2]
    total_px = max(1, h * w)

    # Laplacian variance blur score
    blur_score = float(cv2.Laplacian(gray, cv2.CV_64F).var())

    # Adaptive threshold ink content check (dark text on light background)
    thresh = cv2.adaptiveThreshold(
        gray,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        25,
        12,
    )
    # Remove single-pixel speckle noise
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    cleaned = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, kernel)
    ink_ratio = float(np.count_nonzero(cleaned)) / total_px

    # Canny edge density check
    edges = cv2.Canny(gray, 60, 160)
    edge_ratio = float(np.count_nonzero(edges)) / total_px

    blank = ink_ratio < MIN_INK_RATIO and edge_ratio < MIN_EDGE_RATIO
    is_blurry = (not blank) and blur_score < BLUR_THRESHOLD

    warnings: list[str] = []
    if blank:
        warnings.append("No text found. Please photograph a clear prescription page.")
    elif is_blurry:
        warnings.append(
            "This photo looks blurry. Please hold the camera steady in good light and retake the photo."
        )

    return QualityMetrics(
        blur_score=round(blur_score, 2),
        ink_ratio=round(ink_ratio, 5),
        edge_ratio=round(edge_ratio, 5),
        blank=blank,
        is_blurry=is_blurry,
        warnings=warnings,
    )


def _order_quad_points(pts: Any) -> Any:
    rect = np.zeros((4, 2), dtype="float32")
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]  # top-left
    rect[2] = pts[np.argmax(s)]  # bottom-right
    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]  # top-right
    rect[3] = pts[np.argmax(diff)]  # bottom-left
    return rect


def rectify_page_contour(image_bgr: Any) -> tuple[Any, bool]:
    """Attempt perspective rectification when a clear 4-corner page contour is found."""
    if cv2 is None or np is None:
        return image_bgr, False

    h, w = image_bgr.shape[:2]
    page_area = float(h * w)
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blurred, 50, 150)
    contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return image_bgr, False

    contours = sorted(contours, key=cv2.contourArea, reverse=True)[:5]
    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < 0.35 * page_area or area > 0.96 * page_area:
            continue
        peri = cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, 0.02 * peri, True)
        if len(approx) == 4:
            pts = approx.reshape(4, 2).astype("float32")
            rect = _order_quad_points(pts)
            tl, tr, br, bl = rect
            width_a = float(np.linalg.norm(br - bl))
            width_b = float(np.linalg.norm(tr - tl))
            max_w = int(max(width_a, width_b))
            height_a = float(np.linalg.norm(tr - br))
            height_b = float(np.linalg.norm(tl - bl))
            max_h = int(max(height_a, height_b))
            if max_w < 200 or max_h < 200:
                continue
            dst = np.array(
                [[0, 0], [max_w - 1, 0], [max_w - 1, max_h - 1], [0, max_h - 1]],
                dtype="float32",
            )
            matrix = cv2.getPerspectiveTransform(rect, dst)
            warped = cv2.warpPerspective(image_bgr, matrix, (max_w, max_h))
            return warped, True

    return image_bgr, False


def estimate_coarse_rotation(image_bgr: Any) -> int:
    """Detect if text lines run vertically (90/270 deg) using projection-profile energy."""
    if cv2 is None or np is None:
        return 0
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, (0, 0), fx=0.5, fy=0.5) if max(gray.shape) > 800 else gray
    thresh = cv2.adaptiveThreshold(
        small, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 21, 10
    )
    horiz_proj = np.sum(thresh, axis=1, dtype=np.float64)
    vert_proj = np.sum(thresh, axis=0, dtype=np.float64)
    horiz_var = float(np.var(horiz_proj))
    vert_var = float(np.var(vert_proj))
    # Horizontal text lines produce strong horizontal projection variance.
    # If vertical projection variance is significantly stronger (>1.6x), page is rotated 90 deg.
    if vert_var > horiz_var * 1.6:
        return 90
    return 0


def estimate_fine_skew_angle(image_bgr: Any) -> float:
    """Estimate fine skew angle in degrees within [-15, +15] using Hough lines / minAreaRect."""
    if cv2 is None or np is None:
        return 0.0
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    thresh = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 12
    )
    # Dilate horizontally to connect characters into lines
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (25, 3))
    dilated = cv2.dilate(thresh, kernel, iterations=1)
    contours, _ = cv2.findContours(dilated, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    angles: list[float] = []
    for cnt in contours:
        if cv2.contourArea(cnt) < 250:
            continue
        rect = cv2.minAreaRect(cnt)
        (_, _), (rw, rh), angle = rect
        if max(rw, rh) < 25:
            continue
        # Normalize angle to [-45, 45]
        if rw < rh:
            angle = angle + 90.0
        if angle > 45.0:
            angle -= 90.0
        elif angle < -45.0:
            angle += 90.0
        if -15.0 <= angle <= 15.0:
            angles.append(float(angle))

    if not angles:
        return 0.0
    angles.sort()
    mid = len(angles) // 2
    return round(angles[mid], 2)


def rotate_image_bound(image_bgr: Any, angle_deg: float) -> Any:
    """Rotate image by angle_deg (counter-clockwise) without clipping corners."""
    if cv2 is None or np is None or abs(angle_deg) < 0.35:
        return image_bgr
    h, w = image_bgr.shape[:2]
    center = (w / 2.0, h / 2.0)
    matrix = cv2.getRotationMatrix2D(center, angle_deg, 1.0)
    cos_a = abs(matrix[0, 0])
    sin_a = abs(matrix[0, 1])
    new_w = int((h * sin_a) + (w * cos_a))
    new_h = int((h * cos_a) + (w * sin_a))
    matrix[0, 2] += (new_w / 2.0) - center[0]
    matrix[1, 2] += (new_h / 2.0) - center[1]
    return cv2.warpAffine(
        image_bgr,
        matrix,
        (new_w, new_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def deskew_and_rectify(image_bgr: Any) -> tuple[Any, float, bool]:
    """Step 2: Geometry — rectify page contour if found, fix 90-deg rotation, and deskew."""
    if cv2 is None or np is None:
        return image_bgr, 0.0, False

    rectified, was_rectified = rectify_page_contour(image_bgr)
    coarse = estimate_coarse_rotation(rectified)
    if coarse == 90:
        rectified = cv2.rotate(rectified, cv2.ROTATE_90_COUNTERCLOCKWISE)

    skew_angle = estimate_fine_skew_angle(rectified)
    if abs(skew_angle) >= 0.4:
        rectified = rotate_image_bound(rectified, skew_angle)

    total_angle = round(coarse + skew_angle, 2)
    return rectified, total_angle, was_rectified


def crop_quad(
    image_bgr: Any,
    quad: list[list[float]],
    padding_px: int = 4,
    target_height: int = 48,
) -> Any:
    """Step 4: Perspective-crop each quad with small padding, rotate tall crops, normalize height."""
    if cv2 is None or np is None:
        return image_bgr

    pts = np.array(quad, dtype="float32")
    rect = _order_quad_points(pts)
    tl, tr, br, bl = rect

    width_a = float(np.linalg.norm(br - bl))
    width_b = float(np.linalg.norm(tr - tl))
    crop_w = max(8, int(round(max(width_a, width_b))))

    height_a = float(np.linalg.norm(tr - br))
    height_b = float(np.linalg.norm(tl - bl))
    crop_h = max(8, int(round(max(height_a, height_b))))

    dst = np.array(
        [[0, 0], [crop_w - 1, 0], [crop_w - 1, crop_h - 1], [0, crop_h - 1]],
        dtype="float32",
    )
    matrix = cv2.getPerspectiveTransform(rect, dst)
    warped = cv2.warpPerspective(
        image_bgr,
        matrix,
        (crop_w, crop_h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )

    if padding_px > 0:
        warped = cv2.copyMakeBorder(
            warped,
            padding_px,
            padding_px,
            padding_px,
            padding_px,
            cv2.BORDER_CONSTANT,
            value=(255, 255, 255),
        )

    wh, ww = warped.shape[:2]
    if wh > ww * 1.5:
        warped = cv2.rotate(warped, cv2.ROTATE_90_COUNTERCLOCKWISE)
        wh, ww = warped.shape[:2]

    if target_height > 0 and wh > 0:
        scale = target_height / float(wh)
        new_w = max(8, int(round(ww * scale)))
        warped = cv2.resize(warped, (new_w, target_height), interpolation=cv2.INTER_CUBIC)

    return warped
