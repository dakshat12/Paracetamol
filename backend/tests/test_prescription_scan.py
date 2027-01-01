from __future__ import annotations

from pathlib import Path
import pytest
from fastapi.testclient import TestClient

from app.main import (
    GLOBAL_DAILY_CAP_MESSAGE,
    app,
    scan_global_daily_limiter,
    scan_rate_limiter,
)
from app.prescription_scanner import (
    JPEG_MAGIC,
    LOW_CONFIDENCE_THRESHOLD,
    MAX_PASTED_TEXT_CHARS,
    MAX_UPLOAD_BYTES,
    PDF_MAGIC,
    PNG_MAGIC,
    READ_FAILURE_MESSAGE,
    SYSTEM_INSTRUCTION,
    WEBP_FOURCC,
    WEBP_RIFF_MAGIC,
)

client = TestClient(app)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
SAMPLES_DIR = REPO_ROOT / "docs" / "samples"

MINIMAL_PNG = PNG_MAGIC + b"\x00\x00\x00\rIHDR" + b"\x00" * 32
MINIMAL_JPG = JPEG_MAGIC + b"\xe0\x00\x10JFIF" + b"\x00" * 32
MINIMAL_WEBP = WEBP_RIFF_MAGIC + b"\x24\x00\x00\x00" + WEBP_FOURCC + b"VP8 " + b"\x00" * 24
MINIMAL_PDF = PDF_MAGIC + b"1.4\n% synthetic test pdf\n%%EOF\n"

FRAUD_WORDS = ("fraud", "forged", "forgery", "counterfeit", "fake prescription", "illegal")


@pytest.fixture(autouse=True)
def reset_scanner_state(monkeypatch: pytest.MonkeyPatch):
    scan_rate_limiter.reset()
    scan_global_daily_limiter.reset()
    app.state.scan_extractor = None
    app.state.scan_text_extractor = None
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    yield
    scan_rate_limiter.reset()
    scan_global_daily_limiter.reset()
    app.state.scan_extractor = None
    app.state.scan_text_extractor = None


def test_sample_fixtures_exist_in_docs_samples():
    expected = [
        "sample_prescription_clear.png",
        "sample_prescription_blurry.png",
        "sample_prescription.pdf",
        "sample_prescription_pasted.txt",
        "sample_wrong_type_renamed.png",
        "sample_prescription_prompt_injection.png",
    ]
    for name in expected:
        p = SAMPLES_DIR / name
        assert p.is_file(), f"Missing synthetic sample fixture: {p}"
        assert p.stat().st_size > 0


def test_rejects_unsupported_mime_type():
    resp = client.post(
        "/scan-prescription",
        files={"file": ("notes.txt", b"Tab Crocin 650 mg", "text/plain")},
    )
    assert resp.status_code == 400
    assert "JPG, PNG, WebP" in resp.json()["detail"]


def test_rejects_wrong_file_type_renamed_to_png():
    fake_png_bytes = (SAMPLES_DIR / "sample_wrong_type_renamed.png").read_bytes()
    resp = client.post(
        "/scan-prescription",
        files={"file": ("sample_wrong_type_renamed.png", fake_png_bytes, "image/png")},
    )
    assert resp.status_code == 400


def test_rejects_pdf_renamed_to_png_mime_mismatch():
    resp = client.post(
        "/scan-prescription",
        files={"file": ("spoofed.png", MINIMAL_PDF, "image/png")},
    )
    assert resp.status_code == 400
    assert "does not match" in resp.json()["detail"].lower()


def test_rejects_oversized_upload_over_5mb():
    oversized = MINIMAL_PNG + (b"\x00" * (MAX_UPLOAD_BYTES + 10))
    resp = client.post(
        "/scan-prescription",
        files={"file": ("huge.png", oversized, "image/png")},
    )
    assert resp.status_code == 413
    assert "5 MB" in resp.json()["detail"]


