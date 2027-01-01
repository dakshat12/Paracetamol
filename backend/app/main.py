from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict
from datetime import datetime, timezone
import ipaddress
import os
from threading import Lock
import time
from typing import Literal, Union

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.chatbot import (
    ChatRequest,
    ChatTurnResult,
    DailyCapLimiter,
    process_chat_turn,
    stream_chat_turn,
)
from app.engine import MedicineInputItem, PatientContext, SafetyRulesEngine
from app.evaluator import run_evaluation
from app.logging_config import configure_safe_logging
from app.medicine_info import (
    MedicineInfoRequest,
    MedicineInfoResponse,
    get_medicine_info,
)
from app.prescription_scanner import (
    MAX_UPLOAD_BYTES,
    ScanPrescriptionResponse,
    SlidingWindowRateLimiter,
    UploadValidationError,
    load_backend_env,
    scan_prescription_file,
    scan_prescription_text,
)
from app.report_analyzer import (
    REPORT_MAX_UPLOAD_BYTES,
    AnalyzeMedicalReportResponse,
    JwtAuthError,
    analyze_medical_report_file,
    verify_supabase_jwt,
)
from app.warning_signs import check_warning_signs
from app.push_notifications import (
    PushSubscriptionPayload,
    PushTestPayload,
    PushUnsubscribePayload,
    StoredSubscription,
    build_push_notification_payload,
    dispatch_due_reminders,
    get_vapid_config,
    in_memory_push_store,
    is_vapid_configured,
    send_web_push,
    verify_cron_secret,
)

load_backend_env()
http_logger = configure_safe_logging()

GLOBAL_DAILY_CAP_MESSAGE = "We are busy, please try again tomorrow"


class GlobalDailyCapLimiter:
    """In-memory UTC global daily cap shared across ALL users combined.

    Protects upstream Gemini API quota even if requests come from many IPs.
    Stores only an integer count for the current UTC date — never logs or stores payloads.
    """

    def __init__(self, max_per_day: int) -> None:
        self.max_per_day = max(0, int(max_per_day))
        self._day_key: str = ""
        self._count: int = 0
        self._lock = Lock()

    def check(self, day_key: str | None = None) -> bool:
        today = day_key or datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with self._lock:
            if self._day_key != today:
                self._day_key = today
                self._count = 0
            if self._count >= self.max_per_day:
                return False
            self._count += 1
            return True

    def reset(self) -> None:
        with self._lock:
            self._day_key = ""
            self._count = 0


class MedicineItemPayload(BaseModel):
    name: str
    confirmed: bool = True
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    strength: str = ""


class CheckRequest(BaseModel):
    medicines: list[Union[str, MedicineItemPayload]] = Field(default_factory=list)
    allergies: list[str] = Field(default_factory=list)
    age: int | None = Field(default=None, ge=0, le=130)
    is_minor: bool = False
    kidney_notes: str = ""
    liver_notes: str = ""
    conditions: list[str] = Field(default_factory=list)
    pregnant: bool | None = None
    breastfeeding: bool | None = None
    alcohol_use: bool | None = None


class ReasonResponse(BaseModel):
    type: Literal[
        "interaction",
        "duplicate",
        "allergy",
        "contraindication",
        "food_alcohol",
        "unknown",
        "unconfirmed",
        "empty",
    ]
    severity: Literal["red", "yellow", "grey"]
    title: str
    what: str
    why: str
    what_to_do: str
    medicines: list[str]
    source_link: str
    verified: bool
    is_example: bool = False
    severity_level: str = ""
    data_source: str = ""
    last_updated: str = ""


class FoodAlcoholCautionResponse(BaseModel):
    medicine: str
    ingredient: str
    trigger_type: Literal["food", "alcohol"]
    trigger_label: str
    severity: Literal["red", "yellow", "grey"]
    message: str
    what_to_do: str
    is_example: bool
    source_link: str
    verified: bool


class GenericAlternativeResponse(BaseModel):
    medicine: str
    generic_name: str
    note: str
    is_example: bool
    source_link: str
    verified: bool


