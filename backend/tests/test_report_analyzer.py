from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

import pytest
from fastapi.testclient import TestClient

from app.main import (
    GLOBAL_DAILY_CAP_MESSAGE,
    app,
    report_global_daily_limiter,
    report_ip_rate_limiter,
    report_user_rate_limiter,
)
from app.prescription_scanner import JPEG_MAGIC, PDF_MAGIC, PNG_MAGIC
from app.report_analyzer import (
    MAX_CONDITIONS,
    MAX_EVIDENCE_CHARS,
    MAX_FINDINGS,
    MAX_NAME_CHARS,
    MAX_SUMMARY_CHARS,
    REPORT_MAX_UPLOAD_BYTES,
    sanitize_report_extraction,
)

client = TestClient(app)

TEST_JWT_SECRET = "unit-test-supabase-jwt-secret-key-123456"
MINIMAL_PDF = PDF_MAGIC + b"1.4\n% synthetic test pdf\n%%EOF\n"
MINIMAL_PNG = PNG_MAGIC + b"\x00\x00\x00\rIHDR" + b"\x00" * 32
MINIMAL_JPG = JPEG_MAGIC + b"\xe0\x00\x10JFIF" + b"\x00" * 32


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def make_hs256_jwt(
    sub: str = "user-123",
    exp_offset: int = 3600,
    role: str = "authenticated",
    secret: str = TEST_JWT_SECRET,
) -> str:
    header = _b64url(json.dumps({"alg": "HS256", "typ": "JWT"}).encode("utf-8"))
    payload = _b64url(
        json.dumps(
            {
                "sub": sub,
                "role": role,
                "exp": int(time.time()) + exp_offset,
            }
        ).encode("utf-8")
    )
    sig = hmac.new(
        secret.encode("utf-8"),
        f"{header}.{payload}".encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{header}.{payload}.{_b64url(sig)}"


@pytest.fixture(autouse=True)
def reset_report_state(monkeypatch: pytest.MonkeyPatch):
    report_ip_rate_limiter.reset()
    report_user_rate_limiter.reset()
    report_global_daily_limiter.reset()
    app.state.report_extractor = None
    app.state.report_jwt_verifier = None
    monkeypatch.setenv("SUPABASE_JWT_SECRET", TEST_JWT_SECRET)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    yield
    report_ip_rate_limiter.reset()
    report_user_rate_limiter.reset()
    report_global_daily_limiter.reset()
    app.state.report_extractor = None
    app.state.report_jwt_verifier = None


def test_auth_required_missing_expired_and_tampered_jwt():
    # Missing Authorization header -> 401
    resp = client.post(
        "/analyze-medical-report",
        files={"file": ("report.pdf", MINIMAL_PDF, "application/pdf")},
    )
    assert resp.status_code == 401

    # Expired JWT -> 401
    expired_token = make_hs256_jwt(exp_offset=-60)
    resp = client.post(
        "/analyze-medical-report",
        headers={"Authorization": f"Bearer {expired_token}"},
        files={"file": ("report.pdf", MINIMAL_PDF, "application/pdf")},
    )
    assert resp.status_code == 401

    # Wrong signature -> 401
    bad_sig_token = make_hs256_jwt(secret="wrong-secret")
    resp = client.post(
        "/analyze-medical-report",
        headers={"Authorization": f"Bearer {bad_sig_token}"},
        files={"file": ("report.pdf", MINIMAL_PDF, "application/pdf")},
    )
    assert resp.status_code == 401

    # Anon role token -> 401
    anon_token = make_hs256_jwt(role="anon")
    resp = client.post(
        "/analyze-medical-report",
        headers={"Authorization": f"Bearer {anon_token}"},
        files={"file": ("report.pdf", MINIMAL_PDF, "application/pdf")},
    )
    assert resp.status_code == 401


def test_bad_file_rejected_magic_bytes_and_size():
    token = make_hs256_jwt()
    headers = {"Authorization": f"Bearer {token}"}

    # Plain text disguised as PDF -> 415
    resp = client.post(
        "/analyze-medical-report",
        headers=headers,
        files={"file": ("fake.pdf", b"not a real pdf file", "application/pdf")},
    )
    assert resp.status_code == 415

    # MIME mismatch (PNG bytes declared as PDF) -> 415
    resp = client.post(
        "/analyze-medical-report",
        headers=headers,
        files={"file": ("mismatch.pdf", MINIMAL_PNG, "application/pdf")},
    )
    assert resp.status_code == 415

    # Oversized (> 10 MB) -> 413
    oversized = PDF_MAGIC + b"0" * (REPORT_MAX_UPLOAD_BYTES + 10)
    resp = client.post(
        "/analyze-medical-report",
        headers=headers,
        files={"file": ("big.pdf", oversized, "application/pdf")},
    )
    assert resp.status_code == 413


def test_schema_sanitization_limits_enums_and_dedup():
    raw = {
        "unreadable": False,
        "summary": "  " + ("A" * (MAX_SUMMARY_CHARS + 50)) + "\x00\x07",
        "findings": [
            {
                "name": "  HbA1c  " + ("x" * MAX_NAME_CHARS),
                "value": "7.4",
                "unit": "%",
                "reference_range": "4.0 - 5.6",
                "flag": "SUPER_INVALID_FLAG",
            },
            {
                "name": "   ",  # Blank name should be dropped
                "value": "10",
                "unit": "mg/dL",
                "reference_range": "",
                "flag": "high",
            },
        ]
        + [
            {
                "name": f"Test {i}",
                "value": "1",
                "unit": "u",
                "reference_range": "0-2",
                "flag": "normal",
            }
            for i in range(MAX_FINDINGS + 15)
        ],
        "suspected_conditions": [
            {
                "name": "Type 2 Diabetes",
                "confidence": 1.8,  # clamped to 1.0
                "evidence": "E" * (MAX_EVIDENCE_CHARS + 40),
            },
            {
                "name": "type 2 diabetes",  # case-insensitive duplicate should be dropped
                "confidence": 0.5,
                "evidence": "duplicate",
            },
            {
                "name": "Hypertension",
                "confidence": -0.4,  # clamped to 0.0
                "evidence": "BP 150/95",
            },
        ]
        + [
            {"name": f"Condition {i}", "confidence": 0.6, "evidence": "ev"}
            for i in range(MAX_CONDITIONS + 10)
        ],
    }

    sanitized = sanitize_report_extraction(raw)
    assert sanitized.ok is True
    assert len(sanitized.summary) == MAX_SUMMARY_CHARS
    assert "\x00" not in sanitized.summary
    assert len(sanitized.findings) <= MAX_FINDINGS
    assert sanitized.findings[0].flag == "unknown"
    assert len(sanitized.findings[0].name) <= MAX_NAME_CHARS
    assert len(sanitized.suspected_conditions) <= MAX_CONDITIONS
    assert sanitized.suspected_conditions[0].name == "Type 2 Diabetes"
    assert sanitized.suspected_conditions[0].confidence == 1.0
    assert len(sanitized.suspected_conditions[0].evidence) == MAX_EVIDENCE_CHARS
    assert sanitized.suspected_conditions[1].name == "Hypertension"
    assert sanitized.suspected_conditions[1].confidence == 0.0


def test_valid_jwt_and_valid_pdf_returns_sanitized_json():
    app.state.report_extractor = lambda _b, _m: {
        "unreadable": False,
        "summary": "Routine blood panel showing elevated HbA1c.",
        "findings": [
            {
                "name": "HbA1c",
                "value": "7.2",
                "unit": "%",
                "reference_range": "< 5.7",
                "flag": "high",
            }
        ],
        "suspected_conditions": [
            {
                "name": "Type 2 Diabetes",
                "confidence": 0.85,
                "evidence": "HbA1c 7.2% (above 6.5%)",
            }
        ],
    }

    token = make_hs256_jwt(sub="patient-abc")
    resp = client.post(
        "/analyze-medical-report",
        headers={"Authorization": f"Bearer {token}"},
        files={"file": ("lab.pdf", MINIMAL_PDF, "application/pdf")},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["summary"] == "Routine blood panel showing elevated HbA1c."
    assert len(body["findings"]) == 1
    assert body["findings"][0]["flag"] == "high"
    assert len(body["suspected_conditions"]) == 1
    assert body["suspected_conditions"][0]["name"] == "Type 2 Diabetes"


def test_global_daily_cap_enforced():
    app.state.report_extractor = lambda _b, _m: {
        "unreadable": False,
        "summary": "OK",
        "findings": [],
        "suspected_conditions": [],
    }
    original_max = report_global_daily_limiter.max_per_day
    report_global_daily_limiter.max_per_day = 1
    try:
        token = make_hs256_jwt(sub="patient-cap")
        headers = {"Authorization": f"Bearer {token}"}
        r1 = client.post(
            "/analyze-medical-report",
            headers=headers,
            files={"file": ("lab.jpg", MINIMAL_JPG, "image/jpeg")},
        )
        assert r1.status_code == 200

        r2 = client.post(
            "/analyze-medical-report",
            headers=headers,
            files={"file": ("lab.jpg", MINIMAL_JPG, "image/jpeg")},
        )
        assert r2.status_code == 429
        assert r2.json()["detail"] == GLOBAL_DAILY_CAP_MESSAGE
    finally:
        report_global_daily_limiter.max_per_day = original_max