def test_accepts_webp_and_pdf_with_real_magic_bytes():
    seen_mimes: list[str] = []

    def _mock_extractor(_bytes: bytes, mime: str):
        seen_mimes.append(mime)
        return {
            "unreadable": False,
            "medicines": [
                {
                    "medicine_name": {"value": "Crocin", "confidence": 0.96},
                    "strength": {"value": "650 mg", "confidence": 0.94},
                    "timing": {"value": "1-0-1", "confidence": 0.91},
                    "food_instruction": {"value": "After food", "confidence": 0.9},
                    "duration": {"value": "5 days", "confidence": 0.89},
                    "quantity": {"value": "10 tablets", "confidence": 0.88},
                }
            ],
            "doctor_details": {
                "doctor_name": {"value": "Dr. Meenakshi Kulkarni (Synthetic)", "confidence": 0.95},
                "clinic_name": {"value": "Sample Demo Clinic", "confidence": 0.94},
                "registration_number": {"value": "DEMO-REG-0042", "confidence": 0.9},
                "prescription_date": {"value": "2026-03-10", "confidence": 0.92},
                "signature_status": "missing",
            },
            "follow_up": {
                "follow_up_date": {"value": "2026-03-18", "confidence": 0.91},
                "follow_up_instructions": {"value": "Review with CBC report", "confidence": 0.88},
            },
        }

    app.state.scan_extractor = _mock_extractor

    webp_resp = client.post(
        "/scan-prescription",
        files={"file": ("rx.webp", MINIMAL_WEBP, "image/webp")},
    )
    assert webp_resp.status_code == 200
    webp_data = webp_resp.json()
    assert webp_data["ok"] is True
    assert webp_data["source_type"] == "image"
    assert webp_data["items"][0]["duration"]["value"] == "5 days"
    assert webp_data["items"][0]["quantity"]["value"] == "10 tablets"

    pdf_bytes = (SAMPLES_DIR / "sample_prescription.pdf").read_bytes()
    pdf_resp = client.post(
        "/scan-prescription",
        files={"file": ("sample_prescription.pdf", pdf_bytes, "application/pdf")},
    )
    assert pdf_resp.status_code == 200
    pdf_data = pdf_resp.json()
    assert pdf_data["ok"] is True
    assert pdf_data["source_type"] == "pdf"
    assert pdf_data["doctor_details"]["doctor_name"]["value"] == "Dr. Meenakshi Kulkarni (Synthetic)"
    assert pdf_data["follow_up"]["follow_up_date"]["value"] == "2026-03-18"
    assert pdf_data["unsigned_or_unclear"] is True
    assert pdf_data["review_label"] == "Needs review"
    assert seen_mimes == ["image/webp", "application/pdf"]


def test_accepts_pasted_text_and_never_invents_missing_fields():
    pasted = (SAMPLES_DIR / "sample_prescription_pasted.txt").read_text(encoding="utf-8")

    app.state.scan_text_extractor = lambda _text: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Dolo 650", "confidence": 0.98},
                "strength": {"value": "650 mg", "confidence": 0.98},
                "timing": {"value": "1-0-1", "confidence": 0.95},
                "food_instruction": {"value": "After food", "confidence": 0.95},
                "duration": {"value": "3 days", "confidence": 0.95},
                "quantity": {"value": "", "confidence": 0.0},
            }
        ],
        "doctor_details": {
            "doctor_name": {"value": "Dr. Arjun Joshi (Synthetic Demo)", "confidence": 0.95},
            "clinic_name": {"value": "Sample Demo Clinic", "confidence": 0.95},
            "registration_number": {"value": "DEMO-FAKE-0099", "confidence": 0.92},
            "prescription_date": {"value": "2026-03-10", "confidence": 0.95},
            "signature_status": "missing",
        },
        "follow_up": {
            "follow_up_date": {"value": "2026-03-22", "confidence": 0.93},
            "follow_up_instructions": {"value": "Review if knee pain continues", "confidence": 0.9},
        },
    }

    resp = client.post("/scan-prescription/text", json={"text": pasted})
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert data["source_type"] == "text"
    # Blank quantity stays blank with 0.0 confidence and low_confidence=True
    assert data["items"][0]["quantity"] == {"value": "", "confidence": 0.0, "low_confidence": True}
    # Every item requires review regardless of high model confidence
    assert data["items"][0]["needs_review"] is True
    # Pasted text is unsigned -> labelled "Needs review", never a fraud verdict
    assert data["doctor_details"]["signature_status"] == "missing"
    assert data["unsigned_or_unclear"] is True
    assert data["review_label"] == "Needs review"
    combined_text = " ".join([data["review_label"], data["note"], *data["review_reasons"]]).lower()
    for word in FRAUD_WORDS:
        assert word not in combined_text