class ResolvedMedicineResponse(BaseModel):
    input_name: str
    ingredient: str | None
    known: bool
    confirmed: bool
    ingredients: list[str] = Field(default_factory=list)
    check_status: Literal["checked", "partly_checked", "not_checked"] = "not_checked"
    status_message: str = ""
    data_source: str = ""
    last_updated: str = ""


class CheckResponse(BaseModel):
    status: Literal["red", "yellow", "green", "grey"]
    message: str
    reasons: list[ReasonResponse]
    resolved_medicines: list[ResolvedMedicineResponse]
    food_alcohol_cautions: list[FoodAlcoholCautionResponse] = Field(default_factory=list)
    generic_alternatives: list[GenericAlternativeResponse] = Field(default_factory=list)
    checked_count: int = 0
    partly_checked_count: int = 0
    not_checked_count: int = 0
    coverage_summary: str = ""


class ResolveMedicineRequest(BaseModel):
    name: str
    strength: str = ""
    allow_ai_fallback: bool = False


engine = SafetyRulesEngine()

scan_rate_limiter = SlidingWindowRateLimiter(
    max_requests=int(os.environ.get("SCAN_RATE_LIMIT_MAX", "10")),
    window_seconds=int(os.environ.get("SCAN_RATE_LIMIT_WINDOW_SECONDS", "60")),
)

chat_rate_limiter = SlidingWindowRateLimiter(
    max_requests=int(os.environ.get("CHAT_RATE_LIMIT_MAX", "15")),
    window_seconds=int(os.environ.get("CHAT_RATE_LIMIT_WINDOW_SECONDS", "60")),
)

chat_daily_limiter = DailyCapLimiter(
    max_per_day=int(os.environ.get("CHAT_DAILY_LIMIT", "50")),
)

medicine_info_rate_limiter = SlidingWindowRateLimiter(
    max_requests=int(os.environ.get("MEDICINE_INFO_RATE_LIMIT_MAX", "20")),
    window_seconds=int(os.environ.get("MEDICINE_INFO_RATE_LIMIT_WINDOW_SECONDS", "60")),
)

# Global daily caps across ALL users combined (protect Gemini quota from draining)
chat_global_daily_limiter = GlobalDailyCapLimiter(
    max_per_day=int(os.environ.get("CHAT_GLOBAL_DAILY_LIMIT", "500")),
)

scan_global_daily_limiter = GlobalDailyCapLimiter(
    max_per_day=int(os.environ.get("SCAN_GLOBAL_DAILY_LIMIT", "200")),
)

medicine_info_global_daily_limiter = GlobalDailyCapLimiter(
    max_per_day=int(os.environ.get("MEDICINE_INFO_GLOBAL_DAILY_LIMIT", "500")),
)

report_ip_rate_limiter = SlidingWindowRateLimiter(
    max_requests=int(os.environ.get("REPORT_RATE_LIMIT_MAX", "10")),
    window_seconds=int(os.environ.get("REPORT_RATE_LIMIT_WINDOW_SECONDS", "60")),
)

report_user_rate_limiter = SlidingWindowRateLimiter(
    max_requests=int(os.environ.get("REPORT_RATE_LIMIT_MAX", "10")),
    window_seconds=int(os.environ.get("REPORT_RATE_LIMIT_WINDOW_SECONDS", "60")),
)

report_global_daily_limiter = GlobalDailyCapLimiter(
    max_per_day=int(os.environ.get("REPORT_GLOBAL_DAILY_LIMIT", "200")),
)

DEFAULT_LOCALHOST_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"


