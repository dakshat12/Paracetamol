import type { PatientProfile } from '../data/demoProfiles';
import type { ComputedDoseState } from '../context/DoseLogContext';
import type { ConfirmedConditionItem } from './confirmedHealthProfile';

export const OFFLINE_SNAPSHOT_STORAGE_KEY = 'paracetamol.offlineSnapshot.v1';
export const NOTIFICATION_PREF_STORAGE_KEY = 'paracetamol.doseNotificationsEnabled.v1';
export const OFFLINE_SNAPSHOT_UPDATED_EVENT = 'paracetamol:offline-snapshot-updated';

function notifyOfflineSnapshotUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_SNAPSHOT_UPDATED_EVENT));
  }
}

export interface OfflineScheduleItem {
  id: string;
  timeLabel: string;
  scheduledMinutes: number;
  medicineName: string;
  doseDetail: string;
  foodInstruction: string;
  status: string;
}

export interface OfflineSnapshot {
  version: 1;
  updatedAt: string; // ISO timestamp
  isDemo: boolean;
  todayDateKey: string;
  profile: {
    id: string;
    fullName: string;
    shortName: string;
    age: number;
    city: string;
    bloodGroup: string;
    weightKg: string;
    allergies: string[];
    conditions: string[];
    confirmedConditions?: ConfirmedConditionItem[];
    kidneyNotes: string;
    liverNotes: string;
    emergencyContactName: string;
    emergencyContactRelation: string;
    emergencyContactPhone: string;
    currentMedicines: string[];
  };
  todaySchedule: OfflineScheduleItem[];
}

export function buildOfflineSnapshot(params: {
  profile: PatientProfile;
  todayDateKey: string;
  todayStates: ComputedDoseState[];
  isDemo: boolean;
  now?: Date;
}): OfflineSnapshot {
  const { profile, todayDateKey, todayStates, isDemo, now = new Date() } = params;
  return {
    version: 1,
    updatedAt: now.toISOString(),
    isDemo,
    todayDateKey,
    profile: {
      id: profile.id,
      fullName: profile.fullName,
      shortName: profile.shortName,
      age: profile.age,
      city: profile.city,
      bloodGroup: profile.bloodGroup,
      weightKg: profile.weightKg,
      allergies: [...profile.allergies],
      conditions: [...profile.conditions],
      confirmedConditions: Array.isArray(profile.confirmedConditions)
        ? profile.confirmedConditions.map((c) => ({ ...c }))
        : [],
      kidneyNotes: profile.kidneyNotes,
      liverNotes: profile.liverNotes,
      emergencyContactName: profile.emergencyContactName,
      emergencyContactRelation: profile.emergencyContactRelation,
      emergencyContactPhone: profile.emergencyContactPhone,
      currentMedicines: [...profile.currentMedicines],
    },
    todaySchedule: todayStates.map((state) => ({
      id: state.dose.id,
      timeLabel: state.dose.timeLabel,
      scheduledMinutes: state.dose.scheduledMinutes,
      medicineName: state.dose.medicineName,
      doseDetail: state.dose.doseDetail,
      foodInstruction: state.dose.foodInstruction,
      status: state.status,
    })),
  };
}

export function saveOfflineSnapshot(
  snapshot: OfflineSnapshot,
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(OFFLINE_SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
    notifyOfflineSnapshotUpdated();
  } catch {
    // Ignore quota / private browsing errors
  }
}

export function readOfflineSnapshot(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): OfflineSnapshot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(OFFLINE_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineSnapshot;
    if (!parsed || parsed.version !== 1 || !parsed.updatedAt || !parsed.profile) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export const HEALTH_DATA_STORAGE_KEYS: readonly string[] = [
  OFFLINE_SNAPSHOT_STORAGE_KEY,
  NOTIFICATION_PREF_STORAGE_KEY,
  'paracetamol.doseLogs.v2',
  'paracetamol.doseLogs.v1',
  'paracetamol.demoClockMinutes.v1',
  'paracetamol.reminders.fired.v1',
  'paracetamol.demo.insurance.policies.v1',
  'paracetamol.demo.insurance.claims.v1',
  'paracetamol.demo.vitals.v1',
  'paracetamol.demo.inventory.v1',
  'paracetamol.demo.childStickers.v1',
];

export function clearHealthStorageOnSignOut(
  storage: Pick<Storage, 'removeItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): void {
  if (storage) {
    for (const key of HEALTH_DATA_STORAGE_KEYS) {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore storage errors
      }
    }
  }
  if (typeof sessionStorage !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith('paracetamol.doctorProfilePromptDismissed')) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) {
        sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
  }
}

export function clearOfflineSnapshot(
  storage: Pick<Storage, 'removeItem'> | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : undefined,
): void {
  if (!storage) return;
  try {
    storage.removeItem(OFFLINE_SNAPSHOT_STORAGE_KEY);
    storage.removeItem(NOTIFICATION_PREF_STORAGE_KEY);
    notifyOfflineSnapshotUpdated();
  } catch {
    // Ignore storage errors
  }
}

export function formatSnapshotTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Not saved yet';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Not saved yet';
  return dt.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function normalizePhoneForWhatsApp(rawPhone: string): string {
  const digits = String(rawPhone ?? '').replace(/\D+/g, '');
  if (!digits) return '';
  // Default 10-digit Indian mobile numbers to country code 91
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function normalizePhoneForSms(rawPhone: string): string {
  const cleaned = String(rawPhone ?? '').trim();
  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/\D+/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

export function buildCaregiverMessage(params: {
  patientName: string;
  isDemo: boolean;
  missedDoses: { medicineName: string; timeLabel: string }[];
  nextDose?: { medicineName: string; timeLabel: string; foodInstruction: string } | null;
}): string {
  const { patientName, isDemo, missedDoses, nextDose } = params;
  const prefix = isDemo ? '[Demo data] ' : '';

  if (missedDoses.length > 0) {
    const list = missedDoses.map((d) => `${d.medicineName} (${d.timeLabel})`).join(', ');
    return (
      `${prefix}Hi, this is a medicine update for ${patientName}. ` +
      `Missed dose(s) today: ${list}. Could you please check in? ` +
      `(Sent from Paracetamol — information only, not medical advice.)`
    );
  }

  if (nextDose) {
    return (
      `${prefix}Hi, this is a medicine reminder update for ${patientName}. ` +
      `Next scheduled dose: ${nextDose.medicineName} at ${nextDose.timeLabel} (${nextDose.foodInstruction}). ` +
      `(Sent from Paracetamol — information only, not medical advice.)`
    );
  }

  return (
    `${prefix}Hi, checking in about ${patientName}'s medicine schedule for today. ` +
    `(Sent from Paracetamol — information only, not medical advice.)`
  );
}

export function buildWhatsAppUrl(phone: string, message: string): string {
  const digits = normalizePhoneForWhatsApp(phone);
  const encoded = encodeURIComponent(message);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function buildSmsUrl(phone: string, message: string): string {
  const target = normalizePhoneForSms(phone);
  const encoded = encodeURIComponent(message);
  return `sms:${target}?body=${encoded}`;
}

export type BrowserNotificationState = 'unsupported' | 'default' | 'granted' | 'denied';

export function getBrowserNotificationState(): BrowserNotificationState {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}