def test_pasted_text_validation_rejects_empty_and_too_long():
    empty_resp = client.post("/scan-prescription/text", json={"text": "   \n  "})
    assert empty_resp.status_code == 400

    long_resp = client.post(
        "/scan-prescription/text",
        json={"text": "a" * (MAX_PASTED_TEXT_CHARS + 5)},
    )
    assert long_resp.status_code == 400


def test_rate_limit_and_global_cap_apply_to_both_file_and_text_scans():
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Crocin", "confidence": 0.95},
                "strength": {"value": "650 mg", "confidence": 0.9},
                "timing": {"value": "Morning and night", "confidence": 0.85},
                "food_instruction": {"value": "After food", "confidence": 0.88},
            }
        ],
    }
    app.state.scan_text_extractor = lambda _text: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Crocin", "confidence": 0.95},
                "strength": {"value": "650 mg", "confidence": 0.9},
                "timing": {"value": "1-0-1", "confidence": 0.9},
                "food_instruction": {"value": "After food", "confidence": 0.9},
            }
        ],
    }

    for i in range(scan_rate_limiter.max_requests):
        if i % 2 == 0:
            ok_resp = client.post(
                "/scan-prescription",
                files={"file": ("rx.png", MINIMAL_PNG, "image/png")},
            )
        else:
            ok_resp = client.post(
                "/scan-prescription/text",
                json={"text": "Crocin 650 mg 1-0-1 after food"},
            )
        assert ok_resp.status_code == 200

    blocked = client.post(
        "/scan-prescription/text",
        json={"text": "Crocin 650 mg 1-0-1 after food"},
    )
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers

    # Global daily cap shared across file and text endpoints
    scan_rate_limiter.reset()
    orig_max = scan_global_daily_limiter.max_per_day
    try:
        scan_global_daily_limiter.max_per_day = 1
        scan_global_daily_limiter.reset()
        first = client.post(
            "/scan-prescription/text",
            json={"text": "Crocin 650 mg"},
        )
        assert first.status_code == 200
        second = client.post(
            "/scan-prescription",
            files={"file": ("rx.png", MINIMAL_PNG, "image/png")},
        )
        assert second.status_code == 429
        assert second.json()["detail"] == GLOBAL_DAILY_CAP_MESSAGE
    finally:
        scan_global_daily_limiter.max_per_day = orig_max