def parse_cors_settings(
    env: Mapping[str, str] | None = None,
) -> tuple[list[str], str | None]:
    """Read allowed CORS origins from ALLOWED_ORIGINS and/or CORS_ALLOWED_ORIGINS
    (comma-separated) plus optional CORS_ALLOW_ORIGIN_REGEX.

    Rejects wildcard '*' because credentials are enabled. Always keeps localhost
    when ALLOWED_ORIGINS is used for team preview, or when neither variable is set.
    """
    source = os.environ if env is None else env
    raw_allowed = (source.get("ALLOWED_ORIGINS") or "").strip()
    raw_cors_allowed = (source.get("CORS_ALLOWED_ORIGINS") or "").strip()
    raw_regex = (source.get("CORS_ALLOW_ORIGIN_REGEX") or "").strip()

    origins: list[str] = []
    seen: set[str] = set()
    for raw_block in (raw_allowed, raw_cors_allowed):
        if not raw_block:
            continue
        for item in raw_block.split(","):
            cleaned = item.strip().rstrip("/")
            if not cleaned or cleaned == "*":
                continue
            if (cleaned.startswith("http://") or cleaned.startswith("https://")) and cleaned not in seen:
                seen.add(cleaned)
                origins.append(cleaned)

    origin_regex: str | None = raw_regex or None
    if not origins and not origin_regex:
        if _is_truthy_env(source.get("RENDER")):
            origins = ["https://paracetamol-teal.vercel.app"]
        origin_regex = DEFAULT_LOCALHOST_ORIGIN_REGEX
    elif raw_allowed and not raw_cors_allowed and not origin_regex:
        # Team preview ALLOWED_ORIGINS keeps localhost working alongside shared preview origins
        origin_regex = DEFAULT_LOCALHOST_ORIGIN_REGEX

    return origins, origin_regex


def _is_truthy_env(value: str | None) -> bool:
    return (value or "").strip().lower() in {"1", "true", "yes", "on"}


def _parse_valid_ip(raw: str | None) -> str | None:
    candidate = (raw or "").strip()
    if not candidate:
        return None
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def _is_loopback_peer(host: str | None) -> bool:
    if not host:
        return False
    try:
        return ipaddress.ip_address(host.strip()).is_loopback
    except ValueError:
        return host.strip().lower() == "localhost"


def get_client_ip(
    request: Request,
    env: Mapping[str, str] | None = None,
) -> str:
    """Resolve the real client IP for per-IP rate limiting behind Render or a local proxy.

    Trust rules:
      - If TRUST_PROXY_HEADERS is explicitly set, that controls proxy header trust.
      - Otherwise, trust proxy headers when running on Render (RENDER=true) OR when
        the immediate socket peer is a local loopback proxy (127.0.0.1 / ::1, e.g.
        Vite dev/preview proxy or local cloudflared tunnel).
      - Direct requests from non-loopback peers cannot spoof X-Forwarded-For unless
        TRUST_PROXY_HEADERS=true is explicitly enabled.

    When trusted:
      1. Prefer edge-overwritten single-IP headers (`True-Client-IP`, `CF-Connecting-IP`)
         so client-supplied `X-Forwarded-For` values cannot spoof the rate-limit key.
      2. Fall back to `X-Forwarded-For`, selecting the entry `TRUSTED_PROXY_HOPS`
         from the right (default 1) so prepended spoofed IPs are ignored.
    """
    source = os.environ if env is None else env
    peer_host = request.client.host if request.client and request.client.host else None
    raw_trust = source.get("TRUST_PROXY_HEADERS")
    if raw_trust is not None and raw_trust.strip() != "":
        trust_proxy = _is_truthy_env(raw_trust)
    else:
        trust_proxy = _is_truthy_env(source.get("RENDER")) or _is_loopback_peer(peer_host)

    if trust_proxy:
        for header_name in ("true-client-ip", "cf-connecting-ip"):
            edge_ip = _parse_valid_ip(request.headers.get(header_name))
            if edge_ip:
                return edge_ip

        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            valid_ips = [
                ip for part in xff.split(",") if (ip := _parse_valid_ip(part)) is not None
            ]
            if valid_ips:
                try:
                    hops = max(1, int((source.get("TRUSTED_PROXY_HOPS") or "1").strip()))
                except ValueError:
                    hops = 1
                idx = max(0, len(valid_ips) - hops)
                return valid_ips[idx]

    if peer_host:
        return peer_host
    return "unknown"


