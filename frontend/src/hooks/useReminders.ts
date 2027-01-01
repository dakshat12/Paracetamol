import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useDoseLogs } from '../context/DoseLogContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { supabase } from '../lib/supabase';
import { NOTIFICATION_PREF_STORAGE_KEY } from '../lib/remindersAndOffline';
import { getDemoDoctorAppointmentsSnapshot } from '../components/doctors/DoctorAppointmentsSection';
import {
  createWebReminderDelivery,
  getDueReminders,
  markRemindersFired,
  readFiredReminders,
  REMINDER_DOCTOR_VISITS_KEY,
  REMINDER_SETTINGS_EVENT,
  REMINDER_SHOW_MED_NAMES_KEY,
  type DueReminder,
  type ReminderDelivery,
  type ReminderSettings,
  type ScheduledAppointmentInput,
  type ScheduledDoseInput,
} from '../lib/reminderScheduler';

export interface NotificationCenterEntry {
  id: string;
  title: string;
  body: string;
  timeLabel: string;
  doseId?: string;
  status: 'due' | 'snoozed' | 'info';
  read: boolean;
  createdAtMs: number;
}

function readReminderSettings(): ReminderSettings {
  try {
    const enabled = localStorage.getItem(NOTIFICATION_PREF_STORAGE_KEY) === 'true';
    const showMedicineNamesInNotifications =
      localStorage.getItem(REMINDER_SHOW_MED_NAMES_KEY) === 'true';
    const doctorPref = localStorage.getItem(REMINDER_DOCTOR_VISITS_KEY);
    const doctorVisitReminders = doctorPref === null ? true : doctorPref === 'true';
    return {
      enabled,
      showMedicineNamesInNotifications,
      doctorVisitReminders,
    };
  } catch {
    return {
      enabled: false,
      showMedicineNamesInNotifications: false,
      doctorVisitReminders: true,
    };
  }
}

function getTodayMidnightMs(dateKey: string): number {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).getTime();
}