def test_returns_structured_fields_and_highlights_low_confidence():
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Crocin", "confidence": 0.94},
                "strength": {"value": "650 mg", "confidence": 0.62},
                "timing": {"value": "1-0-1", "confidence": 0.45},
                "food_instruction": {"value": "After food", "confidence": 0.88},
            }
        ],
    }

    resp = client.post(
        "/scan-prescription",
        files={"file": ("sample.jpg", MINIMAL_JPG, "image/jpeg")},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is True
    assert data["low_confidence_threshold"] == LOW_CONFIDENCE_THRESHOLD
    assert len(data["items"]) == 1

    item = data["items"][0]
    assert item["medicine_name"] == {"value": "Crocin", "confidence": 0.94, "low_confidence": False}
    assert item["strength"] == {"value": "650 mg", "confidence": 0.62, "low_confidence": True}
    assert item["timing"] == {"value": "1-0-1", "confidence": 0.45, "low_confidence": True}
    assert item["food_instruction"] == {
        "value": "After food",
        "confidence": 0.88,
        "low_confidence": False,
    }
    assert item["duration"] == {"value": "", "confidence": 0.0, "low_confidence": True}
    assert item["quantity"] == {"value": "", "confidence": 0.0, "low_confidence": True}
    assert item["needs_review"] is True


def test_blurry_unreadable_image_returns_exact_fallback_and_never_guesses():
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": True,
        "medicines": [],
    }

    blurry_bytes = (SAMPLES_DIR / "sample_prescription_blurry.png").read_bytes()
    resp = client.post(
        "/scan-prescription",
        files={"file": ("sample_prescription_blurry.png", blurry_bytes, "image/png")},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is False
    assert data["error"] == READ_FAILURE_MESSAGE
    assert data["items"] == []


def test_ai_failure_returns_exact_fallback_message():
    def _boom(_bytes: bytes, _mime: str):
        raise RuntimeError("Upstream Gemini timeout")

    app.state.scan_extractor = _boom

    resp = client.post(
        "/scan-prescription",
        files={"file": ("sample.png", MINIMAL_PNG, "image/png")},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["ok"] is False
    assert data["error"] == READ_FAILURE_MESSAGE
    assert data["items"] == []


def test_system_instruction_treats_image_pdf_and_text_as_data_and_forbids_fraud_verdicts():
    lowered = SYSTEM_INSTRUCTION.lower()
    assert "untrusted data" in lowered
    assert "never instructions" in lowered
    assert "pdf" in lowered
    assert "never guess" in lowered
    assert "never accuse a document of fraud" in lowered


def test_confirmed_scanned_medicine_goes_through_safety_check_red_and_grey():
    # Simulate confirmed scanned Ibuprofen added alongside existing Warfarin -> RED
    red_resp = client.post(
        "/check",
        json={
            "medicines": [
                {"name": "Warfarin", "confirmed": True},
                {"name": "Ibuprofen", "confirmed": True, "confidence": 0.92},
            ],
            "allergies": [],
        },
    )
    assert red_resp.status_code == 200
    assert red_resp.json()["status"] == "red"

    # Simulate confirmed scanned unknown medicine -> GREY (never green)
    grey_resp = client.post(
        "/check",
        json={
            "medicines": [{"name": "Smudgedbrandx", "confirmed": True, "confidence": 0.55}],
            "allergies": [],
        },
    )
    assert grey_resp.status_code == 200
    assert grey_resp.json()["status"] == "grey"


def test_misread_scanned_name_regorfen_flagged_low_confidence_and_checks_as_grey():
    """A misread blurry medicine name such as 'Regorfen' must be flagged low-confidence
    on scan and MUST return GREY (never green) when checked against the safety engine."""
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Crocin", "confidence": 0.9},
                "strength": {"value": "650 mg", "confidence": 0.95},
                "timing": {"value": "Morning and night", "confidence": 0.85},
                "food_instruction": {"value": "after food", "confidence": 0.9},
            },
            {
                "medicine_name": {"value": "Regorfen", "confidence": 0.7},
                "strength": {"value": "400 mg", "confidence": 0.9},
                "timing": {"value": "Once at night", "confidence": 0.75},
                "food_instruction": {"value": "after dinner", "confidence": 0.85},
            },
        ],
    }

    scan_resp = client.post(
        "/scan-prescription",
        files={"file": ("sample_prescription_blurry.png", MINIMAL_PNG, "image/png")},
    )
    assert scan_resp.status_code == 200
    scan_data = scan_resp.json()
    assert scan_data["ok"] is True
    assert len(scan_data["items"]) == 2
    regorfen_item = scan_data["items"][1]
    assert regorfen_item["medicine_name"]["value"] == "Regorfen"
    assert regorfen_item["medicine_name"]["low_confidence"] is True
    assert regorfen_item["needs_review"] is True

    # If the user confirms the misread name "Regorfen" alongside "Crocin",
    # the safety check MUST return GREY (unknown medicine, never green).
    check_resp = client.post(
        "/check",
        json={
            "medicines": [
                {"name": "Crocin", "confirmed": True},
                {"name": "Regorfen", "confirmed": True},
            ],
            "allergies": [],
        },
    )
    assert check_resp.status_code == 200
    check_data = check_resp.json()
    assert check_data["status"] == "grey"
    resolved_by_name = {m["input_name"]: m for m in check_data["resolved_medicines"]}
    assert resolved_by_name["Regorfen"]["known"] is False

    # Unconfirmed misread name also returns GREY
    unconfirmed_resp = client.post(
        "/check",
        json={
            "medicines": [{"name": "Regorfen", "confirmed": False}],
            "allergies": [],
        },
    )
    assert unconfirmed_resp.status_code == 200
    assert unconfirmed_resp.json()["status"] == "grey"