def configure_cors(
    target_app: FastAPI,
    env: Mapping[str, str] | None = None,
) -> tuple[list[str], str | None]:
    origins, origin_regex = parse_cors_settings(env)
    target_app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_origin_regex=origin_regex,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    return origins, origin_regex


app = FastAPI(
    title="Paracetamol Safety Engine",
    version="0.1.0",
    description="Deterministic CSV-backed medication safety rules engine.",
    debug=False,
)
app.state.scan_extractor = None
app.state.scan_text_extractor = None
app.state.chat_responder = None
app.state.doctor_search_fn = None
app.state.medicine_info_responder = None

configure_cors(app)


@app.middleware("http")
async def log_request_metadata_only(request: Request, call_next):
    """Log ONLY method, path (no query string), status code, and latency.
    Never logs headers, query params, request bodies, chat text, scan contents,
    API keys, or patient health data."""
    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = (time.perf_counter() - started) * 1000.0
    http_logger.info(
        "method=%s path=%s status=%s duration_ms=%.1f",
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
    )
    return response


@app.exception_handler(StarletteHTTPException)
async def sanitized_http_exception_handler(
    request: Request, exc: StarletteHTTPException
) -> JSONResponse:
    """Never expose stack traces or internal details in HTTPException responses."""
    headers = dict(exc.headers) if exc.headers else None
    if exc.status_code >= 500:
        http_logger.error(
            "http_server_error method=%s path=%s status=%s",
            request.method,
            request.url.path,
            exc.status_code,
        )
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": "An internal error occurred. Please try again later."},
            headers=headers,
        )

    raw_detail = exc.detail if isinstance(exc.detail, str) else ""
    if (
        not raw_detail
        or "traceback" in raw_detail.lower()
        or 'file "' in raw_detail.lower()
        or "\n" in raw_detail
    ):
        safe_detail = (
            "The requested resource was not found."
            if exc.status_code == 404
            else "The request could not be completed. Please try again."
        )
    else:
        safe_detail = raw_detail

    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": safe_detail},
        headers=headers,
    )


@app.exception_handler(RequestValidationError)
async def sanitized_validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """Return 422 field locations WITHOUT echoing back user input or internal traces."""
    safe_errors = [
        {
            "loc": [str(part) for part in err.get("loc", ())],
            "msg": "Invalid value",
        }
        for err in exc.errors()
    ]
    http_logger.warning(
        "validation_error method=%s path=%s fields=%d",
        request.method,
        request.url.path,
        len(safe_errors),
    )
    return JSONResponse(status_code=422, content={"detail": safe_errors})


@app.exception_handler(Exception)
async def sanitized_unhandled_exception_handler(
    request: Request, exc: Exception
) -> JSONResponse:
    """Never log or return tracebacks, chat text, scan bytes, API keys, or health data."""
    http_logger.error(
        "unhandled_error method=%s path=%s exc_type=%s",
        request.method,
        request.url.path,
        type(exc).__name__,
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "An internal error occurred. Please try again later."},
    )


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/evaluation")
def get_evaluation() -> dict[str, object]:
    report = run_evaluation(engine=engine)
    return {
        "total_cases": report.total_cases,
        "passed_cases": report.passed_cases,
        "failed_cases": report.failed_cases,
        "red_precision": report.red_precision,
        "red_recall": report.red_recall,
        "false_greens": report.false_greens,
        "unknown_grey_passed": report.unknown_grey_passed,
        "unknown_grey_total": report.unknown_grey_total,
        "avg_response_ms": report.avg_response_ms,
        "cases": [asdict(c) for c in report.cases],
    }


