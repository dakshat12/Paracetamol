from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
import hmac
import json
import os
import re
from threading import Lock
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from pydantic import BaseModel, Field

DEFAULT_TIMEZONE = "Asia/Kolkata"
CATCH_UP_WINDOW_MINUTES = 5
SNOOZE_MINUTES = 10

_REMINDERS_SEGMENT_RE = re.compile(r"Reminders:\s*([^·]+)", re.IGNORECASE)
_DAYS_SEGMENT_RE = re.compile(r"Days:\s*([^·]+)", re.IGNORECASE)
_TIME_12H_RE = re.compile(r"^(\d{1,2}):(\d{2})\s*(AM|PM)$", re.IGNORECASE)
_TIME_24H_RE = re.compile(r"^(\d{1,2}):(\d{2})$")
_WEEKDAY_MAP = {
    "mon": 0,
    "tue": 1,
    "wed": 2,
    "thu": 3,
    "fri": 4,
    "sat": 5,
    "sun": 6,
}


IST_FALLBACK_TZ = timezone(timedelta(hours=5, minutes=30), name=DEFAULT_TIMEZONE)


def resolve_timezone(tz_name: str | None) -> Any:
    """Resolve an IANA timezone name, falling back to Asia/Kolkata (never UTC by mistake)."""
    candidate = (tz_name or "").strip() or DEFAULT_TIMEZONE
    try:
        return ZoneInfo(candidate)
    except ZoneInfoNotFoundError:
        try:
            return ZoneInfo(DEFAULT_TIMEZONE)
        except ZoneInfoNotFoundError:
            return IST_FALLBACK_TZ


def format_hhmm_12h(hhmm: str) -> str:
    match = _TIME_24H_RE.match((hhmm or "").strip())
    if not match:
        return hhmm
    h = int(match.group(1))
    m = int(match.group(2))
    suffix = "PM" if h >= 12 else "AM"
    h12 = 12 if h % 12 == 0 else h % 12
    return f"{h12}:{m:02d} {suffix}"


def _parse_clock_token_to_24h(token: str) -> str | None:
    cleaned = token.strip()
    m12 = _TIME_12H_RE.match(cleaned)
    if m12:
        h = int(m12.group(1))
        m = int(m12.group(2))
        period = m12.group(3).upper()
        if not (1 <= h <= 12 and 0 <= m <= 59):
            return None
        if period == "AM":
            h = 0 if h == 12 else h
        else:
            h = 12 if h == 12 else h + 12
        return f"{h:02d}:{m:02d}"
    m24 = _TIME_24H_RE.match(cleaned)
    if m24:
        h = int(m24.group(1))
        m = int(m24.group(2))
        if not (0 <= h <= 23 and 0 <= m <= 59):
            return None
        return f"{h:02d}:{m:02d}"
    return None


def extract_schedule_times_and_days(schedule_note: str) -> tuple[list[str], set[int] | None]:
    """Parse HH:MM dose times and optional weekday filter from a medicine's schedule_note."""
    raw = (schedule_note or "").strip()
    if not raw or re.search(r"\b(only when needed|as needed|sos|prn)\b", raw, re.IGNORECASE):
        return [], None

    rem_match = _REMINDERS_SEGMENT_RE.search(raw)
    if not rem_match:
        return [], None

    times: list[str] = []
    for token in rem_match.group(1).split(","):
        parsed = _parse_clock_token_to_24h(token)
        if parsed and parsed not in times:
            times.append(parsed)

    days_set: set[int] | None = None
    days_match = _DAYS_SEGMENT_RE.search(raw)
    if days_match:
        parsed_days: set[int] = set()
        for token in days_match.group(1).split(","):
            key = token.strip().lower()[:3]
            if key in _WEEKDAY_MAP:
                parsed_days.add(_WEEKDAY_MAP[key])
        if parsed_days:
            days_set = parsed_days

    return sorted(times), days_set


def is_hhmm_due_in_window(
    hhmm: str,
    now_local: datetime,
    catch_up_minutes: int = CATCH_UP_WINDOW_MINUTES,
) -> bool:
    """Return True if HH:MM in the user's local timezone is due now or within catch_up_minutes."""
    m24 = _TIME_24H_RE.match(hhmm)
    if not m24:
        return False
    sched_minutes = int(m24.group(1)) * 60 + int(m24.group(2))
    now_minutes = now_local.hour * 60 + now_local.minute
    diff = now_minutes - sched_minutes
    return 0 <= diff <= max(0, catch_up_minutes)


