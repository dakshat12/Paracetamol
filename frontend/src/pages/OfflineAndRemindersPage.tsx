import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  BellOff,
  MessageCircle,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { PageHeaderBand } from '../components/layout/PageHeaderBand';
import { useDoseLogs } from '../context/DoseLogContext';
import {
  NOTIFICATION_PREF_STORAGE_KEY,
  OFFLINE_SNAPSHOT_UPDATED_EVENT,
  buildCaregiverMessage,
  buildOfflineSnapshot,
  buildSmsUrl,
  buildWhatsAppUrl,
  clearOfflineSnapshot,
  formatSnapshotTimestamp,
  getBrowserNotificationState,
  readOfflineSnapshot,
  saveOfflineSnapshot,
  type BrowserNotificationState,
  type OfflineSnapshot,
} from '../lib/remindersAndOffline';
import {
  REMINDER_DOCTOR_VISITS_KEY,
  REMINDER_SETTINGS_EVENT,
  REMINDER_SHOW_MED_NAMES_KEY,
} from '../lib/reminderScheduler';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_REMINDER_TIMEZONE,
  getFriendlyNotificationLabel,
  getFriendlyNotificationStatus,
  getSavedReminderTimezone,
  isIosSafariNotStandalone,
  saveReminderTimezone,
  showReliableSystemNotification,
  subscribeDeviceToWebPush,
  updatePushPreferences,
} from '../lib/pushNotifications';

const COMMON_TIMEZONES = [
  { value: 'Asia/Kolkata', label: 'India (IST · Asia/Kolkata)' },
  { value: 'Asia/Dubai', label: 'UAE (Asia/Dubai)' },
  { value: 'Asia/Singapore', label: 'Singapore (Asia/Singapore)' },
  { value: 'Europe/London', label: 'UK (Europe/London)' },
  { value: 'America/New_York', label: 'US Eastern (America/New_York)' },
  { value: 'America/Los_Angeles', label: 'US Pacific (America/Los_Angeles)' },
];