@app.post("/check", response_model=CheckResponse)
def check_medicines(payload: CheckRequest) -> CheckResponse:
    items: list[MedicineInputItem] = []
    for entry in payload.medicines:
        if isinstance(entry, str):
            items.append(MedicineInputItem(name=entry))
        else:
            items.append(
                MedicineInputItem(
                    name=entry.name,
                    confirmed=entry.confirmed,
                    confidence=entry.confidence,
                    strength=entry.strength,
                )
            )

    patient = PatientContext(
        age=payload.age,
        kidney_notes=payload.kidney_notes,
        liver_notes=payload.liver_notes,
        conditions=payload.conditions,
        pregnant=payload.pregnant,
        breastfeeding=payload.breastfeeding,
        alcohol_use=payload.alcohol_use,
    )
    result = engine.check(medicines=items, allergies=payload.allergies, patient=patient)
    return CheckResponse(
        status=result.status,
        message=result.message,
        reasons=[ReasonResponse(**asdict(r)) for r in result.reasons],
        resolved_medicines=[
            ResolvedMedicineResponse(**asdict(m)) for m in result.resolved_medicines
        ],
        food_alcohol_cautions=[
            FoodAlcoholCautionResponse(**asdict(c)) for c in result.food_alcohol_cautions
        ],
        generic_alternatives=[
            GenericAlternativeResponse(**asdict(g)) for g in result.generic_alternatives
        ],
        checked_count=result.checked_count,
        partly_checked_count=result.partly_checked_count,
        not_checked_count=result.not_checked_count,
        coverage_summary=result.coverage_summary,
    )


@app.post("/resolve-medicine")
def resolve_medicine(payload: ResolveMedicineRequest) -> dict[str, object]:
    return engine.resolve_medicine_with_suggestions(
        raw_name=payload.name,
        strength=payload.strength,
        allow_ai_fallback=payload.allow_ai_fallback,
    )


@app.get("/kb-stats")
def kb_stats() -> dict[str, object]:
    return engine.kb.get_stats()


@app.post("/medicine-info", response_model=MedicineInfoResponse)
def medicine_info(
    request: Request,
    payload: MedicineInfoRequest,
) -> MedicineInfoResponse:
    client_ip = get_client_ip(request)
    allowed, retry_after = medicine_info_rate_limiter.check(client_ip)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many medicine info requests right now. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_after)},
        )
    if not medicine_info_global_daily_limiter.check():
        raise HTTPException(
            status_code=429,
            detail=GLOBAL_DAILY_CAP_MESSAGE,
        )

    return get_medicine_info(
        payload=payload,
        responder=getattr(app.state, "medicine_info_responder", None),
    )


class ScanPrescriptionTextRequest(BaseModel):
    text: str


def _enforce_scan_limits(request: Request) -> None:
    rate_key = get_client_ip(request)
    auth_header = request.headers.get("authorization")
    if auth_header:
        jwt_verifier = getattr(app.state, "report_jwt_verifier", None) or verify_supabase_jwt
        try:
            user_id = jwt_verifier(auth_header)
            rate_key = f"user:{user_id}"
        except JwtAuthError as exc:
            if exc.status_code == 401:
                raise HTTPException(
                    status_code=401,
                    detail="Your sign-in session expired. Please sign in again.",
                ) from exc
            # If server-side JWT verification is not configured (5xx), fall back to IP rate limiting

    allowed, retry_after = scan_rate_limiter.check(rate_key)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many prescription scans. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_after)},
        )
    if not scan_global_daily_limiter.check():
        raise HTTPException(
            status_code=429,
            detail=GLOBAL_DAILY_CAP_MESSAGE,
        )


@app.post("/scan-prescription", response_model=ScanPrescriptionResponse)
async def scan_prescription(
    request: Request,
    file: UploadFile = File(...),
) -> ScanPrescriptionResponse:
    _enforce_scan_limits(request)

    # Read at most MAX_UPLOAD_BYTES + 1 byte in memory and close/unlink upload stream immediately
    try:
        file_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
    finally:
        await file.close()

    try:
        return scan_prescription_file(
            file_bytes=file_bytes,
            declared_content_type=file.content_type,
            extractor=getattr(app.state, "scan_extractor", None),
            engine=engine,
        )
    except UploadValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.post("/scan-prescription/text", response_model=ScanPrescriptionResponse)
