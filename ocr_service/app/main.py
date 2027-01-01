from __future__ import annotations

import io
import logging
import os
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from app.detector import TextDetector
from app.geometry import assess_image_quality, crop_quad, deskew_and_rectify
from app.parser import MedicineFuzzyMatcher, parse_prescription_lines
from app.reading_order import DetectedBox, lines_to_json, lines_to_text, sort_boxes_reading_order
from app.recognizer import RoutedRecognizer

try:
    import cv2  # type: ignore[import-untyped]
    import numpy as np  # type: ignore[import-untyped]
    from PIL import Image, ImageOps  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover
    cv2 = None
    np = None
    Image = None
    ImageOps = None

try:
    import pillow_heif  # type: ignore[import-untyped]

    pillow_heif.register_heif_opener()
except ImportError:  # pragma: no cover
    pass

# Privacy: log ONLY non-PHI operational status, never image bytes or extracted text.
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("paracetamol_ocr")

MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
DISCLAIMER = (
    "This scan can make mistakes. Always confirm every medicine name, strength, and dose time "
    "with your paper prescription, doctor, or pharmacist before saving."
)


def _allowed_origins() -> list[str]:
    raw = (os.environ.get("ALLOWED_ORIGINS") or "").strip()
    if raw:
        return [o.strip().rstrip("/") for o in raw.split(",") if o.strip() and o.strip() != "*"]
    return [
        "https://paracetamol-teal.vercel.app",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
    ]


app = FastAPI(
    title="Paracetamol HIRES-SORT OCR Service",
    version="1.0.0",
    description="Layout-preserving prescription OCR microservice (DBNet + routed TrOCR + HIRES-SORT).",
    debug=False,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# Lazy-loaded singletons (loaded once at startup/first request, never per request)
detector = TextDetector()
recognizer = RoutedRecognizer()
matcher = MedicineFuzzyMatcher()


def decode_image_bytes_to_bgr(file_bytes: bytes) -> Any:
    """Decode JPG/PNG/WebP/HEIC in memory with EXIF orientation applied. Never writes to disk."""
    if Image is None or np is None or cv2 is None:
        raise HTTPException(status_code=503, detail="Image processing dependencies are not installed.")
    try:
        with Image.open(io.BytesIO(file_bytes)) as img:
            oriented = ImageOps.exif_transpose(img)
            rgb = oriented.convert("RGB")
            arr = np.array(rgb)
            return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="Could not read this image. Please upload a clear JPG, PNG, WebP, or HEIC photo.",
        ) from exc


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "service": "paracetamol-hires-sort-ocr",
        "detector": detector.backend_name,
        "recognizer": recognizer.backend_name,
        "layout_weights_present": False,
    }


@app.post("/scan")
async def scan_prescription(file: UploadFile = File(...)) -> dict[str, Any]:
    """Run the HIRES-SORT layout-preserving OCR pipeline on an uploaded image.

    Privacy: processes strictly in memory, logs zero image bytes or OCR text,
    and discards the upload immediately after responding.
    """
    try:
        file_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
    finally:
        await file.close()

    if not file_bytes:
        raise HTTPException(status_code=400, detail="Empty file uploaded.")
    if len(file_bytes) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image is too large (max 10 MB).")

    image_bgr = decode_image_bytes_to_bgr(file_bytes)
    # Release raw upload bytes immediately
    del file_bytes

    # Step 1: Quality gate (blank-page filter + Laplacian blur score)
    quality = assess_image_quality(image_bgr)
    warnings = list(quality.warnings)

    if quality.blank:
        return {
            "ok": False,
            "error": "No text found. Please photograph a clear prescription page.",
            "lines": [],
            "text": "",
            "parsed_medicines": [],
            "quality": {
                "blur_score": quality.blur_score,
                "skew_angle": 0.0,
                "blank": True,
                "is_blurry": False,
            },
            "warnings": warnings,
            "disclaimer": DISCLAIMER,
        }

    # Step 2: Geometry (page contour perspective rectification + 90-deg check + deskew)
    rectified_bgr, skew_angle, was_rectified = deskew_and_rectify(image_bgr)

    # Step 3: Detection-only text boxes (grouped into line-level crops, capped)
    detected_boxes = detector.detect(rectified_bgr)
    if not detected_boxes:
        warnings.append("No text lines could be detected. Try taking a brighter, closer photo.")
        return {
            "ok": False,
            "error": "No text found on this image. Please retake in good lighting or type the medicine.",
            "lines": [],
            "text": "",
            "parsed_medicines": [],
            "quality": {
                "blur_score": quality.blur_score,
                "skew_angle": skew_angle,
                "blank": False,
                "is_blurry": quality.is_blurry,
                "was_rectified": was_rectified,
            },
            "warnings": warnings,
            "disclaimer": DISCLAIMER,
        }

    # Step 4: Perspective-crop each line quad
    crops = [crop_quad(rectified_bgr, box.quad) for box in detected_boxes]

    # Step 5: Routed recognition (printed vs handwritten TrOCR, batched)
    recognitions = recognizer.recognize_crops(crops)

    recognized_boxes = [
        DetectedBox(quad=box.quad, text=rec.text, confidence=rec.confidence)
        for box, rec in zip(detected_boxes, recognitions)
    ]

    # Step 6: HIRES-SORT reading-order sort (using deskewed axis projection)
    sorted_lines = sort_boxes_reading_order(
        recognized_boxes,
        page_angle_deg=0.0,  # image was already deskewed in Step 2
        line_tolerance_ratio=0.5,
        handle_two_column_header=True,
    )

    structured_lines = lines_to_json(sorted_lines, low_confidence_threshold=0.75)
    full_text = lines_to_text(sorted_lines)

    if any(line["low_confidence"] for line in structured_lines):
        warnings.append(
            "Some lines have low OCR confidence and are highlighted for manual review."
        )

    # Step 7: Prescription pattern parsing + fuzzy medicine matching
    parsed_medicines = parse_prescription_lines(structured_lines, matcher=matcher)

    logger.info(
        "scan_completed lines=%d parsed_meds=%d blurry=%s",
        len(structured_lines),
        len(parsed_medicines),
        quality.is_blurry,
    )

    return {
        "ok": len(structured_lines) > 0,
        "error": None if structured_lines else "Could not read text clearly. Please retake or type the medicine.",
        "lines": structured_lines,
        "text": full_text,
        "parsed_medicines": parsed_medicines,
        "quality": {
            "blur_score": quality.blur_score,
            "skew_angle": skew_angle,
            "blank": False,
            "is_blurry": quality.is_blurry,
            "was_rectified": was_rectified,
        },
        "warnings": warnings,
        "disclaimer": DISCLAIMER,
    }