export function useReminders(customDelivery?: ReminderDelivery) {
  const { user, role, isDoctorDemo } = useAuth();
  const userId = user?.id ?? null;
  const { activeProfile } = useDemoFamily();
  const { doses, appMinutes, todayDateKey, getTodayStatesForProfile, logDoseAction } = useDoseLogs();
  const { announce } = useAppSettings();

  const [settings, setSettings] = useState<ReminderSettings>(readReminderSettings);
  const [appointments, setAppointments] = useState<ScheduledAppointmentInput[]>([]);
  const [activeReminders, setActiveReminders] = useState<DueReminder[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());

  // Refresh settings when user toggles them in OfflineAndRemindersPage or another tab
  useEffect(() => {
    const syncSettings = () => setSettings(readReminderSettings());
    window.addEventListener(REMINDER_SETTINGS_EVENT, syncSettings);
    window.addEventListener('storage', syncSettings);
    return () => {
      window.removeEventListener(REMINDER_SETTINGS_EVENT, syncSettings);
      window.removeEventListener('storage', syncSettings);
    };
  }, []);

  // Load appointments for the active role (demo or signed-in) when reminders are enabled
  useEffect(() => {
    if (!settings.enabled) {
      setAppointments([]);
      return;
    }

    if (isDoctorDemo) {
      const demoAppts = getDemoDoctorAppointmentsSnapshot().map<ScheduledAppointmentInput>((a) => ({
        id: a.id,
        visitType: a.visit_type,
        status: a.status,
        slotStartIso: a.slot_start,
        otherPartyName: a.patientName,
        joinUrl: a.jitsi_meeting_url,
      }));
      setAppointments(demoAppts);
      return;
    }

    if (!userId || !supabase) {
      setAppointments([]);
      return;
    }

    let cancelled = false;
    const isDoctor = role === 'doctor';
    const column = isDoctor ? 'doctor_user_id' : 'patient_user_id';
    const nowIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();

    void supabase
      .from('appointments')
      .select('id, visit_type, status, slot_start, jitsi_meeting_url')
      .eq(column, userId)
      .in('status', isDoctor ? ['accepted'] : ['accepted', 'pending'])
      .gte('slot_start', nowIso)
      .order('slot_start', { ascending: true })
      .limit(20)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setAppointments(
          data.map((row) => ({
            id: String(row.id),
            visitType: (row.visit_type as ScheduledAppointmentInput['visitType']) || 'clinic',
            status: String(row.status),
            slotStartIso: String(row.slot_start),
            otherPartyName: isDoctor ? 'Patient' : 'Doctor',
            joinUrl: (row.jitsi_meeting_url as string | null) ?? null,
          })),
        );
      });

    return () => {
      cancelled = true;
    };
  }, [settings.enabled, isDoctorDemo, userId, role]);

  const todayStates = useMemo(
    () => (role === 'doctor' ? [] : getTodayStatesForProfile(activeProfile.id)),
    [role, getTodayStatesForProfile, activeProfile.id],
  );

  const scheduledDoses = useMemo<ScheduledDoseInput[]>(() => {
    if (role === 'doctor') return [];
    const midnightMs = getTodayMidnightMs(todayDateKey);
    return todayStates.map((state) => {
      const snoozedAtMs =
        state.status === 'snoozed' && state.log?.timestamp
          ? new Date(state.log.timestamp).getTime()
          : null;
      return {
        id: state.dose.id,
        profileId: state.dose.profileId,
        medicineName: state.dose.medicineName,
        timeLabel: state.dose.timeLabel,
        scheduledAtMs: midnightMs + state.dose.scheduledMinutes * 60_000,
        status: state.status,
        snoozedAtMs: Number.isFinite(snoozedAtMs) ? snoozedAtMs : null,
      };
    });
  }, [role, todayDateKey, todayStates]);

  // Always-on in-app fallback: doses currently due (within 2h window) regardless of push permission
  const dueNowItems = useMemo<NotificationCenterEntry[]>(() => {
    if (role === 'doctor') return [];
    const entries: NotificationCenterEntry[] = [];
    for (const state of todayStates) {
      if (state.status !== 'pending' && state.status !== 'snoozed') continue;
      const diff = appMinutes - state.dose.scheduledMinutes;
      if (diff >= 0 && diff < 120) {
        const entryId = `due:${todayDateKey}:${state.dose.id}`;
        entries.push({
          id: entryId,
          title: state.status === 'snoozed' ? 'Snoozed dose due' : 'Dose due now',
          body: `${state.dose.medicineName} (${state.dose.timeLabel})`,
          timeLabel: state.dose.timeLabel,
          doseId: state.dose.id,
          status: state.status === 'snoozed' ? 'snoozed' : 'due',
          read: readIds.has(entryId),
          createdAtMs: Date.now(),
        });
      }
    }
    return entries;
  }, [role, todayStates, appMinutes, todayDateKey, readIds]);

  const notificationCenterItems = useMemo<NotificationCenterEntry[]>(() => {
    const byId = new Map<string, NotificationCenterEntry>();
    for (const item of dueNowItems) {
      byId.set(item.id, item);
    }
    for (const rem of activeReminders) {
      if (rem.doseId && dueNowItems.some((d) => d.doseId === rem.doseId)) continue;
      byId.set(rem.id, {
        id: rem.id,
        title: rem.title,
        body: rem.inAppBody,
        timeLabel: new Date(rem.scheduledForMs).toLocaleTimeString([], {
          hour: 'numeric',
          minute: '2-digit',
        }),
        doseId: rem.doseId,
        status: rem.type === 'dose_snooze' ? 'snoozed' : 'due',
        read: readIds.has(rem.id),
        createdAtMs: rem.scheduledForMs,
      });
    }
    return Array.from(byId.values());
  }, [dueNowItems, activeReminders, readIds]);

  const unreadCount = useMemo(
    () => notificationCenterItems.filter((item) => !item.read).length,
    [notificationCenterItems],
  );

  const markAllRead = useCallback(() => {
    setReadIds((prev) => {
      const next = new Set(prev);
      for (const item of notificationCenterItems) {
        next.add(item.id);
      }
      return next;
    });
  }, [notificationCenterItems]);

  const deliveryRef = useRef<ReminderDelivery>(
    customDelivery ??
      createWebReminderDelivery((reminder) => {
        setActiveReminders((prev) =>
          prev.some((r) => r.id === reminder.id) ? prev : [...prev, reminder],
        );
      }),
  );

  useEffect(() => {
    if (customDelivery) {
      deliveryRef.current = customDelivery;
    }
  }, [customDelivery]);

  const checkDueReminders = useCallback(() => {
    if (!settings.enabled) return;
    const nowMs = Date.now();
    const firedMap = readFiredReminders(nowMs);
    const due = getDueReminders({
      doses: scheduledDoses,
      appointments,
      role: role === 'doctor' ? 'doctor' : 'patient',
      settings,
      nowMs,
      firedIds: firedMap,
    });

    if (due.length === 0) return;

    markRemindersFired(
      due.map((r) => r.id),
      nowMs,
    );
    for (const reminder of due) {
      void deliveryRef.current.deliver(reminder);
    }
  }, [settings, scheduledDoses, appointments, role]);

  // Poll every 30s and catch up on visibilitychange — only while browser notifications are enabled
  useEffect(() => {
    if (!settings.enabled) return;

    checkDueReminders();
    const intervalId = window.setInterval(checkDueReminders, 30_000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkDueReminders();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [settings.enabled, checkDueReminders]);

  const dismissReminder = useCallback((reminderId: string) => {
    setActiveReminders((prev) => prev.filter((r) => r.id !== reminderId));
  }, []);

  const scheduleServerSnooze = useCallback(
    (doseId: string, medicineName: string, timeLabel: string) => {
      if (!supabase || !userId) return;
      const snoozeUntil = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      void supabase
        .from('dose_snoozes')
        .insert({
          user_id: userId,
          dose_id: doseId,
          medicine_name: medicineName,
          time_label: timeLabel,
          snooze_until: snoozeUntil,
          sent: false,
        })
        .then(() => {
          // Best-effort server snooze for background push
        });
    },
    [userId],
  );

  const handleTakeDoseById = useCallback(
    (doseId: string) => {
      const target = doses.find((d) => d.id === doseId);
      if (target) {
        logDoseAction(target, 'taken');
        announce(`Marked ${target.medicineName} as taken.`);
      }
      setActiveReminders((prev) => prev.filter((r) => r.doseId !== doseId));
    },
    [doses, logDoseAction, announce],
  );

  const handleSnoozeDoseById = useCallback(
    (doseId: string) => {
      const target = doses.find((d) => d.id === doseId);
      if (target) {
        logDoseAction(target, 'snoozed');
        scheduleServerSnooze(target.id, target.medicineName, target.timeLabel);
        announce(`Snoozed ${target.medicineName} for 10 minutes.`);
      }
      setActiveReminders((prev) => prev.filter((r) => r.doseId !== doseId));
    },
    [doses, logDoseAction, scheduleServerSnooze, announce],
  );

  const handleTakeDose = useCallback(
    (reminder: DueReminder) => {
      if (reminder.doseId) {
        handleTakeDoseById(reminder.doseId);
      }
      dismissReminder(reminder.id);
    },
    [handleTakeDoseById, dismissReminder],
  );

  const handleSnoozeDose = useCallback(
    (reminder: DueReminder) => {
      if (reminder.doseId) {
        handleSnoozeDoseById(reminder.doseId);
      }
      dismissReminder(reminder.id);
    },
    [handleSnoozeDoseById, dismissReminder],
  );

  const handleJoinVisit = useCallback(
    (reminder: DueReminder) => {
      if (reminder.joinUrl) {
        window.open(reminder.joinUrl, '_blank', 'noopener,noreferrer');
      }
      dismissReminder(reminder.id);
    },
    [dismissReminder],
  );

  // Listen to Service Worker notification action messages (Taken / Snooze 10 min)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; action?: string; doseId?: string } | null;
      if (!data || data.type !== 'PARACETAMOL_NOTIFICATION_ACTION' || !data.doseId) return;
      if (data.action === 'taken') {
        handleTakeDoseById(data.doseId);
      } else if (data.action === 'snooze') {
        handleSnoozeDoseById(data.doseId);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onMessage);
    };
  }, [handleTakeDoseById, handleSnoozeDoseById]);

  // Also handle ?reminderAction=taken|snooze&doseId=... when opened from a notification click
  useEffect(() => {
    if (typeof window === 'undefined' || doses.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('reminderAction');
    const doseId = params.get('doseId');
    if (!action || !doseId) return;
    if (action === 'taken') {
      handleTakeDoseById(doseId);
    } else if (action === 'snooze') {
      handleSnoozeDoseById(doseId);
    }
    params.delete('reminderAction');
    params.delete('doseId');
    const cleanedSearch = params.toString();
    const nextUrl = `${window.location.pathname}${cleanedSearch ? `?${cleanedSearch}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', nextUrl);
  }, [doses, handleTakeDoseById, handleSnoozeDoseById]);

  return {
    activeReminders,
    notificationCenterItems,
    unreadCount,
    markAllRead,
    dismissReminder,
    handleTakeDose,
    handleSnoozeDose,
    handleTakeDoseById,
    handleSnoozeDoseById,
    handleJoinVisit,
  };
}