def scan_prescription_pasted_text(
    request: Request,
    payload: ScanPrescriptionTextRequest,
) -> ScanPrescriptionResponse:
    _enforce_scan_limits(request)

    try:
        return scan_prescription_text(
            raw_text=payload.text,
            extractor=getattr(app.state, "scan_text_extractor", None),
            engine=engine,
        )
    except UploadValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.post("/analyze-medical-report", response_model=AnalyzeMedicalReportResponse)
async def analyze_medical_report(
    request: Request,
    file: UploadFile = File(...),
) -> AnalyzeMedicalReportResponse:
    # 1. Require a valid Supabase JWT (signature + expiry)
    jwt_verifier = getattr(app.state, "report_jwt_verifier", None) or verify_supabase_jwt
    try:
        user_id = jwt_verifier(request.headers.get("authorization"))
    except JwtAuthError as exc:
        try:
            await file.close()
        except Exception:
            pass
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    # 2. Enforce per-user, per-IP, and global daily rate limits
    allowed_user, retry_user = report_user_rate_limiter.check(user_id)
    if not allowed_user:
        await file.close()
        raise HTTPException(
            status_code=429,
            detail="Too many report analyses right now. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_user)},
        )

    client_ip = get_client_ip(request)
    allowed_ip, retry_ip = report_ip_rate_limiter.check(client_ip)
    if not allowed_ip:
        await file.close()
        raise HTTPException(
            status_code=429,
            detail="Too many report analyses right now. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_ip)},
        )

    if not report_global_daily_limiter.check():
        await file.close()
        raise HTTPException(
            status_code=429,
            detail=GLOBAL_DAILY_CAP_MESSAGE,
        )

    # 3. Read at most REPORT_MAX_UPLOAD_BYTES + 1 byte in memory and close upload stream immediately
    try:
        file_bytes = await file.read(REPORT_MAX_UPLOAD_BYTES + 1)
    finally:
        await file.close()

    try:
        return analyze_medical_report_file(
            file_bytes=file_bytes,
            declared_content_type=file.content_type,
            extractor=getattr(app.state, "report_extractor", None),
        )
    except UploadValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


def _enforce_chat_limits(request: Request, payload: ChatRequest) -> None:
    # Emergencies & self-harm warning signs never call Gemini and are never blocked
    # by the global Gemini daily quota cap.
    is_emergency_warning = check_warning_signs(payload.message, payload.language) is not None

    client_ip = get_client_ip(request)
    allowed, retry_after = chat_rate_limiter.check(client_ip)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many questions right now. Please wait a minute and try again.",
            headers={"Retry-After": str(retry_after)},
        )
    if not chat_daily_limiter.check(client_ip):
        raise HTTPException(
            status_code=429,
            detail="Daily question limit reached for today. Please try again tomorrow or speak with a doctor or pharmacist.",
        )
    if not is_emergency_warning and not chat_global_daily_limiter.check():
        raise HTTPException(
            status_code=429,
            detail=GLOBAL_DAILY_CAP_MESSAGE,
        )


@app.post("/chat", response_model=ChatTurnResult)
def health_chat(request: Request, payload: ChatRequest) -> ChatTurnResult:
    _enforce_chat_limits(request, payload)
    return process_chat_turn(
        payload=payload,
        engine=engine,
        responder=getattr(app.state, "chat_responder", None),
        doctor_search_fn=getattr(app.state, "doctor_search_fn", None),
    )