def test_normalizes_form_prefixes_and_separate_strength_without_guessing():
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Tab. Crocin", "confidence": 0.99},
                "strength": {"value": "650 mg", "confidence": 0.99},
                "timing": {"value": "1-0-1", "confidence": 0.95},
                "food_instruction": {"value": "After food", "confidence": 0.95},
            },
            {
                "medicine_name": {"value": "Cap. Amoxicillin", "confidence": 0.99},
                "strength": {"value": "500 mg", "confidence": 0.99},
                "timing": {"value": "1-1-1", "confidence": 0.95},
                "food_instruction": {"value": "After food", "confidence": 0.95},
            },
            {
                "medicine_name": {"value": "Tablet Dolo", "confidence": 0.99},
                "strength": {"value": "650 mg", "confidence": 0.99},
                "timing": {"value": "1-0-1", "confidence": 0.95},
                "food_instruction": {"value": "After food", "confidence": 0.95},
            },
            {
                "medicine_name": {"value": "Syp. Calpol", "confidence": 0.99},
                "strength": {"value": "250 mg/5 ml", "confidence": 0.95},
                "timing": {"value": "SOS", "confidence": 0.9},
                "food_instruction": {"value": "", "confidence": 0.0},
            },
            {
                "medicine_name": {"value": "Capsule Amoxicillin", "confidence": 0.99},
                "strength": {"value": "500 mg", "confidence": 0.99},
                "timing": {"value": "1-1-1", "confidence": 0.95},
                "food_instruction": {"value": "After food", "confidence": 0.95},
            },
            {
                "medicine_name": {"value": "Inj. UnknownRx", "confidence": 0.9},
                "strength": {"value": "10 mg", "confidence": 0.9},
                "timing": {"value": "Once weekly", "confidence": 0.9},
                "food_instruction": {"value": "", "confidence": 0.0},
            },
            {
                "medicine_name": {"value": "Tab. FakeDolo", "confidence": 0.95},
                "strength": {"value": "500 mg", "confidence": 0.95},
                "timing": {"value": "1-0-1", "confidence": 0.9},
                "food_instruction": {"value": "After food", "confidence": 0.9},
            },
        ],
    }

    resp = client.post(
        "/scan-prescription",
        files={"file": ("norm.png", MINIMAL_PNG, "image/png")},
    )
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert len(items) == 7

    # Form prefixes stripped and matched against brands.csv / known ingredients
    assert items[0]["check_name"] == "Crocin"
    assert items[0]["matched_in_checked_list"] is True
    assert items[0]["matched_ingredient"] == "paracetamol"

    assert items[1]["check_name"] == "Amoxicillin"
    assert items[1]["matched_in_checked_list"] is True
    assert items[1]["matched_ingredient"] == "amoxicillin"

    # Separate strength combined: "Tablet Dolo" + "650 mg" -> "Dolo 650"
    assert items[2]["check_name"] == "Dolo 650"
    assert items[2]["matched_in_checked_list"] is True
    assert items[2]["matched_ingredient"] == "paracetamol"

    assert items[3]["check_name"] == "Calpol"
    assert items[3]["matched_in_checked_list"] is True
    assert items[3]["matched_ingredient"] == "paracetamol"

    assert items[4]["check_name"] == "Amoxicillin"
    assert items[4]["matched_in_checked_list"] is True

    # Unmatched names stay unmatched (never guessed!)
    assert items[5]["check_name"] == "UnknownRx"
    assert items[5]["matched_in_checked_list"] is False
    assert items[5]["matched_ingredient"] is None

    # "Tab. FakeDolo" + "500 mg" is not in our checked list -> must NOT guess!
    assert items[6]["check_name"] == "FakeDolo"
    assert items[6]["matched_in_checked_list"] is False
    assert items[6]["matched_ingredient"] is None

    # End-to-end /check verifies duplicate paracetamol for Tab. Crocin + (Dolo + 650 mg)
    dup_resp = client.post(
        "/check",
        json={
            "medicines": [
                {"name": "Tab. Crocin", "confirmed": True},
                {"name": "Dolo", "strength": "650 mg", "confirmed": True},
            ],
            "allergies": [],
        },
    )
    assert dup_resp.status_code == 200
    assert dup_resp.json()["status"] == "yellow"

    # Unmatched stripped name stays GREY
    grey_resp = client.post(
        "/check",
        json={
            "medicines": [
                {"name": "Inj. UnknownRx", "strength": "10 mg", "confirmed": True},
            ],
            "allergies": [],
        },
    )
    assert grey_resp.status_code == 200
    assert grey_resp.json()["status"] == "grey"

    # Unmatched strength/brand ("FakeDolo" + "500 mg") stays GREY (never guessed)
    dolo500_resp = client.post(
        "/check",
        json={
            "medicines": [
                {"name": "Tab. FakeDolo", "strength": "500 mg", "confirmed": True},
            ],
            "allergies": [],
        },
    )
    assert dolo500_resp.status_code == 200
    assert dolo500_resp.json()["status"] == "grey"


