export type ReminderRole = 'patient' | 'doctor';

export type ReminderType =
  | 'dose_due'
  | 'dose_snooze'
  | 'patient_appt_60m'
  | 'patient_appt_10m'
  | 'doctor_appt_15m';

export type ReminderAction = 'take' | 'snooze' | 'join';

export interface ScheduledDoseInput {
  id: string;
  profileId: string;
  medicineName: string;
  timeLabel: string;
  scheduledAtMs: number;
  status: 'pending' | 'taken' | 'skipped' | 'snoozed' | 'missed';
  snoozedAtMs?: number | null;
}

export interface ScheduledAppointmentInput {
  id: string;
  visitType: 'clinic' | 'online' | 'follow_up';
  status: string;
  slotStartIso: string;
  otherPartyName: string;
  joinUrl?: string | null;
}

export interface ReminderSettings {
  enabled: boolean;
  showMedicineNamesInNotifications: boolean;
  doctorVisitReminders: boolean;
}

export interface DueReminder {
  id: string;
  type: ReminderType;
  itemId: string;
  scheduledForMs: number;
  title: string;
  inAppBody: string;
  notificationTitle: string;
  notificationBody: string;
  doseId?: string;
  joinUrl?: string | null;
  actions: ReminderAction[];
}

export interface ReminderDelivery {
  deliver(reminder: DueReminder): void | Promise<void>;
}

export type FiredRemindersMap = Record<string, number>;

export const REMINDER_SHOW_MED_NAMES_KEY = 'paracetamol.reminders.showMedNames.v1';
export const REMINDER_DOCTOR_VISITS_KEY = 'paracetamol.reminders.doctorVisits.v1';
export const REMINDER_FIRED_STORAGE_KEY = 'paracetamol.reminders.fired.v1';
export const REMINDER_SETTINGS_EVENT = 'paracetamol-reminders-settings-changed';

export const SNOOZE_DELAY_MS = 15 * 60 * 1000;
export const MISSED_WINDOW_MS = 120 * 60 * 1000;
export const DEFAULT_CATCH_UP_WINDOW_MS = 10 * 60 * 1000;
export const FIRED_PRUNE_AGE_MS = 2 * 24 * 60 * 60 * 1000;

export function isDoseMissedAt(
  dose: Pick<ScheduledDoseInput, 'status' | 'scheduledAtMs'>,
  nowMs: number,
): boolean {
  if (dose.status === 'taken' || dose.status === 'skipped') return false;
  if (dose.status === 'missed') return true;
  return nowMs >= dose.scheduledAtMs + MISSED_WINDOW_MS;
}

export function buildReminderId(
  type: ReminderType,
  itemId: string,
  scheduledForMs: number,
): string {
  const minuteBucket = Math.floor(scheduledForMs / 60_000);
  return `${type}:${itemId}:${minuteBucket}`;
}

export function pruneFiredReminders(
  store: FiredRemindersMap,
  nowMs: number,
  maxAgeMs = FIRED_PRUNE_AGE_MS,
): FiredRemindersMap {
  const cutoff = nowMs - maxAgeMs;
  const pruned: FiredRemindersMap = {};
  for (const [key, firedAt] of Object.entries(store)) {
    if (typeof firedAt === 'number' && Number.isFinite(firedAt) && firedAt >= cutoff) {
      pruned[key] = firedAt;
    }
  }
  return pruned;
}

export function readFiredReminders(
  nowMs: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): FiredRemindersMap {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!target) return {};
  try {
    const raw = target.getItem(REMINDER_FIRED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as FiredRemindersMap;
    if (!parsed || typeof parsed !== 'object') return {};
    const pruned = pruneFiredReminders(parsed, nowMs);
    if (Object.keys(pruned).length !== Object.keys(parsed).length) {
      target.setItem(REMINDER_FIRED_STORAGE_KEY, JSON.stringify(pruned));
    }
    return pruned;
  } catch {
    return {};
  }
}