@app.post("/chat/stream")
def health_chat_stream(request: Request, payload: ChatRequest) -> StreamingResponse:
    _enforce_chat_limits(request, payload)
    result = process_chat_turn(
        payload=payload,
        engine=engine,
        responder=getattr(app.state, "chat_responder", None),
        doctor_search_fn=getattr(app.state, "doctor_search_fn", None),
    )
    return StreamingResponse(
        stream_chat_turn(result),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# =====================================================================
# Web Push & Scheduled Dose Reminders
# =====================================================================


@app.get("/push/vapid-public-key")
def push_vapid_public_key() -> dict[str, object]:
    public_key, _, _ = get_vapid_config()
    return {
        "configured": is_vapid_configured(),
        "public_key": public_key or None,
    }


@app.post("/push/subscribe")
def push_subscribe(request: Request, payload: PushSubscriptionPayload) -> dict[str, object]:
    jwt_verifier = getattr(app.state, "report_jwt_verifier", None) or verify_supabase_jwt
    user_id = "guest"
    auth_header = request.headers.get("authorization")
    if auth_header:
        try:
            user_id = jwt_verifier(auth_header)
        except JwtAuthError as exc:
            if exc.status_code == 401:
                raise HTTPException(
                    status_code=401,
                    detail="Your sign-in session expired. Please sign in again.",
                ) from exc

    in_memory_push_store.upsert(
        StoredSubscription(
            user_id=user_id,
            device_id=payload.device_id,
            endpoint=payload.endpoint,
            p256dh=payload.p256dh,
            auth=payload.auth,
            timezone=payload.timezone,
            hide_medicine_names=payload.hide_medicine_names,
            enabled=payload.enabled,
            user_agent=payload.user_agent,
        )
    )
    return {"ok": True, "vapid_configured": is_vapid_configured()}


@app.post("/push/unsubscribe")
def push_unsubscribe(request: Request, payload: PushUnsubscribePayload) -> dict[str, object]:
    jwt_verifier = getattr(app.state, "report_jwt_verifier", None) or verify_supabase_jwt
    user_id = "guest"
    auth_header = request.headers.get("authorization")
    if auth_header:
        try:
            user_id = jwt_verifier(auth_header)
        except JwtAuthError:
            pass
    in_memory_push_store.remove(user_id, payload.endpoint)
    return {"ok": True}


@app.post("/push/test")
def push_send_test(request: Request, payload: PushTestPayload) -> dict[str, object]:
    if not is_vapid_configured():
        return {
            "ok": False,
            "vapid_configured": False,
            "detail": "Server Web Push VAPID keys are not configured yet. Using local browser notification fallback.",
        }

    jwt_verifier = getattr(app.state, "report_jwt_verifier", None) or verify_supabase_jwt
    user_id = "guest"
    auth_header = request.headers.get("authorization")
    if auth_header:
        try:
            user_id = jwt_verifier(auth_header)
        except JwtAuthError as exc:
            if exc.status_code == 401:
                raise HTTPException(status_code=401, detail="Session expired.") from exc

    subs = in_memory_push_store.list_for_user(user_id)
    if payload.endpoint:
        subs = [s for s in subs if s.endpoint == payload.endpoint] or subs
    if not subs:
        return {
            "ok": False,
            "vapid_configured": True,
            "detail": "No active push subscription found on the server for this device yet.",
        }

    test_msg = build_push_notification_payload(
        medicine_names=["Test reminder"],
        time_hhmm="08:00",
        dose_id="test-dose",
        hide_medicine_names=payload.hide_medicine_names,
    )
    ok, _, err = send_web_push(subs[0], test_msg)
    return {"ok": ok, "vapid_configured": True, "detail": err or "Test push sent."}


@app.post("/reminders/send-due")
def send_due_reminders(request: Request) -> dict[str, object]:
    """Secured cron endpoint called every minute by an external cron job."""
    cron_header = request.headers.get("x-cron-secret") or request.headers.get("authorization")
    if not verify_cron_secret(cron_header):
        raise HTTPException(status_code=401, detail="Unauthorized cron request.")

    summary = dispatch_due_reminders()
    return {
        "ok": True,
        "checked_subscriptions": summary.checked_subscriptions,
        "sent": summary.sent,
        "skipped_duplicate": summary.skipped_duplicate,
        "failed": summary.failed,
        "removed_expired": summary.removed_expired,
        "vapid_configured": summary.vapid_configured,
        "warnings": summary.warnings,
    }
