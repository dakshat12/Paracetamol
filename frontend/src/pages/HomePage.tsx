import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { UndoToast } from '../components/ui/UndoToast';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useDoseLogs, type DoseLogEntry } from '../context/DoseLogContext';
import { useSafetyCheck } from '../context/SafetyCheckContext';
import { useSpeechFeedback } from '../hooks/useSpeechFeedback';
import { getTranslation } from '../i18n';
import { buildNextDoseAndWarningSpeech } from '../lib/speech';
import {
  computeStatusBreakdown,
  computeStreaks,
  filterLogsByRange,
} from '../lib/historyStats';
import {
  getStockStatus,
  INVENTORY_UPDATED_EVENT,
  loadDemoInventory,
} from '../lib/inventoryStore';
import { supabase } from '../lib/supabase';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import type { DemoDose, DoseLogStatus } from '../data/demoDoses';
import type { AppointmentStatus, VisitType } from '../lib/appointmentsExport';
import {
  HomeCompactTimelineCard,
  HomeFamilyCaregiverCard,
  HomeLowStockCard,
  HomeNextDoseCard,
  HomeQuickActionsCard,
  HomeSafetyStatusCard,
  HomeUpcomingAppointmentCard,
  HomeWeeklyStreakCard,
  type HomeCaregiverMissedItem,
  type HomeLowStockItem,
  type HomeUpcomingAppointment,
} from '../components/home/HomeDashboardCards';

const EXPLORE_DISMISSED_KEY = 'paracetamol.homeExploreDismissed';

const EXPLORE_BUILT_LINKS = [
  { to: '/app/vitals', label: 'Vitals' },
  { to: '/app/history', label: 'History' },
  { to: '/app/reports', label: 'Reports and PDF' },
  { to: '/app/insurance', label: 'Insurance' },
  { to: '/app/learn', label: 'Learn' },
] as const;

function getTimeOfDayGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

interface UndoSnapshot {
  doseId: string;
  previousLog: DoseLogEntry | undefined;
  message: string;
}