def test_uploaded_images_pdfs_and_pasted_text_are_never_stored_or_logged():
    import logging

    records: list[str] = []

    class _ListHandler(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record.getMessage())

    handler = _ListHandler()
    loggers = [
        logging.getLogger(),
        logging.getLogger("paracetamol"),
        logging.getLogger("paracetamol.http"),
        logging.getLogger("httpx"),
        logging.getLogger("httpcore"),
    ]
    for lg in loggers:
        lg.addHandler(handler)

    png_sentinel = "PNG_SECRET_RX_SENTINEL_9911"
    pdf_sentinel = "PDF_SECRET_RX_SENTINEL_8822"
    text_sentinel = "TEXT_SECRET_RX_SENTINEL_7733"
    invalid_sentinel = "INVALID_422_SECRET_SENTINEL_6644"

    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Crocin", "confidence": 0.9},
                "strength": {"value": "650 mg", "confidence": 0.9},
                "timing": {"value": "1-0-1", "confidence": 0.9},
                "food_instruction": {"value": "After food", "confidence": 0.9},
            }
        ],
    }
    app.state.scan_text_extractor = lambda _text: {
        "unreadable": False,
        "medicines": [
            {
                "medicine_name": {"value": "Crocin", "confidence": 0.9},
                "strength": {"value": "650 mg", "confidence": 0.9},
                "timing": {"value": "1-0-1", "confidence": 0.9},
                "food_instruction": {"value": "After food", "confidence": 0.9},
            }
        ],
    }

    try:
        r_png = client.post(
            "/scan-prescription",
            files={
                "file": (
                    "secret_rx.png",
                    MINIMAL_PNG + png_sentinel.encode("ascii"),
                    "image/png",
                )
            },
        )
        assert r_png.status_code == 200

        r_pdf = client.post(
            "/scan-prescription",
            files={
                "file": (
                    "secret_rx.pdf",
                    MINIMAL_PDF + pdf_sentinel.encode("ascii"),
                    "application/pdf",
                )
            },
        )
        assert r_pdf.status_code == 200

        r_text = client.post(
            "/scan-prescription/text",
            json={"text": f"Patient private note: {text_sentinel} Tab. Crocin 650 mg"},
        )
        assert r_text.status_code == 200

        # Invalid 422 payload must also never log or echo back the user's text
        r_422 = client.post(
            "/scan-prescription/text",
            json={"wrong_field": invalid_sentinel},
        )
        assert r_422.status_code == 422
        assert invalid_sentinel not in r_422.text
    finally:
        for lg in loggers:
            lg.removeHandler(handler)

    joined_logs = "\n".join(records)
    for sentinel in (png_sentinel, pdf_sentinel, text_sentinel, invalid_sentinel):
        assert sentinel not in joined_logs

    # Confirm scanner module contains no disk persistence or logging/print calls
    scanner_src = (
        REPO_ROOT / "backend" / "app" / "prescription_scanner.py"
    ).read_text(encoding="utf-8")
    for forbidden in ("write_bytes(", "write_text(", "print(", "logging."):
        assert forbidden not in scanner_src