export function markRemindersFired(
  ids: string[],
  nowMs: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): FiredRemindersMap {
  const current = readFiredReminders(nowMs, storage);
  const next: FiredRemindersMap = { ...current };
  for (const id of ids) {
    next[id] = nowMs;
  }
  const pruned = pruneFiredReminders(next, nowMs);
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (target) {
    try {
      target.setItem(REMINDER_FIRED_STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // Ignore storage quota errors
    }
  }
  return pruned;
}

function isWithinDueWindow(
  targetMs: number,
  nowMs: number,
  catchUpWindowMs: number,
): boolean {
  return targetMs <= nowMs && nowMs - targetMs <= catchUpWindowMs;
}

function hasFired(
  firedIds: Set<string> | FiredRemindersMap | undefined,
  id: string,
): boolean {
  if (!firedIds) return false;
  if (firedIds instanceof Set) return firedIds.has(id);
  return Object.prototype.hasOwnProperty.call(firedIds, id);
}

export function getDueReminders(params: {
  doses: ScheduledDoseInput[];
  appointments: ScheduledAppointmentInput[];
  role: ReminderRole;
  settings: ReminderSettings;
  nowMs: number;
  firedIds?: Set<string> | FiredRemindersMap;
  catchUpWindowMs?: number;
}): DueReminder[] {
  const {
    doses,
    appointments,
    role,
    settings,
    nowMs,
    firedIds,
    catchUpWindowMs = DEFAULT_CATCH_UP_WINDOW_MS,
  } = params;

  if (!settings.enabled) return [];

  const due: DueReminder[] = [];
  const showMedNames = settings.showMedicineNamesInNotifications;

  if (role === 'patient') {
    for (const dose of doses) {
      // Never fire dose or snooze reminders for missed doses
      if (isDoseMissedAt(dose, nowMs)) {
        continue;
      }

      const canSnoozeFromNow = nowMs + SNOOZE_DELAY_MS < dose.scheduledAtMs + MISSED_WINDOW_MS;
      const doseActions: ReminderAction[] = canSnoozeFromNow ? ['take', 'snooze'] : ['take'];

      // (a) Dose due at scheduled time if still pending
      if (dose.status === 'pending' && isWithinDueWindow(dose.scheduledAtMs, nowMs, catchUpWindowMs)) {
        const id = buildReminderId('dose_due', dose.id, dose.scheduledAtMs);
        if (!hasFired(firedIds, id)) {
          due.push({
            id,
            type: 'dose_due',
            itemId: dose.id,
            scheduledForMs: dose.scheduledAtMs,
            title: 'Dose reminder',
            inAppBody: `${dose.medicineName} (${dose.timeLabel})`,
            notificationTitle: showMedNames ? dose.medicineName : 'Time for your medicine',
            notificationBody: showMedNames
              ? `Scheduled for ${dose.timeLabel}. Open Paracetamol to log your dose.`
              : 'Open Paracetamol to check your scheduled medicine.',
            doseId: dose.id,
            actions: doseActions,
          });
        }
      }

      // (b) Snoozed dose: 15 minutes after snooze if still not taken and within 2-hour window
      if (
        dose.status === 'snoozed' &&
        typeof dose.snoozedAtMs === 'number' &&
        Number.isFinite(dose.snoozedAtMs)
      ) {
        const snoozeTargetMs = dose.snoozedAtMs + SNOOZE_DELAY_MS;
        if (snoozeTargetMs >= dose.scheduledAtMs + MISSED_WINDOW_MS) {
          continue;
        }
        if (isWithinDueWindow(snoozeTargetMs, nowMs, catchUpWindowMs)) {
          const id = buildReminderId('dose_snooze', dose.id, snoozeTargetMs);
          if (!hasFired(firedIds, id)) {
            due.push({
              id,
              type: 'dose_snooze',
              itemId: dose.id,
              scheduledForMs: snoozeTargetMs,
              title: 'Snoozed dose reminder',
              inAppBody: `${dose.medicineName} (${dose.timeLabel})`,
              notificationTitle: showMedNames ? dose.medicineName : 'Time for your medicine',
              notificationBody: showMedNames
                ? `Snooze finished for ${dose.medicineName}. Open Paracetamol to log your dose.`
                : 'Your 15-minute snooze finished. Open Paracetamol to check your dose.',
              doseId: dose.id,
              actions: doseActions,
            });
          }
        }
      }
    }

    // (c) Patient appointment reminders: 60 min and 10 min before
    for (const appt of appointments) {
      if (appt.status !== 'accepted' && appt.status !== 'pending') continue;
      const startMs = new Date(appt.slotStartIso).getTime();
      if (!Number.isFinite(startMs)) continue;

      const sixtyMinBefore = startMs - 60 * 60 * 1000;
      if (isWithinDueWindow(sixtyMinBefore, nowMs, catchUpWindowMs)) {
        const id = buildReminderId('patient_appt_60m', appt.id, sixtyMinBefore);
        if (!hasFired(firedIds, id)) {
          due.push({
            id,
            type: 'patient_appt_60m',
            itemId: appt.id,
            scheduledForMs: sixtyMinBefore,
            title: 'Appointment in 1 hour',
            inAppBody: `Visit with ${appt.otherPartyName} starts in 60 minutes.`,
            notificationTitle: 'Appointment in 1 hour',
            notificationBody: `Your visit with ${appt.otherPartyName} starts in 60 minutes.`,
            actions: [],
          });
        }
      }

      const tenMinBefore = startMs - 10 * 60 * 1000;
      if (isWithinDueWindow(tenMinBefore, nowMs, catchUpWindowMs)) {
        const id = buildReminderId('patient_appt_10m', appt.id, tenMinBefore);
        if (!hasFired(firedIds, id)) {
          const canJoin = appt.visitType === 'online' && Boolean(appt.joinUrl);
          due.push({
            id,
            type: 'patient_appt_10m',
            itemId: appt.id,
            scheduledForMs: tenMinBefore,
            title: 'Appointment in 10 minutes',
            inAppBody: canJoin
              ? `Online visit with ${appt.otherPartyName} starts in 10 minutes.`
              : `Visit with ${appt.otherPartyName} starts in 10 minutes.`,
            notificationTitle: 'Appointment in 10 minutes',
            notificationBody: canJoin
              ? `Online visit with ${appt.otherPartyName} starts soon. Open Paracetamol to join.`
              : `Your visit with ${appt.otherPartyName} starts in 10 minutes.`,
            joinUrl: canJoin ? appt.joinUrl : null,
            actions: canJoin ? ['join'] : [],
          });
        }
      }
    }
  }

  // (d) Doctor upcoming patient reminders: 15 min before each accepted appointment
  if (role === 'doctor' && settings.doctorVisitReminders) {
    for (const appt of appointments) {
      if (appt.status !== 'accepted') continue;
      const startMs = new Date(appt.slotStartIso).getTime();
      if (!Number.isFinite(startMs)) continue;

      const fifteenMinBefore = startMs - 15 * 60 * 1000;
      if (isWithinDueWindow(fifteenMinBefore, nowMs, catchUpWindowMs)) {
        const id = buildReminderId('doctor_appt_15m', appt.id, fifteenMinBefore);
        if (!hasFired(firedIds, id)) {
          const canJoin = appt.visitType === 'online' && Boolean(appt.joinUrl);
          due.push({
            id,
            type: 'doctor_appt_15m',
            itemId: appt.id,
            scheduledForMs: fifteenMinBefore,
            title: 'Upcoming patient in 15 minutes',
            inAppBody: `${appt.otherPartyName} (${canJoin ? 'Online video' : 'Clinic visit'})`,
            notificationTitle: 'Upcoming patient in 15 minutes',
            notificationBody: canJoin
              ? `Online consultation with ${appt.otherPartyName} starts in 15 minutes.`
              : `Clinic visit with ${appt.otherPartyName} starts in 15 minutes.`,
            joinUrl: canJoin ? appt.joinUrl : null,
            actions: canJoin ? ['join'] : [],
          });
        }
      }
    }
  }

  return due;
}

export async function deliverWebSystemNotification(reminder: DueReminder): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

  const options: NotificationOptions & {
    actions?: Array<{ action: string; title: string }>;
  } = {
    body: reminder.notificationBody,
    tag: reminder.id,
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    data: {
      url: '/app/today',
      doseId: reminder.doseId || '',
    },
  };

  if (reminder.actions.includes('take') || reminder.actions.includes('snooze')) {
    options.actions = [
      { action: 'taken', title: 'Taken' },
      { action: 'snooze', title: 'Snooze 10 min' },
    ];
  }

  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(reminder.notificationTitle, options);
        return;
      }
    }
  } catch {
    // Fall back to direct Notification constructor below
  }

  try {
    const { actions: _ignored, ...directOptions } = options;
    const notif = new Notification(reminder.notificationTitle, directOptions);
    notif.onclick = () => {
      if (typeof window !== 'undefined') {
        window.focus();
        if (window.location.pathname !== '/app/today') {
          window.location.assign('/app/today');
        }
      }
    };
  } catch {
    // Browser blocked direct Notification constructor (e.g. Android Chrome without SW)
  }
}

export function createWebReminderDelivery(
  onInAppReminder: (reminder: DueReminder) => void,
): ReminderDelivery {
  return {
    deliver(reminder: DueReminder) {
      onInAppReminder(reminder);
      void deliverWebSystemNotification(reminder);
    },
  };
}
