import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  INITIAL_DEMO_DOSES,
  type DemoDose,
  type DoseLogStatus,
  type EffectiveDoseStatus,
} from '../data/demoDoses';
import { useAppSettings } from './AppSettingsContext';
import { useAuth } from './AuthContext';
import { useDemoFamily } from './DemoFamilyContext';
import { supabase } from '../lib/supabase';
import { isSessionExpiredError, withTimeout } from '../lib/plainErrors';
import {
  buildDoseLogId,
  clearStockDecrementLedger,
  decrementStockForTakenDose,
  parseDoseQuantity,
  restoreStockForUndoneDose,
} from '../lib/inventoryStore';
import { buildScheduledDosesForMedicine } from '../lib/prescriptionSchedule';

export const MISSED_WINDOW_MINUTES = 120;
export const SNOOZE_MINUTES = 15;

export interface DoseLogEntry {
  doseId: string;
  profileId: string;
  medicineName: string;
  dateKey: string; // YYYY-MM-DD
  status: DoseLogStatus | 'missed';
  timestamp: string; // ISO string
  displayTime: string; // e.g. "1:35 PM"
}

export interface ComputedDoseState {
  dose: DemoDose;
  status: EffectiveDoseStatus;
  statusNote?: string;
  log?: DoseLogEntry;
  overdueMinutes: number;
  canSnooze: boolean;
}

export interface AdherenceCounts {
  taken: number;
  skipped: number;
  snoozed: number;
  missed: number;
  totalLoggedOrDue: number;
  adherencePercent: number;
}

interface DoseLogContextValue {
  doses: DemoDose[];
  logs: DoseLogEntry[];
  appMinutes: number;
  appClockLabel: string;
  todayDateKey: string;
  getTodayDoseState: (dose: DemoDose) => ComputedDoseState;
  getTodayStatesForProfile: (profileId: string) => ComputedDoseState[];
  getMissedDosesToday: () => ComputedDoseState[];
  logDoseAction: (dose: DemoDose, status: DoseLogStatus) => DoseLogEntry | undefined;
  restoreDoseLog: (doseId: string, previousLog: DoseLogEntry | undefined) => void;
  fastForwardOneHour: () => void;
  resetDemoLogsAndClock: () => void;
  clearLocalDoseLogs: () => void;
  getWeeklySummary: (profileId?: string) => AdherenceCounts;
}

const LOGS_STORAGE_KEY = 'paracetamol.doseLogs.v2';
const LEGACY_LOGS_STORAGE_KEY = 'paracetamol.doseLogs.v1';
const CLOCK_STORAGE_KEY = 'paracetamol.demoClockMinutes.v1';
const DEFAULT_APP_MINUTES = 13 * 60 + 15; // 1:15 PM