def build_push_notification_payload(
    *,
    medicine_names: list[str],
    time_hhmm: str,
    dose_id: str,
    hide_medicine_names: bool,
    is_snooze: bool = False,
) -> dict[str, Any]:
    """Build Web Push JSON payload respecting lock-screen privacy."""
    time_label = format_hhmm_12h(time_hhmm)
    if hide_medicine_names:
        title = f"Time for your {time_label} medicines"
        body = (
            "Your 10-minute snooze finished. Tap to open Today."
            if is_snooze
            else "Tap to view your scheduled medicines in Paracetamol."
        )
    else:
        joined = ", ".join(medicine_names) if medicine_names else "your medicine"
        title = f"Time for {joined}"
        body = (
            f"Snoozed reminder ({time_label}). Tap Taken or Snooze 10 min."
            if is_snooze
            else f"Scheduled for {time_label}. Tap Taken or Snooze 10 min."
        )

    return {
        "title": title,
        "body": body,
        "tag": f"paracetamol-dose-{dose_id}-{time_hhmm}",
        "url": "/app/today",
        "doseId": dose_id,
        "timeLabel": time_label,
        "actions": [
            {"action": "taken", "title": "Taken"},
            {"action": "snooze", "title": "Snooze 10 min"},
        ],
    }


class PushSubscriptionPayload(BaseModel):
    device_id: str = Field(min_length=1, max_length=128)
    endpoint: str = Field(min_length=8, max_length=2048)
    p256dh: str = Field(min_length=8, max_length=512)
    auth: str = Field(min_length=4, max_length=256)
    timezone: str = Field(default=DEFAULT_TIMEZONE, max_length=64)
    hide_medicine_names: bool = True
    enabled: bool = True
    user_agent: str = Field(default="", max_length=256)


class PushUnsubscribePayload(BaseModel):
    endpoint: str = Field(min_length=8, max_length=2048)


class PushTestPayload(BaseModel):
    endpoint: str | None = None
    hide_medicine_names: bool = True


class SnoozeRequestPayload(BaseModel):
    dose_id: str = Field(min_length=1, max_length=128)
    medicine_name: str = Field(default="Medicine", max_length=160)
    time_label: str = Field(default="", max_length=32)


@dataclass
class StoredSubscription:
    user_id: str
    device_id: str
    endpoint: str
    p256dh: str
    auth: str
    timezone: str = DEFAULT_TIMEZONE
    hide_medicine_names: bool = True
    enabled: bool = True
    user_agent: str = ""


@dataclass
class PushDispatchSummary:
    checked_subscriptions: int = 0
    sent: int = 0
    skipped_duplicate: int = 0
    failed: int = 0
    removed_expired: int = 0
    vapid_configured: bool = False
    warnings: list[str] = field(default_factory=list)