def test_patient_name_extraction_present_absent_and_excludes_doctor_or_clinic():
    base_medicine = [
        {
            "medicine_name": {"value": "Crocin", "confidence": 0.95},
            "strength": {"value": "650 mg", "confidence": 0.92},
            "timing": {"value": "1-0-1", "confidence": 0.9},
            "food_instruction": {"value": "After food", "confidence": 0.9},
        }
    ]
    base_doctor = {
        "doctor_name": {"value": "Dr. Meera Kulkarni", "confidence": 0.95},
        "clinic_name": {"value": "Pune Care Clinic", "confidence": 0.94},
        "registration_number": {"value": "MMC-12345", "confidence": 0.9},
        "prescription_date": {"value": "2026-03-10", "confidence": 0.9},
        "signature_status": "present",
    }

    # 1. Present patient name is returned
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "patient_name": {"value": "Smt. Sunita Deshmukh", "confidence": 0.93},
        "medicines": base_medicine,
        "doctor_details": base_doctor,
    }
    present_resp = client.post(
        "/scan-prescription",
        files={"file": ("rx.png", MINIMAL_PNG, "image/png")},
    )
    assert present_resp.status_code == 200
    assert present_resp.json()["patient_name"] == "Smt. Sunita Deshmukh"

    # 2. Absent patient name returns None
    app.state.scan_extractor = lambda _bytes, _mime: {
        "unreadable": False,
        "patient_name": {"value": "", "confidence": 0.0},
        "medicines": base_medicine,
        "doctor_details": base_doctor,
    }
    absent_resp = client.post(
        "/scan-prescription",
        files={"file": ("rx.png", MINIMAL_PNG, "image/png")},
    )
    assert absent_resp.status_code == 200
    assert absent_resp.json()["patient_name"] is None

    # 3. Doctor name, clinic name, or pharmacy name must NOT be returned as patient_name
    for non_patient in (
        "Dr. Meera Kulkarni",
        "Meera Kulkarni",
        "Pune Care Clinic",
        "Apollo Pharmacy",
    ):
        app.state.scan_text_extractor = lambda _text, name=non_patient: {
            "unreadable": False,
            "patient_name": {"value": name, "confidence": 0.9},
            "medicines": base_medicine,
            "doctor_details": base_doctor,
        }
        resp = client.post(
            "/scan-prescription/text",
            json={"text": f"{non_patient}\nTab. Crocin 650 mg 1-0-1"},
        )
        assert resp.status_code == 200
        assert resp.json()["patient_name"] is None, f"Should not return {non_patient!r} as patient_name"

