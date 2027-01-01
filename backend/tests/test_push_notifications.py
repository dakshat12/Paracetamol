from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.main import app
from app.push_notifications import (
    DEFAULT_TIMEZONE,
    build_push_notification_payload,
    extract_schedule_times_and_days,
    is_hhmm_due_in_window,
    resolve_timezone,
    verify_cron_secret,
)


def test_resolve_timezone_defaults_to_asia_kolkata_not_utc():
    tz_default = resolve_timezone(None)
    assert tz_default.utcoffset(datetime(2026, 6, 15)) == resolve_timezone("Asia/Kolkata").utcoffset(datetime(2026, 6, 15))
    assert tz_default.utcoffset(datetime(2026, 6, 15)).total_seconds() == 5.5 * 3600
    tz_invalid = resolve_timezone("Invalid/Timezone")
    assert tz_invalid.utcoffset(datetime(2026, 6, 15)).total_seconds() == 5.5 * 3600


def test_ist_due_window_fires_at_local_time_not_utc():
    # 02:30 UTC == 08:00 IST (Asia/Kolkata, UTC+05:30)
    ist_tz = resolve_timezone("Asia/Kolkata")
    utc_dt = datetime(2026, 6, 15, 2, 30, 0, tzinfo=timezone.utc)
    ist_dt = utc_dt.astimezone(ist_tz)
    assert is_hhmm_due_in_window("08:00", ist_dt) is True
    # 02:30 UTC must NOT trigger an 08:00 dose if mistakenly evaluated in UTC
    assert is_hhmm_due_in_window("08:00", utc_dt) is False
    # Catch-up window (4 minutes late after brief restart) still fires
    ist_late = datetime(2026, 6, 15, 8, 4, 0, tzinfo=ist_tz)
    assert is_hhmm_due_in_window("08:00", ist_late, catch_up_minutes=5) is True
    # 10 minutes late is outside the 5-minute catch-up window
    ist_too_late = datetime(2026, 6, 15, 8, 10, 0, tzinfo=ist_tz)
    assert is_hhmm_due_in_window("08:00", ist_too_late, catch_up_minutes=5) is False


def test_extract_schedule_times_and_days():
    times, days = extract_schedule_times_and_days(
        "Reminders: 8:00 AM, 8:00 PM · After food · Days: Mon, Wed, Fri"
    )
    assert times == ["08:00", "20:00"]
    assert days == {0, 2, 4}

    as_needed_times, _ = extract_schedule_times_and_days("Only when needed · After food")
    assert as_needed_times == []


def test_lock_screen_privacy_payload_hides_medicine_names_by_default():
    hidden = build_push_notification_payload(
        medicine_names=["Metformin 500 mg", "Amlodipine 5 mg"],
        time_hhmm="08:00",
        dose_id="dose-1",
        hide_medicine_names=True,
    )
    assert hidden["title"] == "Time for your 8:00 AM medicines"
    assert "Metformin" not in hidden["title"]
    assert "Metformin" not in hidden["body"]
    assert hidden["url"] == "/app/today"
    assert [a["action"] for a in hidden["actions"]] == ["taken", "snooze"]
    assert [a["title"] for a in hidden["actions"]] == ["Taken", "Snooze 10 min"]

    shown = build_push_notification_payload(
        medicine_names=["Dolo 650"],
        time_hhmm="20:00",
        dose_id="dose-2",
        hide_medicine_names=False,
    )
    assert "Dolo 650" in shown["title"]


def test_push_endpoints_and_cron_secret(monkeypatch):
    monkeypatch.setenv("CRON_SECRET", "super-secret-cron-token")
    assert verify_cron_secret("Bearer super-secret-cron-token") is True
    assert verify_cron_secret("super-secret-cron-token") is True
    assert verify_cron_secret("wrong") is False

    client = TestClient(app)
    res_unauth = client.post("/reminders/send-due")
    assert res_unauth.status_code == 401

    res_auth = client.post(
        "/reminders/send-due",
        headers={"X-Cron-Secret": "super-secret-cron-token"},
    )
    assert res_auth.status_code == 200
    assert res_auth.json()["ok"] is True

    vapid = client.get("/push/vapid-public-key")
    assert vapid.status_code == 200
    assert "configured" in vapid.json()