function getCurrentClockMinutes(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

function formatMinutesAsClock(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const hours24 = Math.floor(wrapped / 60);
  const mins = wrapped % 60;
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${hours12}:${mins.toString().padStart(2, '0')} ${period}`;
}

function getDateKeyOffset(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function buildInitialSeedLogs(): DoseLogEntry[] {
  const todayKey = getDateKeyOffset(0);
  const seeded: DoseLogEntry[] = [];

  for (const dose of INITIAL_DEMO_DOSES) {
    if (dose.defaultStatus) {
      seeded.push({
        doseId: dose.id,
        profileId: dose.profileId,
        medicineName: dose.medicineName,
        dateKey: todayKey,
        status: dose.defaultStatus,
        timestamp: new Date().toISOString(),
        displayTime: dose.defaultStatusTime || dose.timeLabel,
      });
    }
  }

  // Seed 60 days of deterministic sample logs for Guest Demo mode so
  // Week, Month, Year, and monthly bar charts work cleanly with demo data.
  for (let daysAgo = 1; daysAgo <= 60; daysAgo++) {
    const dateKey = getDateKeyOffset(daysAgo);
    for (const dose of INITIAL_DEMO_DOSES) {
      let status: DoseLogStatus | 'missed' = 'taken';
      if (dose.id === 'aaji-aft-1' && (daysAgo === 2 || daysAgo === 19 || daysAgo === 41)) {
        status = 'skipped';
      } else if (dose.id === 'aaji-eve-1' && (daysAgo === 4 || daysAgo === 14 || daysAgo === 33 || daysAgo === 52)) {
        status = 'missed';
      } else if (dose.id === 'aaji-night-1' && (daysAgo === 25 || daysAgo === 48)) {
        status = 'snoozed';
      } else if (dose.id === 'rohan-night-1' && (daysAgo === 3 || daysAgo === 16 || daysAgo === 38)) {
        status = 'snoozed';
      } else if (dose.id === 'rohan-morn-1' && (daysAgo === 21 || daysAgo === 45)) {
        status = 'skipped';
      } else if (dose.id === 'aarav-eve-1' && (daysAgo === 9 || daysAgo === 31)) {
        status = 'snoozed';
      }

      seeded.push({
        doseId: dose.id,
        profileId: dose.profileId,
        medicineName: dose.medicineName,
        dateKey,
        status,
        timestamp: new Date(Date.now() - daysAgo * 86400000).toISOString(),
        displayTime: dose.timeLabel,
      });
    }
  }

  return seeded;
}

const DoseLogContext = createContext<DoseLogContextValue | null>(null);

export function DoseLogProvider({ children }: { children: ReactNode }) {
  const { announce } = useAppSettings();
  const { user, handleSessionExpired } = useAuth();
  const userId = user?.id ?? null;
  const { isSignedInMode, activeProfile } = useDemoFamily();
  const todayDateKey = useMemo(() => getDateKeyOffset(0), []);

  // Guest demo logs persisted in localStorage
  const [guestLogs, setGuestLogs] = useState<DoseLogEntry[]>(() => {
    try {
      const raw = localStorage.getItem(LOGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as DoseLogEntry[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // Fallback to initial demo logs
    }
    return buildInitialSeedLogs();
  });

  // Signed-in user's logs persisted in Supabase public.dose_logs
  const [dbLogs, setDbLogs] = useState<DoseLogEntry[]>([]);

  useEffect(() => {
    if (!isSignedInMode || !userId || !supabase) {
      setDbLogs([]);
      return;
    }

    let cancelled = false;
    const oneYearAgo = getDateKeyOffset(364);

    void withTimeout(
      supabase
        .from('dose_logs')
        .select('dose_id, patient_user_id, medicine_name, date_key, status, display_time, logged_at')
        .eq('patient_user_id', userId)
        .gte('date_key', oneYearAgo)
        .order('date_key', { ascending: true }),
      12000,
    )
      .then(({ data, error }) => {
        if (cancelled) return;
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
          return;
        }
        if (!data) return;
        setDbLogs(
          data.map((row) => ({
            doseId: String(row.dose_id),
            profileId: String(row.patient_user_id),
            medicineName: String(row.medicine_name),
            dateKey: String(row.date_key),
            status: row.status as DoseLogStatus | 'missed',
            displayTime: String(row.display_time || ''),
            timestamp: String(row.logged_at || new Date().toISOString()),
          })),
        );
      })
      .catch(() => {
        // Keep UI working cleanly if Supabase is slow or unreachable
      });

    return () => {
      cancelled = true;
    };
  }, [isSignedInMode, userId, handleSessionExpired]);

  const [demoMinutes, setDemoMinutes] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(CLOCK_STORAGE_KEY);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed < 1440) return parsed;
      }
    } catch {
      // Fallback
    }
    return DEFAULT_APP_MINUTES;
  });

  const [realMinutes, setRealMinutes] = useState<number>(() => getCurrentClockMinutes());

  useEffect(() => {
    if (!isSignedInMode) return;
    setRealMinutes(getCurrentClockMinutes());
    const id = window.setInterval(() => {
      setRealMinutes(getCurrentClockMinutes());
    }, 30_000);
    return () => window.clearInterval(id);
  }, [isSignedInMode]);

  const appMinutes = isSignedInMode ? realMinutes : demoMinutes;

  useEffect(() => {
    if (isSignedInMode) return;
    try {
      localStorage.setItem(LOGS_STORAGE_KEY, JSON.stringify(guestLogs));
    } catch {
      // Ignore storage errors
    }
  }, [guestLogs, isSignedInMode]);

  useEffect(() => {
    if (isSignedInMode) return;
    try {
      localStorage.setItem(CLOCK_STORAGE_KEY, String(demoMinutes));
    } catch {
      // Ignore storage errors
    }
  }, [demoMinutes, isSignedInMode]);

  const activeDoses: DemoDose[] = useMemo(() => {
    if (isSignedInMode) {
      return activeProfile.medicines.flatMap((med) =>
        buildScheduledDosesForMedicine(med, activeProfile.id, todayDateKey),
      );
    }

    // Demo mode: keep initial demo doses, plus any newly added or time-edited medicines
    const extraDemoDoses: DemoDose[] = [];
    const existingDemoNamesForActive = new Set(
      INITIAL_DEMO_DOSES.filter((d) => d.profileId === activeProfile.id).map((d) =>
        d.medicineName.trim().toLowerCase(),
      ),
    );
    for (const med of activeProfile.medicines) {
      const built = buildScheduledDosesForMedicine(med, activeProfile.id, todayDateKey);
      if (built.length > 0 && !existingDemoNamesForActive.has(med.name.trim().toLowerCase())) {
        extraDemoDoses.push(...built);
      }
    }
    return [...INITIAL_DEMO_DOSES, ...extraDemoDoses];
  }, [isSignedInMode, activeProfile.id, activeProfile.medicines, todayDateKey]);

  const logs = isSignedInMode ? dbLogs : guestLogs;

  const getTodayDoseState = useCallback(
    (dose: DemoDose): ComputedDoseState => {
      const todayLog = logs.find(
        (entry) => entry.doseId === dose.id && entry.dateKey === todayDateKey,
      );

      if (todayLog?.status === 'taken') {
        return {
          dose,
          status: 'taken',
          statusNote: `Taken at ${todayLog.displayTime}`,
          log: todayLog,
          overdueMinutes: 0,
          canSnooze: false,
        };
      }

      if (todayLog?.status === 'skipped') {
        return {
          dose,
          status: 'skipped',
          statusNote: `Skipped at ${todayLog.displayTime}`,
          log: todayLog,
          overdueMinutes: 0,
          canSnooze: false,
        };
      }

      const overdueMinutes = appMinutes - dose.scheduledMinutes;
      if (overdueMinutes >= MISSED_WINDOW_MINUTES) {
        return {
          dose,
          status: 'missed',
          statusNote: `Missed. Was due ${dose.timeLabel}`,
          log: todayLog,
          overdueMinutes,
          canSnooze: false,
        };
      }

      const canSnooze = appMinutes + SNOOZE_MINUTES < dose.scheduledMinutes + MISSED_WINDOW_MINUTES;

      if (todayLog?.status === 'snoozed') {
        return {
          dose,
          status: 'snoozed',
          statusNote: `Snoozed at ${todayLog.displayTime}`,
          log: todayLog,
          overdueMinutes: Math.max(0, overdueMinutes),
          canSnooze,
        };
      }

      return {
        dose,
        status: 'pending',
        overdueMinutes: Math.max(0, overdueMinutes),
        canSnooze,
      };
    },
    [logs, todayDateKey, appMinutes],
  );

  const getTodayStatesForProfile = useCallback(
    (profileId: string) =>
      activeDoses.filter((d) => d.profileId === profileId).map(getTodayDoseState),
    [activeDoses, getTodayDoseState],
  );

  const getMissedDosesToday = useCallback(
    () => activeDoses.map(getTodayDoseState).filter((state) => state.status === 'missed'),
    [activeDoses, getTodayDoseState],
  );

  const logDoseAction = useCallback(
    (dose: DemoDose, status: DoseLogStatus): DoseLogEntry | undefined => {
      const previous = logs.find(
        (entry) => entry.doseId === dose.id && entry.dateKey === todayDateKey,
      );

      const isAlreadyMissed =
        previous?.status !== 'taken' &&
        previous?.status !== 'skipped' &&
        appMinutes >= dose.scheduledMinutes + MISSED_WINDOW_MINUTES;

      if (isAlreadyMissed) {
        return previous;
      }

      if (
        status === 'snoozed' &&
        appMinutes + SNOOZE_MINUTES >= dose.scheduledMinutes + MISSED_WINDOW_MINUTES
      ) {
        return previous;
      }

      const displayTime = formatMinutesAsClock(appMinutes);
      const newEntry: DoseLogEntry = {
        doseId: dose.id,
        profileId: dose.profileId,
        medicineName: dose.medicineName,
        dateKey: todayDateKey,
        status,
        timestamp: new Date().toISOString(),
        displayTime,
      };

      if (isSignedInMode && user && supabase) {
        setDbLogs((prev) => [
          ...prev.filter((e) => !(e.doseId === dose.id && e.dateKey === todayDateKey)),
          newEntry,
        ]);
        void supabase.from('dose_logs').upsert(
          {
            patient_user_id: user.id,
            dose_id: dose.id,
            medicine_name: dose.medicineName,
            date_key: todayDateKey,
            status,
            display_time: displayTime,
            logged_at: newEntry.timestamp,
          },
          { onConflict: 'patient_user_id,dose_id,date_key' },
        );
      } else {
        setGuestLogs((prev) => [
          ...prev.filter((e) => !(e.doseId === dose.id && e.dateKey === todayDateKey)),
          newEntry,
        ]);
      }

      const doseLogId = buildDoseLogId(dose.profileId, dose.id, todayDateKey);
      if (status === 'taken' && previous?.status !== 'taken') {
        void decrementStockForTakenDose({
          doseLogId,
          profileId: dose.profileId,
          medicineName: dose.medicineName,
          quantity: parseDoseQuantity(dose.doseDetail),
          isSignedInMode,
          userId: user?.id,
        });
      } else if (status !== 'taken' && previous?.status === 'taken') {
        void restoreStockForUndoneDose({
          doseLogId,
          isSignedInMode,
          userId: user?.id,
        });
      }

      return previous;
    },
    [logs, todayDateKey, appMinutes, isSignedInMode, user],
  );

  const restoreDoseLog = useCallback(
    (doseId: string, previousLog: DoseLogEntry | undefined) => {
      const currentLog = logs.find(
        (entry) => entry.doseId === doseId && entry.dateKey === todayDateKey,
      );
      const profileId = currentLog?.profileId ?? previousLog?.profileId ?? activeProfile.id;
      const doseLogId = buildDoseLogId(profileId, doseId, todayDateKey);

      if (currentLog?.status === 'taken' && previousLog?.status !== 'taken') {
        void restoreStockForUndoneDose({
          doseLogId,
          isSignedInMode,
          userId: user?.id,
        });
      } else if (currentLog?.status !== 'taken' && previousLog?.status === 'taken') {
        const matchedDose = activeDoses.find((d) => d.id === doseId);
        void decrementStockForTakenDose({
          doseLogId,
          profileId,
          medicineName: previousLog.medicineName,
          quantity: parseDoseQuantity(matchedDose?.doseDetail),
          isSignedInMode,
          userId: user?.id,
        });
      }

      if (isSignedInMode && user && supabase) {
        setDbLogs((prev) => {
          const withoutCurrent = prev.filter(
            (e) => !(e.doseId === doseId && e.dateKey === todayDateKey),
          );
          return previousLog ? [...withoutCurrent, previousLog] : withoutCurrent;
        });

        if (previousLog) {
          void supabase.from('dose_logs').upsert(
            {
              patient_user_id: user.id,
              dose_id: previousLog.doseId,
              medicine_name: previousLog.medicineName,
              date_key: todayDateKey,
              status: previousLog.status,
              display_time: previousLog.displayTime,
              logged_at: previousLog.timestamp,
            },
            { onConflict: 'patient_user_id,dose_id,date_key' },
          );
        } else {
          void supabase
            .from('dose_logs')
            .delete()
            .eq('patient_user_id', user.id)
            .eq('dose_id', doseId)
            .eq('date_key', todayDateKey);
        }
        return;
      }

      setGuestLogs((prev) => {
        const withoutCurrent = prev.filter(
          (e) => !(e.doseId === doseId && e.dateKey === todayDateKey),
        );
        return previousLog ? [...withoutCurrent, previousLog] : withoutCurrent;
      });
    },
    [logs, todayDateKey, isSignedInMode, user, activeProfile.id, activeDoses],
  );

  const fastForwardOneHour = useCallback(() => {
    setDemoMinutes((prev) => {
      const next = Math.min(23 * 60 + 55, prev + 60);
      announce(`Demo clock moved forward to ${formatMinutesAsClock(next)}.`);
      return next;
    });
  }, [announce]);

  const resetDemoLogsAndClock = useCallback(() => {
    if (!isSignedInMode) {
      setGuestLogs(buildInitialSeedLogs());
      clearStockDecrementLedger();
    }
    setDemoMinutes(DEFAULT_APP_MINUTES);
    announce('Reset demo clock to 1:15 PM.');
  }, [isSignedInMode, announce]);

  const clearLocalDoseLogs = useCallback(() => {
    setDbLogs([]);
    setGuestLogs([]);
    clearStockDecrementLedger();
    try {
      localStorage.removeItem(LOGS_STORAGE_KEY);
      localStorage.removeItem(LEGACY_LOGS_STORAGE_KEY);
      localStorage.removeItem(CLOCK_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const getWeeklySummary = useCallback(
    (profileId?: string): AdherenceCounts => {
      const validDates = new Set<string>();
      for (let i = 0; i < 7; i++) {
        validDates.add(getDateKeyOffset(i));
      }

      let taken = 0;
      let skipped = 0;
      let snoozed = 0;
      let missed = 0;

      for (const entry of logs) {
        if (entry.dateKey === todayDateKey) continue;
        if (!validDates.has(entry.dateKey)) continue;
        if (profileId && entry.profileId !== profileId) continue;

        if (entry.status === 'taken') taken++;
        else if (entry.status === 'skipped') skipped++;
        else if (entry.status === 'snoozed') snoozed++;
        else if (entry.status === 'missed') missed++;
      }

      const todayDoses = profileId
        ? activeDoses.filter((d) => d.profileId === profileId)
        : activeDoses;

      for (const dose of todayDoses) {
        const state = getTodayDoseState(dose);
        if (state.status === 'taken') taken++;
        else if (state.status === 'skipped') skipped++;
        else if (state.status === 'snoozed') snoozed++;
        else if (state.status === 'missed') missed++;
      }

      const totalLoggedOrDue = taken + skipped + snoozed + missed;
      const adherencePercent =
        totalLoggedOrDue > 0 ? Math.round((taken / totalLoggedOrDue) * 100) : 0;

      return {
        taken,
        skipped,
        snoozed,
        missed,
        totalLoggedOrDue,
        adherencePercent,
      };
    },
    [logs, todayDateKey, activeDoses, getTodayDoseState],
  );

  const value = useMemo<DoseLogContextValue>(
    () => ({
      doses: activeDoses,
      logs,
      appMinutes,
      appClockLabel: formatMinutesAsClock(appMinutes),
      todayDateKey,
      getTodayDoseState,
      getTodayStatesForProfile,
      getMissedDosesToday,
      logDoseAction,
      restoreDoseLog,
      fastForwardOneHour,
      resetDemoLogsAndClock,
      clearLocalDoseLogs,
      getWeeklySummary,
    }),
    [
      activeDoses,
      logs,
      appMinutes,
      todayDateKey,
      getTodayDoseState,
      getTodayStatesForProfile,
      getMissedDosesToday,
      logDoseAction,
      restoreDoseLog,
      fastForwardOneHour,
      resetDemoLogsAndClock,
      clearLocalDoseLogs,
      getWeeklySummary,
    ],
  );

  return <DoseLogContext.Provider value={value}>{children}</DoseLogContext.Provider>;
}

export function useDoseLogs() {
  const ctx = useContext(DoseLogContext);
  if (!ctx) {
    throw new Error('useDoseLogs must be used inside DoseLogProvider');
  }
  return ctx;
}