class InMemoryPushStore:
    """Thread-safe fallback store for local dev / tests when Supabase service key is absent."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._subs: dict[tuple[str, str], StoredSubscription] = {}
        self._sent_keys: set[str] = set()

    def upsert(self, sub: StoredSubscription) -> None:
        with self._lock:
            self._subs[(sub.user_id, sub.endpoint)] = sub

    def remove(self, user_id: str, endpoint: str) -> None:
        with self._lock:
            self._subs.pop((user_id, endpoint), None)

    def list_for_user(self, user_id: str) -> list[StoredSubscription]:
        with self._lock:
            return [s for s in self._subs.values() if s.user_id == user_id and s.enabled]

    def mark_sent_if_new(self, key: str) -> bool:
        with self._lock:
            if key in self._sent_keys:
                return False
            self._sent_keys.add(key)
            return True

    def clear(self) -> None:
        with self._lock:
            self._subs.clear()
            self._sent_keys.clear()


in_memory_push_store = InMemoryPushStore()


def get_vapid_config() -> tuple[str, str, str]:
    public_key = (os.environ.get("VAPID_PUBLIC_KEY") or "").strip()
    private_key = (os.environ.get("VAPID_PRIVATE_KEY") or "").strip()
    subject = (os.environ.get("VAPID_SUBJECT") or "mailto:support@paracetamol.app").strip()
    return public_key, private_key, subject


def is_vapid_configured() -> bool:
    pub, priv, _ = get_vapid_config()
    return bool(pub and priv)


def verify_cron_secret(header_value: str | None) -> bool:
    expected = (os.environ.get("CRON_SECRET") or "").strip()
    if not expected:
        return False
    provided = (header_value or "").strip()
    if provided.lower().startswith("bearer "):
        provided = provided[7:].strip()
    if not provided:
        return False
    return hmac.compare_digest(provided, expected)


def send_web_push(
    subscription: StoredSubscription,
    payload: dict[str, Any],
) -> tuple[bool, bool, str | None]:
    """Send a Web Push message using pywebpush.

    Returns (ok, is_gone_410, error_message).
    """
    _, private_key, subject = get_vapid_config()
    if not private_key:
        return False, False, "VAPID_PRIVATE_KEY is not configured on the backend."

    try:
        from pywebpush import WebPushException, webpush  # type: ignore[import-untyped]
    except ImportError:
        return False, False, "pywebpush is not installed on the backend."

    try:
        webpush(
            subscription_info={
                "endpoint": subscription.endpoint,
                "keys": {
                    "p256dh": subscription.p256dh,
                    "auth": subscription.auth,
                },
            },
            data=json.dumps(payload),
            vapid_private_key=private_key,
            vapid_claims={"sub": subject},
            ttl=300,
        )
        return True, False, None
    except WebPushException as exc:
        status_code = getattr(getattr(exc, "response", None), "status_code", None)
        if status_code in (404, 410):
            return False, True, "Push subscription expired."
        return False, False, f"Web push failed (HTTP {status_code or 'error'})."
    except Exception:
        return False, False, "Web push delivery failed."


def _supabase_service_headers() -> tuple[str, dict[str, str]] | None:
    url = (os.environ.get("SUPABASE_URL") or "").strip().rstrip("/")
    service_key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
    if not url or not service_key:
        return None
    return url, {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }


def dispatch_due_reminders(now_utc: datetime | None = None) -> PushDispatchSummary:
    """Evaluate due doses and snoozes in each user's local timezone and send Web Push."""
    summary = PushDispatchSummary(vapid_configured=is_vapid_configured())
    if not summary.vapid_configured:
        summary.warnings.append(
            "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set to send Web Push notifications."
        )
        return summary

    sb = _supabase_service_headers()
    if sb is None:
        summary.warnings.append(
            "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the scheduled reminder worker."
        )
        return summary

    sb_url, headers = sb
    now_dt = now_utc or datetime.now(timezone.utc)

    with httpx.Client(timeout=15.0) as client:
        subs_resp = client.get(
            f"{sb_url}/rest/v1/push_subscriptions",
            headers=headers,
            params={
                "select": "user_id,device_id,endpoint,p256dh,auth,timezone,hide_medicine_names,enabled",
                "enabled": "eq.true",
            },
        )
        if subs_resp.status_code != 200:
            summary.warnings.append(f"Could not read push_subscriptions (HTTP {subs_resp.status_code}).")
            return summary

        subs_rows = subs_resp.json()
        if not isinstance(subs_rows, list) or not subs_rows:
            return summary

        summary.checked_subscriptions = len(subs_rows)
        subs_by_user: dict[str, list[StoredSubscription]] = {}
        for row in subs_rows:
            uid = str(row.get("user_id") or "")
            if not uid:
                continue
            subs_by_user.setdefault(uid, []).append(
                StoredSubscription(
                    user_id=uid,
                    device_id=str(row.get("device_id") or ""),
                    endpoint=str(row.get("endpoint") or ""),
                    p256dh=str(row.get("p256dh") or ""),
                    auth=str(row.get("auth") or ""),
                    timezone=str(row.get("timezone") or DEFAULT_TIMEZONE),
                    hide_medicine_names=bool(row.get("hide_medicine_names", True)),
                    enabled=True,
                )
            )

        for user_id, user_subs in subs_by_user.items():
            user_tz = resolve_timezone(user_subs[0].timezone)
            now_local = now_dt.astimezone(user_tz)
            today_key = now_local.strftime("%Y-%m-%d")
            today_weekday = now_local.weekday()  # 0=Mon..6=Sun

            meds_resp = client.get(
                f"{sb_url}/rest/v1/medicines",
                headers=headers,
                params={
                    "select": "id,name,schedule_note",
                    "patient_user_id": f"eq.{user_id}",
                },
            )
            if meds_resp.status_code != 200:
                continue
            meds = meds_resp.json()
            if not isinstance(meds, list):
                continue

            # Fetch today's already-logged doses so we never remind for taken/skipped doses
            logs_resp = client.get(
                f"{sb_url}/rest/v1/dose_logs",
                headers=headers,
                params={
                    "select": "dose_id,status",
                    "patient_user_id": f"eq.{user_id}",
                    "date_key": f"eq.{today_key}",
                },
            )
            done_dose_ids: set[str] = set()
            if logs_resp.status_code == 200 and isinstance(logs_resp.json(), list):
                for log_row in logs_resp.json():
                    if log_row.get("status") in ("taken", "skipped"):
                        done_dose_ids.add(str(log_row.get("dose_id") or ""))

            # Group due medicines by HH:MM slot
            due_by_slot: dict[str, list[tuple[str, str]]] = {}
            for med in meds:
                med_id = str(med.get("id") or "")
                med_name = str(med.get("name") or "").strip()
                sched_note = str(med.get("schedule_note") or "")
                times, days_set = extract_schedule_times_and_days(sched_note)
                if not times:
                    continue
                if days_set is not None and today_weekday not in days_set:
                    continue
                for hhmm in times:
                    dose_id = med_id if len(times) == 1 else f"{med_id}__{hhmm}"
                    if dose_id in done_dose_ids:
                        continue
                    if is_hhmm_due_in_window(hhmm, now_local, CATCH_UP_WINDOW_MINUTES):
                        due_by_slot.setdefault(hhmm, []).append((dose_id, med_name))

            for hhmm, entries in due_by_slot.items():
                first_dose_id = entries[0][0]
                dose_key = f"slot:{hhmm}"
                # Idempotent insert into reminder_deliveries (unique constraint prevents duplicates)
                dedupe_headers = {**headers, "Prefer": "resolution=ignore-duplicates,return=representation"}
                dedupe_resp = client.post(
                    f"{sb_url}/rest/v1/reminder_deliveries",
                    headers=dedupe_headers,
                    json={
                        "user_id": user_id,
                        "dose_key": dose_key,
                        "scheduled_date": today_key,
                        "scheduled_time": hhmm,
                        "kind": "dose",
                    },
                )
                if dedupe_resp.status_code in (200, 201):
                    inserted = dedupe_resp.json()
                    if not inserted:
                        summary.skipped_duplicate += 1
                        continue
                else:
                    summary.skipped_duplicate += 1
                    continue

                med_names = [name for _, name in entries if name]
                for sub in user_subs:
                    payload = build_push_notification_payload(
                        medicine_names=med_names,
                        time_hhmm=hhmm,
                        dose_id=first_dose_id,
                        hide_medicine_names=sub.hide_medicine_names,
                        is_snooze=False,
                    )
                    ok, is_gone, _ = send_web_push(sub, payload)
                    if ok:
                        summary.sent += 1
                    else:
                        summary.failed += 1
                        if is_gone:
                            client.delete(
                                f"{sb_url}/rest/v1/push_subscriptions",
                                headers=headers,
                                params={"user_id": f"eq.{user_id}", "endpoint": f"eq.{sub.endpoint}"},
                            )
                            summary.removed_expired += 1

        # Also process due server-side snoozes (10 min)
        snooze_resp = client.get(
            f"{sb_url}/rest/v1/dose_snoozes",
            headers=headers,
            params={
                "select": "id,user_id,dose_id,medicine_name,time_label,snooze_until",
                "sent": "eq.false",
                "snooze_until": f"lte.{now_dt.isoformat()}",
            },
        )
        if snooze_resp.status_code == 200 and isinstance(snooze_resp.json(), list):
            for row in snooze_resp.json():
                snooze_id = str(row.get("id") or "")
                uid = str(row.get("user_id") or "")
                user_subs = subs_by_user.get(uid, [])
                if not user_subs:
                    continue
                user_tz = resolve_timezone(user_subs[0].timezone)
                now_local = now_dt.astimezone(user_tz)
                hhmm = now_local.strftime("%H:%M")

                # Mark snooze sent atomically first to prevent duplicate sends
                patch_resp = client.patch(
                    f"{sb_url}/rest/v1/dose_snoozes",
                    headers={**headers, "Prefer": "return=representation"},
                    params={"id": f"eq.{snooze_id}", "sent": "eq.false"},
                    json={"sent": True},
                )
                if patch_resp.status_code not in (200, 204) or not patch_resp.json():
                    summary.skipped_duplicate += 1
                    continue

                for sub in user_subs:
                    payload = build_push_notification_payload(
                        medicine_names=[str(row.get("medicine_name") or "Medicine")],
                        time_hhmm=hhmm,
                        dose_id=str(row.get("dose_id") or ""),
                        hide_medicine_names=sub.hide_medicine_names,
                        is_snooze=True,
                    )
                    ok, is_gone, _ = send_web_push(sub, payload)
                    if ok:
                        summary.sent += 1
                    else:
                        summary.failed += 1
                        if is_gone:
                            client.delete(
                                f"{sb_url}/rest/v1/push_subscriptions",
                                headers=headers,
                                params={"user_id": f"eq.{uid}", "endpoint": f"eq.{sub.endpoint}"},
                            )
                            summary.removed_expired += 1

    return summary
