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
  const { doses, todayDateKey, getTodayStatesForProfile, logDoseAction } = useDoseLogs();
  const { announce } = useAppSettings();

  const [settings, setSettings] = useState<ReminderSettings>(readReminderSettings);
  const [appointments, setAppointments] = useState<ScheduledAppointmentInput[]>([]);
  const [activeReminders, setActiveReminders] = useState<DueReminder[]>([]);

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

  const scheduledDoses = useMemo<ScheduledDoseInput[]>(() => {
    if (role === 'doctor') return [];
    const midnightMs = getTodayMidnightMs(todayDateKey);
    return getTodayStatesForProfile(activeProfile.id).map((state) => {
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
  }, [role, todayDateKey, getTodayStatesForProfile, activeProfile.id]);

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

  // Poll every 30s and catch up on visibilitychange — only while reminders are enabled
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

  const handleTakeDose = useCallback(
    (reminder: DueReminder) => {
      if (reminder.doseId) {
        const target = doses.find((d) => d.id === reminder.doseId);
        if (target) {
          logDoseAction(target, 'taken');
          announce(`Marked ${target.medicineName} as taken.`);
        }
      }
      dismissReminder(reminder.id);
    },
    [doses, logDoseAction, announce, dismissReminder],
  );

  const handleSnoozeDose = useCallback(
    (reminder: DueReminder) => {
      if (reminder.doseId) {
        const target = doses.find((d) => d.id === reminder.doseId);
        if (target) {
          logDoseAction(target, 'snoozed');
          announce(`Snoozed ${target.medicineName} for 15 minutes.`);
        }
      }
      dismissReminder(reminder.id);
    },
    [doses, logDoseAction, announce, dismissReminder],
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

  return {
    activeReminders,
    dismissReminder,
    handleTakeDose,
    handleSnoozeDose,
    handleJoinVisit,
  };
}