export function HomePage() {
  const { user, profile, handleSessionExpired } = useAuth();
  const userId = user?.id ?? null;
  const { language, announce } = useAppSettings();
  const { profiles, activeProfile, isSignedInMode } = useDemoFamily();
  const {
    logs,
    todayDateKey,
    getTodayStatesForProfile,
    getMissedDosesToday,
    logDoseAction,
    restoreDoseLog,
  } = useDoseLogs();
  const { result: safetyResult, isLoading: safetyLoading } = useSafetyCheck();
  const {
    speakingId,
    notice: speechNotice,
    canFallbackToEnglish,
    speak,
    readFallbackInEnglish,
    dismissNotice,
  } = useSpeechFeedback();

  const t = getTranslation(language);
  const greeting = useMemo(() => getTimeOfDayGreeting(), []);
  const displayName =
    (isSignedInMode ? profile?.full_name : activeProfile.shortName) ||
    activeProfile.shortName ||
    '';

  const deviceDateLabel = useMemo(
    () =>
      new Date().toLocaleDateString('en-IN', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      }),
    [],
  );

  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);
  const [exploreDismissed, setExploreDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(EXPLORE_DISMISSED_KEY) === 'true';
    } catch {
      return false;
    }
  });

  // Real async signed-in dashboard data (upcoming appointment, low stock, shared family alerts)
  const [upcomingAppt, setUpcomingAppt] = useState<HomeUpcomingAppointment | null>(null);
  const [apptLoading, setApptLoading] = useState(false);
  const [apptError, setApptError] = useState<string | null>(null);

  const [dbLowStock, setDbLowStock] = useState<HomeLowStockItem[]>([]);
  const [stockLoading, setStockLoading] = useState(false);

  const [dbFamilyMissed, setDbFamilyMissed] = useState<HomeCaregiverMissedItem[]>([]);
  const [inventoryRefreshTick, setInventoryRefreshTick] = useState(0);

  useEffect(() => {
    const onInvUpdated = () => setInventoryRefreshTick((n) => n + 1);
    window.addEventListener(INVENTORY_UPDATED_EVENT, onInvUpdated);
    return () => window.removeEventListener(INVENTORY_UPDATED_EVENT, onInvUpdated);
  }, []);

  useEffect(() => {
    if (!isSignedInMode || !userId || !supabase) {
      setUpcomingAppt(null);
      setApptLoading(false);
      setApptError(null);
      setDbLowStock([]);
      setStockLoading(false);
      setDbFamilyMissed([]);
      return;
    }

    const db = supabase;
    let cancelled = false;
    setApptLoading(true);
    setStockLoading(true);
    setApptError(null);

    void withTimeout(
      Promise.all([
        db
          .from('appointments')
          .select('id, doctor_user_id, visit_type, slot_start, slot_end, status, jitsi_meeting_url')
          .eq('patient_user_id', userId)
          .in('status', ['pending', 'accepted', 'reschedule_suggested'])
          .gte('slot_end', new Date().toISOString())
          .order('slot_start', { ascending: true })
          .limit(1)
          .maybeSingle(),
        db
          .from('medicine_inventory')
          .select('id, medicine_name, unit_label, quantity_on_hand, refill_threshold')
          .eq('patient_user_id', userId)
          .order('medicine_name', { ascending: true }),
        db
          .from('family_alerts')
          .select('id, patient_user_id, title, detail')
          .neq('patient_user_id', userId)
          .eq('is_resolved', false)
          .order('created_at', { ascending: false })
          .limit(4),
      ]),
      12000,
    )
      .then(async ([apptRes, invRes, alertRes]) => {
        if (cancelled) return;

        if (
          isSessionExpiredError(apptRes.error) ||
          isSessionExpiredError(invRes.error) ||
          isSessionExpiredError(alertRes.error)
        ) {
          void handleSessionExpired();
          return;
        }

        if (apptRes.error) {
          setApptError(toPlainServiceError(apptRes.error, 'database'));
          setUpcomingAppt(null);
        } else if (apptRes.data) {
          const row = apptRes.data;
          let doctorName = 'Doctor';
          // Explicit public columns only
          const { data: docRow } = await withTimeout(
            db
              .from('doctor_profiles')
              .select('user_id, full_name')
              .eq('user_id', row.doctor_user_id)
              .maybeSingle(),
            8000,
          );
          if (docRow?.full_name) doctorName = String(docRow.full_name);

          if (!cancelled) {
            setUpcomingAppt({
              id: String(row.id),
              doctorName,
              visitType: row.visit_type as VisitType,
              slotStart: String(row.slot_start),
              slotEnd: String(row.slot_end),
              status: row.status as AppointmentStatus,
              jitsiMeetingUrl:
                typeof row.jitsi_meeting_url === 'string' ? row.jitsi_meeting_url : null,
            });
          }
        } else {
          setUpcomingAppt(null);
        }

        if (!invRes.error && Array.isArray(invRes.data)) {
          const low: HomeLowStockItem[] = invRes.data
            .filter(
              (item) =>
                Number(item.quantity_on_hand) <= Number(item.refill_threshold),
            )
            .map((item) => ({
              id: String(item.id),
              medicineName: String(item.medicine_name),
              quantityOnHand: Number(item.quantity_on_hand),
              unitLabel: String(item.unit_label || 'tablets'),
            }));
          setDbLowStock(low);
        }

        if (!alertRes.error && Array.isArray(alertRes.data)) {
          setDbFamilyMissed(
            alertRes.data.map((a) => ({
              id: String(a.id),
              personName: String(a.title || 'Family member'),
              detail: String(a.detail || ''),
            })),
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setApptError(toPlainServiceError(err, 'database'));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setApptLoading(false);
          setStockLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isSignedInMode, userId, handleSessionExpired, inventoryRefreshTick]);

  const todayStates = useMemo(
    () => getTodayStatesForProfile(activeProfile.id),
    [getTodayStatesForProfile, activeProfile.id],
  );

  const nextDoseState = useMemo(
    () =>
      todayStates.find(
        (s) => s.status === 'missed' || s.status === 'pending' || s.status === 'snoozed',
      ) ?? null,
    [todayStates],
  );

  const missedTodayForProfile = useMemo(
    () => todayStates.filter((s) => s.status === 'missed').length,
    [todayStates],
  );

  // Real 7-day adherence & streak from saved dose logs
  const profileLogs = useMemo(
    () => logs.filter((entry) => entry.profileId === activeProfile.id),
    [logs, activeProfile.id],
  );
  const weekLogs = useMemo(
    () => filterLogsByRange(profileLogs, 'week', todayDateKey),
    [profileLogs, todayDateKey],
  );
  const weekStats = useMemo(() => computeStatusBreakdown(weekLogs), [weekLogs]);
  const streaks = useMemo(
    () => computeStreaks(profileLogs, todayDateKey),
    [profileLogs, todayDateKey],
  );

  // Real low-stock items (guest demo vs signed-in DB)
  const lowStockItems = useMemo<HomeLowStockItem[]>(() => {
    if (isSignedInMode) return dbLowStock;
    return loadDemoInventory()
      .filter((item) => item.profileId === activeProfile.id)
      .filter((item) => getStockStatus(item) !== 'ok')
      .map((item) => ({
        id: item.id,
        medicineName: item.medicineName,
        quantityOnHand: item.quantityOnHand,
        unitLabel: item.unitLabel,
      }));
  }, [isSignedInMode, dbLowStock, activeProfile.id]);

  // Caregiver missed-dose alerts (only shared family members)
  const familyMissedItems = useMemo<HomeCaregiverMissedItem[]>(() => {
    if (isSignedInMode) return dbFamilyMissed;
    const otherMissed = getMissedDosesToday().filter(
      (s) => s.dose.profileId !== activeProfile.id,
    );
    return otherMissed.map((s) => {
      const member = profiles.find((p) => p.id === s.dose.profileId);
      return {
        id: `${s.dose.profileId}-${s.dose.id}`,
        personName: member?.shortName || 'Family member',
        detail: `${s.dose.medicineName} · ${s.dose.timeLabel}`,
      };
    });
  }, [isSignedInMode, dbFamilyMissed, getMissedDosesToday, activeProfile.id, profiles]);

  const handleDoseAction = (dose: DemoDose, nextStatus: DoseLogStatus) => {
    const previousLog = logDoseAction(dose, nextStatus);
    const message =
      nextStatus === 'taken'
        ? t.today.toast.taken(dose.medicineName)
        : nextStatus === 'snoozed'
          ? t.today.toast.snoozed(dose.medicineName)
          : t.today.toast.skipped(dose.medicineName);

    setUndoSnapshot({ doseId: dose.id, previousLog, message });
    announce(message);
  };

  const handleUndo = () => {
    if (!undoSnapshot) return;
    restoreDoseLog(undoSnapshot.doseId, undoSnapshot.previousLog);
    announce(t.today.toast.undone);
    setUndoSnapshot(null);
  };

  const handleDismissExplore = () => {
    setExploreDismissed(true);
    try {
      localStorage.setItem(EXPLORE_DISMISSED_KEY, 'true');
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div className="history-fade-in space-y-6">
      {/* 1. Short greeting using real time of day and name, no invented statistics */}
      <header className="glass-card flex flex-wrap items-end justify-between gap-4 p-6 sm:p-7">
        <div className="space-y-1">
          <p className="type-caption font-bold text-accent-text">{deviceDateLabel}</p>
          <h1 className="type-display text-ink">
            {greeting}
            {displayName ? `, ${displayName}` : ''}
          </h1>
        </div>
        {!isSignedInMode && (
          <span className="inline-flex items-center rounded-full bg-subtle px-3.5 py-1 type-caption font-bold text-accent-text">
            Sample data
          </span>
        )}
      </header>

      {/* 2 & 3. What do I take now (7 cols) + Safety status (5 cols) */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <HomeNextDoseCard
            personName={displayName || activeProfile.shortName}
            nextDoseState={nextDoseState}
            missedCount={missedTodayForProfile}
            totalTodayCount={todayStates.length}
            t={t}
            onAction={handleDoseAction}
          />
        </div>
        <div className="lg:col-span-5">
          <HomeSafetyStatusCard
            personName={displayName || activeProfile.shortName}
            safetyResult={safetyResult}
            isLoading={safetyLoading}
            t={t}
          />
        </div>
      </div>

      {/* 4 & 5. Compact Today's timeline with Listen (7 cols) + 4 Quick actions (5 cols) */}
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <HomeCompactTimelineCard
            todayStates={todayStates}
            isReading={speakingId === 'home-timeline'}
            speechNotice={speechNotice}
            canFallbackToEnglish={canFallbackToEnglish}
            onListen={() =>
              void speak('home-timeline', (lang) =>
                buildNextDoseAndWarningSpeech(
                  activeProfile.shortName,
                  nextDoseState?.dose ?? null,
                  safetyResult,
                  lang,
                ),
              )
            }
            onReadEnglish={() => void readFallbackInEnglish()}
            onDismissSpeech={dismissNotice}
          />
        </div>
        <div className="lg:col-span-5">
          <HomeQuickActionsCard />
        </div>
      </div>

      {/* 6, 7, 8, 9. Real-data secondary cards (cards without data are skipped cleanly) */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {isSignedInMode && (
          <HomeUpcomingAppointmentCard
            appointment={upcomingAppt}
            loading={apptLoading}
            error={apptError}
          />
        )}

        <HomeWeeklyStreakCard
          onTimePercent={weekStats.onTimePercent}
          takenCount={weekStats.taken}
          totalLoggedCount={weekStats.total}
          currentStreak={streaks.currentStreak}
        />

        <HomeFamilyCaregiverCard missedItems={familyMissedItems} />

        <HomeLowStockCard items={lowStockItems} loading={isSignedInMode && stockLoading} />
      </div>

      {/* Optional small dismissible "More to explore" row linking only to built features */}
      {!exploreDismissed && (
        <section
          aria-labelledby="home-explore-heading"
          className="glass-card flex flex-wrap items-center justify-between gap-4 px-6 py-4"
        >
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="home-explore-heading" className="type-caption font-bold text-muted">
              More to explore
            </h2>
            <nav aria-label="More built features" className="flex flex-wrap gap-2">
              {EXPLORE_BUILT_LINKS.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink no-underline hover:bg-subtle"
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <button
            type="button"
            onClick={handleDismissExplore}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-muted hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span>Dismiss</span>
          </button>
        </section>
      )}

      {/* Undo toast after taking, snoozing, or skipping a dose */}
      {undoSnapshot && (
        <UndoToast
          message={undoSnapshot.message}
          undoLabel={t.today.undo}
          onUndo={handleUndo}
        />
      )}
    </div>
  );
}