export function OfflineAndRemindersPage() {
  const { activeProfile, isSignedInMode } = useDemoFamily();
  const { user, session } = useAuth();
  const { todayDateKey, getTodayStatesForProfile } = useDoseLogs();
  const isDemo = !isSignedInMode;

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [notifState, setNotifState] = useState<BrowserNotificationState>(() =>
    getBrowserNotificationState(),
  );
  const [notifEnabled, setNotifEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(NOTIFICATION_PREF_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [showMedNamesInNotifs, setShowMedNamesInNotifs] = useState<boolean>(() => {
    try {
      return localStorage.getItem(REMINDER_SHOW_MED_NAMES_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [reminderTimezone, setReminderTimezone] = useState<string>(() =>
    getSavedReminderTimezone(),
  );
  const [doctorVisitReminders, setDoctorVisitReminders] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(REMINDER_DOCTOR_VISITS_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [notifFeedback, setNotifFeedback] = useState<string | null>(null);
  const iosNeedsHomeScreen = useMemo(() => isIosSafariNotStandalone(), []);
  const friendlyStatus = getFriendlyNotificationStatus();
  const friendlyStatusLabel = getFriendlyNotificationLabel(friendlyStatus);

  const notifyReminderSettingsChanged = () => {
    window.dispatchEvent(new Event(REMINDER_SETTINGS_EVENT));
  };

  const [caregiverPhone, setCaregiverPhone] = useState<string>(
    activeProfile.emergencyContactPhone || '',
  );
  const [snapshot, setSnapshot] = useState<OfflineSnapshot | null>(() => readOfflineSnapshot());

  useEffect(() => {
    setCaregiverPhone(activeProfile.emergencyContactPhone || '');
  }, [activeProfile.id, activeProfile.emergencyContactPhone]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onSnapshotUpdated = () => setSnapshot(readOfflineSnapshot());
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OFFLINE_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OFFLINE_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    };
  }, []);

  const todayStates = useMemo(
    () => getTodayStatesForProfile(activeProfile.id),
    [getTodayStatesForProfile, activeProfile.id],
  );

  // Refresh local snapshot display whenever profile/doses update while online
  useEffect(() => {
    if (!isOnline) {
      setSnapshot(readOfflineSnapshot());
      return;
    }
    const fresh = buildOfflineSnapshot({
      profile: activeProfile,
      todayDateKey,
      todayStates,
      isDemo,
    });
    saveOfflineSnapshot(fresh);
    setSnapshot(fresh);
  }, [isOnline, activeProfile, todayDateKey, todayStates, isDemo]);

  const missedDoses = useMemo(
    () =>
      todayStates
        .filter((s) => s.status === 'missed')
        .map((s) => ({
          medicineName: s.dose.medicineName,
          timeLabel: s.dose.timeLabel,
        })),
    [todayStates],
  );

  const nextPendingDose = useMemo(() => {
    const next = todayStates.find((s) => s.status === 'pending' || s.status === 'snoozed');
    if (!next) return null;
    return {
      medicineName: next.dose.medicineName,
      timeLabel: next.dose.timeLabel,
      foodInstruction: next.dose.foodInstruction,
    };
  }, [todayStates]);

  const prewrittenMessage = useMemo(
    () =>
      buildCaregiverMessage({
        patientName: activeProfile.fullName,
        isDemo,
        missedDoses,
        nextDose: nextPendingDose,
      }),
    [activeProfile.fullName, isDemo, missedDoses, nextPendingDose],
  );

  const whatsappHref = useMemo(
    () => buildWhatsAppUrl(caregiverPhone, prewrittenMessage),
    [caregiverPhone, prewrittenMessage],
  );

  const smsHref = useMemo(
    () => buildSmsUrl(caregiverPhone, prewrittenMessage),
    [caregiverPhone, prewrittenMessage],
  );

  const handleEnableNotifications = async () => {
    setNotifFeedback(null);
    if (iosNeedsHomeScreen) {
      setNotifFeedback(
        'On iPhone/iPad Safari, tap the Share button and choose "Add to Home Screen", then open Paracetamol from your Home Screen to enable push notifications.',
      );
      return;
    }
    if (typeof Notification === 'undefined') {
      setNotifState('unsupported');
      setNotifFeedback(
        'This browser does not support web notifications. In-app reminders and the Due now banner on Today still work automatically.',
      );
      return;
    }

    try {
      const permission = await Notification.requestPermission();
      setNotifState(permission);
      if (permission === 'granted') {
        try {
          localStorage.setItem(NOTIFICATION_PREF_STORAGE_KEY, 'true');
        } catch {
          // Ignore
        }
        setNotifEnabled(true);
        notifyReminderSettingsChanged();
        const pushRes = await subscribeDeviceToWebPush({
          userId: user?.id ?? null,
          accessToken: session?.access_token ?? null,
          hideMedicineNames: !showMedNamesInNotifs,
          timezone: reminderTimezone || DEFAULT_REMINDER_TIMEZONE,
        });
        setNotifFeedback(
          `${pushRes.message} Try "Send test notification" below to verify.`,
        );
      } else if (permission === 'denied') {
        setNotifEnabled(false);
        setNotifFeedback(
          'Notifications are Blocked in your browser settings. Your in-app Due now banner and Notification Center still work without permission.',
        );
      } else {
        setNotifFeedback('Permission was dismissed. No system notifications will be shown.');
      }
    } catch {
      setNotifFeedback('Could not request notification permission in this browser.');
    }
  };

  const handleDisableNotifications = () => {
    try {
      localStorage.setItem(NOTIFICATION_PREF_STORAGE_KEY, 'false');
    } catch {
      // Ignore
    }
    setNotifEnabled(false);
    notifyReminderSettingsChanged();
    void updatePushPreferences({
      userId: user?.id ?? null,
      hideMedicineNames: !showMedNamesInNotifs,
      timezone: reminderTimezone || DEFAULT_REMINDER_TIMEZONE,
      enabled: false,
    });
    setNotifFeedback('System notifications paused. In-app reminders on Today stay active.');
  };

  const handleToggleShowMedNames = () => {
    setShowMedNamesInNotifs((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(REMINDER_SHOW_MED_NAMES_KEY, String(next));
      } catch {
        // Ignore
      }
      notifyReminderSettingsChanged();
      void updatePushPreferences({
        userId: user?.id ?? null,
        hideMedicineNames: !next,
        timezone: reminderTimezone || DEFAULT_REMINDER_TIMEZONE,
        enabled: notifEnabled,
      });
      return next;
    });
  };

  const handleTimezoneChange = (nextTz: string) => {
    setReminderTimezone(nextTz);
    saveReminderTimezone(nextTz);
    void updatePushPreferences({
      userId: user?.id ?? null,
      hideMedicineNames: !showMedNamesInNotifs,
      timezone: nextTz,
      enabled: notifEnabled,
    });
  };

  const handleToggleDoctorVisitReminders = () => {
    setDoctorVisitReminders((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(REMINDER_DOCTOR_VISITS_KEY, String(next));
      } catch {
        // Ignore
      }
      notifyReminderSettingsChanged();
      return next;
    });
  };

  const handleSendTestNotification = async () => {
    setNotifFeedback(null);
    if (iosNeedsHomeScreen) {
      setNotifFeedback(
        'On iPhone Safari, add Paracetamol to your Home Screen first, then open it from there to test notifications.',
      );
      return;
    }
    if (typeof Notification === 'undefined') {
      setNotifFeedback('This browser does not support web notifications.');
      return;
    }
    if (Notification.permission !== 'granted') {
      setNotifFeedback('Tap "Enable dose notifications" first, then press Send test notification.');
      return;
    }
    const sampleMed = nextPendingDose?.medicineName || activeProfile.medicines[0]?.name || 'Dolo 650';
    const sampleTime = nextPendingDose?.timeLabel || '8:00 AM';
    const demoPrefix = isDemo ? '[Demo] ' : '';
    const title = showMedNamesInNotifs
      ? `${demoPrefix}Time for ${sampleMed}`
      : `${demoPrefix}Time for your ${sampleTime} medicines`;
    const body = showMedNamesInNotifs
      ? `${activeProfile.shortName}: Scheduled for ${sampleTime}. Tap Taken or Snooze 10 min.`
      : 'Open Paracetamol to view your scheduled medicines.';

    const res = await showReliableSystemNotification({
      title,
      body,
      tag: 'paracetamol-test-reminder',
      url: '/app/today',
      includeActions: true,
    });

    if (res.ok) {
      setNotifFeedback('Test notification sent! Check your device notification tray.');
    } else {
      setNotifFeedback(res.error || 'Could not display test notification.');
    }
  };

  const handleRefreshSnapshot = () => {
    const fresh = buildOfflineSnapshot({
      profile: activeProfile,
      todayDateKey,
      todayStates,
      isDemo,
    });
    saveOfflineSnapshot(fresh);
    setSnapshot(fresh);
  };

  const handleClearSnapshot = () => {
    clearOfflineSnapshot();
    setSnapshot(null);
    setNotifEnabled(false);
  };

  return (
    <div className="space-y-8">
      <PageHeaderBand>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className="type-display text-ink">Reminders and offline</h1>
            <p className="max-w-[54ch] type-body text-muted">
              Set browser reminders and save an offline copy.
            </p>
          </div>

          <span
            className={[
              'inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 type-caption font-bold',
              isOnline ? 'bg-safe-bg text-safe-fg' : 'bg-caution-bg text-caution-fg',
            ].join(' ')}
          >
            {isOnline ? (
              <>
                <Wifi className="h-4 w-4" aria-hidden="true" />
                <span>Online</span>
              </>
            ) : (
              <>
                <WifiOff className="h-4 w-4" aria-hidden="true" />
                <span>Offline</span>
              </>
            )}
          </span>
        </div>
      </PageHeaderBand>

      {/* ================================================================= */}
      {/* 1. Browser Notifications (plain explanation BEFORE asking)        */}
      {/* ================================================================= */}
      <section
        aria-labelledby="notifications-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 type-caption font-bold text-primary">
              <Bell className="h-4 w-4" aria-hidden="true" />
              <span>Dose notifications</span>
            </div>
            <span
              className={[
                'inline-flex items-center rounded-full px-3 py-1 type-caption font-bold',
                friendlyStatus === 'allowed'
                  ? 'bg-safe-bg text-safe-fg'
                  : friendlyStatus === 'blocked'
                    ? 'bg-danger-bg text-danger-fg'
                    : 'bg-caution-bg text-caution-fg',
              ].join(' ')}
            >
              Status: {friendlyStatusLabel}
            </span>
          </div>
          <h2 id="notifications-heading" className="type-heading text-ink">
            Gentle reminders when a dose is due
          </h2>
          <p className="max-w-[62ch] type-body text-ink">
            Before we ask your browser for permission: Paracetamol sends a gentle notification at
            your exact saved dose times with quick <strong>Taken</strong> and{' '}
            <strong>Snooze 10 min</strong> buttons. Even without browser push permission, your
            in-app <strong>Due now</strong> banner and Notification Center always show due doses.
          </p>

          {iosNeedsHomeScreen && (
            <div
              role="note"
              className="max-w-[62ch] rounded-[18px] border border-primary/35 bg-subtle p-4 space-y-1.5"
            >
              <p className="type-body font-bold text-ink">
                iPhone / iPad Safari: Add Paracetamol to your Home Screen first
              </p>
              <p className="type-caption text-ink">
                Apple Safari only allows web push notifications for Home Screen web apps. Tap the{' '}
                <strong>Share</strong> button at the bottom of Safari, choose{' '}
                <strong>Add to Home Screen</strong>, and open Paracetamol from your Home Screen to
                enable notifications.
              </p>
            </div>
          )}

          <p className="max-w-[62ch] rounded-[16px] border border-border-subtle bg-canvas p-4 type-caption text-muted">
            <strong>Backup option:</strong> You can also download the{' '}
            <Link to="/app/reports#calendar-export" className="font-bold text-primary underline">
              .ics calendar schedule
            </Link>{' '}
            for native phone calendar alarms.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {notifState === 'granted' && notifEnabled ? (
            <button
              type="button"
              onClick={handleDisableNotifications}
              className="inline-flex min-h-[52px] items-center gap-2 rounded-full border border-border-subtle bg-canvas px-5 type-body font-bold text-ink hover:bg-subtle"
            >
              <BellOff className="h-5 w-5" aria-hidden="true" />
              <span>Pause dose notifications</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleEnableNotifications()}
              disabled={notifState === 'unsupported'}
              className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
            >
              <Bell className="h-5 w-5" aria-hidden="true" />
              <span>Enable dose notifications</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleSendTestNotification()}
            className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-5 type-body font-bold text-ink hover:bg-subtle"
          >
            Send test notification
          </button>

          <span className="type-caption text-muted">
            Permission: <strong className="text-ink">{friendlyStatusLabel}</strong>
          </span>
        </div>

        {notifFeedback && (
          <p
            role="status"
            aria-live="polite"
            className="rounded-[16px] border border-border-subtle bg-subtle px-4 py-3 type-caption font-bold text-ink"
          >
            {notifFeedback}
          </p>
        )}

        <p className="max-w-[62ch] rounded-[16px] border border-border-subtle bg-canvas p-4 type-caption text-muted">
          Reminders work while Paracetamol is open on your phone. For appointments, also add them
          to your calendar so you get an alert even when the app is closed.
        </p>

        <div className="space-y-3 border-t border-border-subtle pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-border-subtle bg-canvas p-4">
            <div className="min-w-0 flex-1 space-y-0.5">
              <label htmlFor="reminder-timezone-select" className="block type-body font-bold text-ink">
                Reminder timezone
              </label>
              <p className="type-caption text-muted">
                Saved dose times (HH:MM) fire in this timezone — defaults to Asia/Kolkata (IST),
                never UTC.
              </p>
            </div>
            <select
              id="reminder-timezone-select"
              value={reminderTimezone}
              onChange={(e) => handleTimezoneChange(e.target.value)}
              className="min-h-[48px] rounded-[14px] border border-border-subtle bg-card px-3.5 type-caption font-bold text-ink"
            >
              {!COMMON_TIMEZONES.some((tz) => tz.value === reminderTimezone) && (
                <option value={reminderTimezone}>{reminderTimezone}</option>
              )}
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-border-subtle bg-canvas p-4">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="type-body font-bold text-ink">
                Hide medicine names on lock screen
              </p>
              <p className="type-caption text-muted">
                On by default for privacy. When on, notifications say &ldquo;Time for your 8:00 AM
                medicines&rdquo;.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={!showMedNamesInNotifs}
              onClick={handleToggleShowMedNames}
              className={[
                'inline-flex min-h-[48px] min-w-[84px] items-center justify-center rounded-full px-4 type-caption font-bold transition-colors',
                !showMedNamesInNotifs
                  ? 'bg-primary text-on-primary'
                  : 'border border-border-subtle bg-card text-ink',
              ].join(' ')}
            >
              {!showMedNamesInNotifs ? 'Hidden' : 'Shown'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-border-subtle bg-canvas p-4">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="type-body font-bold text-ink">
                Remind me before patient visits
              </p>
              <p className="type-caption text-muted">
                For doctors: alerts 15 minutes before each accepted clinic or online visit.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={doctorVisitReminders}
              onClick={handleToggleDoctorVisitReminders}
              className={[
                'inline-flex min-h-[48px] min-w-[84px] items-center justify-center rounded-full px-4 type-caption font-bold transition-colors',
                doctorVisitReminders
                  ? 'bg-primary text-on-primary'
                  : 'border border-border-subtle bg-card text-ink',
              ].join(' ')}
            >
              {doctorVisitReminders ? 'On' : 'Off'}
            </button>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* 2. Caregiver WhatsApp (wa.me) & SMS (sms:) links                  */}
      {/* ================================================================= */}
      <section
        aria-labelledby="caregiver-msg-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
      >
        <div>
          <h2 id="caregiver-msg-heading" className="type-heading text-ink">
            Message caregiver using your own app
          </h2>
          <p className="mt-1 max-w-[62ch] type-caption text-muted">
            Opens WhatsApp or your phone&apos;s SMS app with a ready-to-send message. Paracetamol
            does not use any third-party messaging service and sends nothing automatically.
          </p>
        </div>

        <div className="max-w-md space-y-1.5">
          <label htmlFor="caregiver-phone-input" className="block type-caption font-bold text-ink">
            Caregiver phone number
          </label>
          <input
            id="caregiver-phone-input"
            type="tel"
            value={caregiverPhone}
            onChange={(e) => setCaregiverPhone(e.target.value)}
            placeholder="+91 98220 00001"
            className="min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        </div>

        <div className="rounded-[18px] border border-border-subtle bg-canvas p-4 space-y-1">
          <p className="type-caption font-bold text-muted">Prewritten message preview</p>
          <p className="type-body text-ink">{prewrittenMessage}</p>
        </div>

        <div className="flex flex-wrap gap-3">
          <a
            href={whatsappHref}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            <MessageCircle className="h-5 w-5" aria-hidden="true" />
            <span>Open in WhatsApp</span>
          </a>

          <a
            href={smsHref}
            className="inline-flex min-h-[56px] items-center gap-2 rounded-full border border-border-subtle bg-canvas px-6 type-body font-bold text-ink no-underline hover:bg-subtle"
          >
            <MessageSquare className="h-5 w-5 text-primary" aria-hidden="true" />
            <span>Open in SMS</span>
          </a>
        </div>
      </section>

      {/* ================================================================= */}
      {/* 3. Offline Snapshot (Today's schedule + Emergency Health Card)    */}
      {/* ================================================================= */}
      <section
        aria-labelledby="offline-snapshot-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 id="offline-snapshot-heading" className="type-heading text-ink">
              Saved offline snapshot
            </h2>
            <p className="mt-1 type-caption font-bold text-primary">
              Last updated: {formatSnapshotTimestamp(snapshot?.updatedAt)}
            </p>
            <p className="mt-1 max-w-[62ch] type-caption text-muted">
              Only the app shell, today&apos;s schedule, and your emergency health card are kept on
              this device. Safety checks, Supabase calls, chatbot replies, and prescription scans
              are never cached. Signing out or deleting your data clears this snapshot immediately.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {isOnline && (
              <button
                type="button"
                onClick={handleRefreshSnapshot}
                className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Update now</span>
              </button>
            )}
            {snapshot && (
              <button
                type="button"
                onClick={handleClearSnapshot}
                className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg hover:opacity-90"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Clear snapshot</span>
              </button>
            )}
          </div>
        </div>

        {!snapshot ? (
          <p className="rounded-[18px] border border-border-subtle bg-canvas p-4 type-body text-muted">
            No offline snapshot is currently saved on this device.
          </p>
        ) : (
          <div className="grid gap-5 lg:grid-cols-2">
            {/* Saved today's schedule */}
            <div className="rounded-[22px] border border-border-subtle bg-canvas p-5 space-y-3">
              <h3 className="type-heading text-ink">
                Today&apos;s schedule ({snapshot.profile.shortName})
              </h3>
              {snapshot.todaySchedule.length === 0 ? (
                <p className="type-caption text-muted">No scheduled doses saved.</p>
              ) : (
                <ul className="space-y-2">
                  {snapshot.todaySchedule.map((item) => (
                    <li
                      key={item.id}
                      className="rounded-[14px] border border-border-subtle bg-card p-3 space-y-0.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="type-caption font-bold text-primary">
                          {item.timeLabel}
                        </span>
                        <span className="type-caption font-bold capitalize text-muted">
                          {item.status}
                        </span>
                      </div>
                      <p className="type-body font-bold text-ink">{item.medicineName}</p>
                      <p className="type-caption text-muted">{item.foodInstruction}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Saved emergency health card */}
            <div className="rounded-[22px] border border-danger-fg/30 bg-canvas p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 type-heading text-danger-fg">
                  <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                  <span>Emergency health card</span>
                </h3>
                <Link to="/app/card" className="type-caption font-bold text-primary underline">
                  Full card
                </Link>
              </div>

              <dl className="space-y-2 type-caption text-ink">
                <div>
                  <dt className="font-bold text-muted">Patient</dt>
                  <dd>
                    {snapshot.profile.fullName}
                    {snapshot.profile.bloodGroup ? ` · Blood ${snapshot.profile.bloodGroup}` : ''}
                    {snapshot.profile.weightKg ? ` · ${snapshot.profile.weightKg}` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-danger-fg">Allergies</dt>
                  <dd>
                    {snapshot.profile.allergies.length > 0
                      ? snapshot.profile.allergies.join(', ')
                      : 'None recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-muted">Conditions</dt>
                  <dd>
                    {snapshot.profile.conditions.length > 0
                      ? snapshot.profile.conditions.join(', ')
                      : 'None recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-muted">Medicines</dt>
                  <dd>
                    {snapshot.profile.currentMedicines.length > 0
                      ? snapshot.profile.currentMedicines.join('; ')
                      : 'None listed'}
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-muted">Emergency contact</dt>
                  <dd>
                    {snapshot.profile.emergencyContactName
                      ? `${snapshot.profile.emergencyContactName} (${snapshot.profile.emergencyContactRelation}) — ${snapshot.profile.emergencyContactPhone}`
                      : 'Not set'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
