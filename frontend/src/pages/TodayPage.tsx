import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FastForward,
  HelpCircle,
  ShieldAlert,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { UndoToast } from '../components/ui/UndoToast';
import {
  type DemoDose,
  type DoseLogStatus,
  type EffectiveDoseStatus,
  type TimeOfDay,
} from '../data/demoDoses';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { useSafetyCheck } from '../context/SafetyCheckContext';
import { useDoseLogs, type DoseLogEntry } from '../context/DoseLogContext';
import { useSpeechFeedback } from '../hooks/useSpeechFeedback';
import { formatMedicineLineText } from '../lib/formatMedicineText';
import {
  formatMedicineScheduleNote,
  getDefaultTimesForCount,
  MEAL_OPTIONS,
  medicineNeedsTime,
  parseMedicineScheduleNote,
  validateUniqueTimes,
  WEEKDAY_OPTIONS,
  type MealOption,
  type WeekdayKey,
} from '../lib/prescriptionSchedule';
import { PatientSummaryCard } from '../components/today/PatientSummaryCard';
import { PillPicture } from '../components/today/PillPicture';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import {
  LowStockContextCard,
  NextAppointmentContextCard,
  SafetyContextCard,
} from '../components/layout/ContextCards';
import {
  getTranslation,
  translateFoodNote,
  translateOverallSafetyMessage,
  translateSafetyReason,
} from '../i18n';
import {
  buildDoseSpeechText,
  buildNextDoseAndWarningSpeech,
  buildWarningSpeechText,
} from '../lib/speech';
import { buildDeviceCalendarStrip, formatDateKeyReadable } from '../lib/historyStats';

const TIME_ORDER: TimeOfDay[] = ['morning', 'afternoon', 'evening', 'night'];

interface UndoSnapshot {
  doseId: string;
  previousLog: DoseLogEntry | undefined;
  message: string;
}

function MedicinePurposeLine({
  purpose,
  label,
}: {
  purpose?: string;
  label: string;
}) {
  const cleaned = purpose?.trim();
  if (!cleaned) return null;
  return (
    <p className="truncate type-caption text-muted">
      {label}: {cleaned}
    </p>
  );
}

function StatusBadge({
  status,
  label,
}: {
  status: EffectiveDoseStatus;
  label: string;
}) {
  if (status === 'taken') {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E8E6] bg-card px-3 py-1 type-caption font-semibold text-[#102B2C]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#067647]" aria-hidden="true" />
        <Check className="h-3.5 w-3.5 shrink-0 text-[#087F83]" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'missed') {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E8E6] bg-card px-3 py-1 type-caption font-semibold text-[#102B2C]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#B42318]" aria-hidden="true" />
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#B42318]" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'snoozed') {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E8E6] bg-card px-3 py-1 type-caption font-semibold text-[#102B2C]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#B54708]" aria-hidden="true" />
        <Clock className="h-3.5 w-3.5 shrink-0 text-[#B54708]" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (status === 'skipped') {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E8E6] bg-card px-3 py-1 type-caption font-medium text-[#3F5252]">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#667085]" aria-hidden="true" />
        <SkipForward className="h-3.5 w-3.5 shrink-0 text-[#667085]" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E8E6] bg-card px-3 py-1 type-caption font-medium text-[#3F5252]">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#667085]" aria-hidden="true" />
      <Clock className="h-3.5 w-3.5 shrink-0 text-[#667085]" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function TodayPage() {
  const { activeProfile, isSignedInMode, updateMedicineScheduleInActiveProfile } = useDemoFamily();
  const { language, announce } = useAppSettings();
  const { result: safetyResult, isLoading: safetyLoading } = useSafetyCheck();
  const {
    doses,
    logs,
    appMinutes,
    todayDateKey,
    appClockLabel,
    getTodayStatesForProfile,
    logDoseAction,
    restoreDoseLog,
    fastForwardOneHour,
  } = useDoseLogs();
  const {
    speakingId,
    notice: speechNotice,
    canFallbackToEnglish,
    speak,
    readFallbackInEnglish,
    dismissNotice,
  } = useSpeechFeedback();

  const t = getTranslation(language);
  const deviceToday = useMemo(() => new Date(), []);
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDateKey, setSelectedDateKey] = useState<string>(todayDateKey);

  const calendarAnchorDate = useMemo(() => {
    const shifted = new Date(deviceToday);
    shifted.setDate(shifted.getDate() + weekOffset * 7);
    return shifted;
  }, [deviceToday, weekOffset]);

  const todayCalendarDays = useMemo(
    () => buildDeviceCalendarStrip(calendarAnchorDate, 7, 3),
    [calendarAnchorDate],
  );

  const selectedDateLabel = useMemo(
    () => formatDateKeyReadable(selectedDateKey),
    [selectedDateKey],
  );

  const isViewingToday = selectedDateKey === todayDateKey;
  const isViewingFuture = selectedDateKey > todayDateKey;

  const loggedDateKeysForProfile = useMemo(() => {
    const set = new Set<string>();
    for (const entry of logs) {
      if (entry.profileId === activeProfile.id) {
        set.add(entry.dateKey);
      }
    }
    return set;
  }, [logs, activeProfile.id]);

  const selectedDayLogs = useMemo(
    () =>
      logs.filter(
        (entry) => entry.profileId === activeProfile.id && entry.dateKey === selectedDateKey,
      ),
    [logs, activeProfile.id, selectedDateKey],
  );

  const profileScheduledDoses = useMemo(
    () => doses.filter((d) => d.profileId === activeProfile.id),
    [doses, activeProfile.id],
  );

  const handleJumpToToday = () => {
    setWeekOffset(0);
    setSelectedDateKey(todayDateKey);
  };

  const [undoSnapshot, setUndoSnapshot] = useState<UndoSnapshot | null>(null);
  const [recentlyTakenId, setRecentlyTakenId] = useState<string | null>(null);

  // Inline "Set time" editor on Today for medicines saved without times
  const [settingTimeMedId, setSettingTimeMedId] = useState<string | null>(null);
  const [setTimeAsNeeded, setSetTimeAsNeeded] = useState(false);
  const [setTimeCount, setSetTimeCount] = useState<number>(1);
  const [setTimeValues, setSetTimeValues] = useState<string[]>(() => getDefaultTimesForCount(1));
  const [setTimeMeal, setSetTimeMeal] = useState<MealOption>('After food');
  const [setTimeDays, setSetTimeDays] = useState<WeekdayKey[]>([]);
  const [setTimeNote, setSetTimeNote] = useState('');
  const [setTimeError, setSetTimeError] = useState<string | null>(null);

  const profileStates = useMemo(
    () => getTodayStatesForProfile(activeProfile.id),
    [getTodayStatesForProfile, activeProfile.id],
  );

  // In-app fallback: doses currently due right now (works even without push permission)
  const dueNowStates = useMemo(() => {
    if (!isViewingToday) return [];
    return profileStates.filter((state) => {
      if (state.status !== 'pending' && state.status !== 'snoozed') return false;
      const diff = appMinutes - state.dose.scheduledMinutes;
      return diff >= 0 && diff < 120;
    });
  }, [isViewingToday, profileStates, appMinutes]);

  const medicinesNeedingTime = useMemo(() => {
    const scheduledNames = new Set(
      profileStates.map((s) => s.dose.medicineName.trim().toLowerCase()),
    );
    return activeProfile.medicines.filter((med) => {
      if (!medicineNeedsTime(med.scheduleNote)) return false;
      if (!isSignedInMode && scheduledNames.has(med.name.trim().toLowerCase())) return false;
      return true;
    });
  }, [activeProfile.medicines, profileStates, isSignedInMode]);

  const openSetTimeOnToday = (medId: string, currentScheduleNote: string) => {
    const parsed = parseMedicineScheduleNote(currentScheduleNote);
    const initialTimes = parsed.times.length > 0 ? parsed.times : getDefaultTimesForCount(1);
    setSettingTimeMedId(medId);
    setSetTimeAsNeeded(parsed.asNeeded);
    setSetTimeCount(Math.min(4, Math.max(1, initialTimes.length)));
    setSetTimeValues(initialTimes);
    setSetTimeMeal(parsed.meal);
    setSetTimeDays(parsed.days);
    setSetTimeNote(parsed.note);
    setSetTimeError(null);
  };

  const handleSaveTimeOnToday = async (medId: string) => {
    setSetTimeError(null);
    if (!setTimeAsNeeded) {
      const check = validateUniqueTimes(setTimeValues);
      if (!check.ok) {
        setSetTimeError(check.error || 'Each dose must have a different time.');
        return;
      }
    }

    const nextScheduleNote = formatMedicineScheduleNote({
      times: setTimeAsNeeded ? [] : setTimeValues,
      asNeeded: setTimeAsNeeded,
      meal: setTimeMeal,
      days: setTimeAsNeeded ? [] : setTimeDays,
      note: formatMedicineLineText(setTimeNote),
    });

    updateMedicineScheduleInActiveProfile(medId, nextScheduleNote);

    setSettingTimeMedId(null);
    announce('Saved medicine time.');
  };

  const nextDoseState = useMemo(
    () =>
      profileStates.find(
        (s) => s.status === 'pending' || s.status === 'snoozed',
      ) ?? null,
    [profileStates],
  );

  const takenCount = profileStates.filter((s) => s.status === 'taken').length;

  const formatStatusLabel = (
    status: EffectiveDoseStatus,
    displayTime: string | undefined,
    overdueMinutes: number,
    scheduledTimeLabel: string,
  ) => {
    if (status === 'taken') {
      return displayTime ? t.today.status.takenAt(displayTime) : t.today.status.taken;
    }
    if (status === 'missed') {
      return t.today.status.missed(overdueMinutes, scheduledTimeLabel);
    }
    if (status === 'snoozed') {
      return displayTime ? t.today.status.snoozedAt(displayTime) : t.today.status.snoozed;
    }
    if (status === 'skipped') {
      return displayTime ? t.today.status.skippedAt(displayTime) : t.today.status.skipped;
    }
    return t.today.status.dueToday;
  };

  const handleAction = (dose: DemoDose, nextStatus: DoseLogStatus) => {
    const previousLog = logDoseAction(dose, nextStatus);

    const actionMessage =
      nextStatus === 'taken'
        ? t.today.toast.taken(dose.medicineName)
        : nextStatus === 'snoozed'
          ? t.today.toast.snoozed(dose.medicineName)
          : t.today.toast.skipped(dose.medicineName);

    setUndoSnapshot({
      doseId: dose.id,
      previousLog,
      message: actionMessage,
    });

    if (nextStatus === 'taken') {
      setRecentlyTakenId(dose.id);
      window.setTimeout(() => setRecentlyTakenId(null), 320);
    }

    announce(actionMessage);
  };

  const handleUndo = () => {
    if (!undoSnapshot) return;
    restoreDoseLog(undoSnapshot.doseId, undoSnapshot.previousLog);
    announce(t.today.toast.undone);
    setUndoSnapshot(null);
  };

  const topUrgentReason = useMemo(() => {
    if (!safetyResult || safetyResult.reasons.length === 0) return null;
    return (
      safetyResult.reasons.find((r) => r.severity === 'red') ??
      safetyResult.reasons.find((r) => r.severity === 'yellow') ??
      safetyResult.reasons[0]
    );
  }, [safetyResult]);

  // Live banner synced with Safety screen (/check result) — clean white card + 1px hairline border + muted icon/dot
  const safetyBanner = useMemo(() => {
    if (safetyLoading && !safetyResult) {
      return {
        styles: 'border-[#E2E8E6] bg-card text-[#102B2C]',
        iconClass: 'text-[#667085]',
        Icon: HelpCircle,
        title: t.today.checkingSafety,
        summary: t.today.checkingSafetyBody,
        showDraftNotice: false,
        canListen: false,
      };
    }
    if (!safetyResult) return null;

    const firstReason = topUrgentReason
      ? translateSafetyReason(topUrgentReason, safetyResult.backendReachable, t)
      : null;
    const overallMessage = translateOverallSafetyMessage(safetyResult, t);
    const showDraftNotice = !t.safetyTranslationReviewed;

    if (safetyResult.status === 'red') {
      return {
        styles: 'border-[#E2E8E6] bg-card text-[#102B2C]',
        iconClass: 'text-[#B42318]',
        Icon: ShieldAlert,
        title: firstReason?.title || t.safety.badgeRed,
        summary: firstReason?.what || overallMessage,
        showDraftNotice,
        canListen: Boolean(topUrgentReason),
      };
    }
    if (safetyResult.status === 'yellow') {
      return {
        styles: 'border-[#E2E8E6] bg-card text-[#102B2C]',
        iconClass: 'text-[#B54708]',
        Icon: AlertTriangle,
        title: firstReason?.title || t.safety.badgeYellow,
        summary: firstReason?.what || overallMessage,
        showDraftNotice,
        canListen: Boolean(topUrgentReason),
      };
    }
    if (safetyResult.status === 'green') {
      return {
        styles: 'border-[#E2E8E6] bg-card text-[#102B2C]',
        iconClass: 'text-[#087F83]',
        Icon: Check,
        title: t.today.checkedMedicinesTitle,
        summary: overallMessage,
        showDraftNotice,
        canListen: false,
      };
    }
    return {
      styles: 'border-[#E2E8E6] bg-card text-[#102B2C]',
      iconClass: 'text-[#667085]',
      Icon: HelpCircle,
      title: firstReason?.title || t.safety.statusMessageUnreachable,
      summary: overallMessage,
      showDraftNotice,
      canListen: Boolean(topUrgentReason),
    };
  }, [safetyLoading, safetyResult, topUrgentReason, t]);

  const remainingCount = Math.max(0, profileStates.length - takenCount);
  const warningCount = (safetyResult?.reasons ?? []).filter(
    (r) => r.severity === 'red' || r.severity === 'yellow',
  ).length;
  const headerSummary: HeaderSummaryItem[] = [
    {
      label:
        remainingCount === 0
          ? 'All doses done today'
          : `${remainingCount} ${remainingCount === 1 ? 'dose' : 'doses'} left today`,
      tone: remainingCount === 0 ? 'safe' : 'neutral',
    },
    {
      label: nextDoseState
        ? `Next: ${nextDoseState.dose.medicineName} at ${nextDoseState.dose.timeLabel}`
        : 'No more doses today',
    },
    {
      label:
        !safetyResult || safetyResult.status === 'grey'
          ? 'Safety unchecked'
          : `${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`,
      tone:
        safetyResult?.status === 'red'
          ? 'danger'
          : safetyResult?.status === 'yellow'
            ? 'caution'
            : warningCount === 0 && safetyResult?.status === 'green'
              ? 'safe'
              : 'neutral',
    },
  ];

  return (
    <div className="space-y-8">
      {/* Frosted page header + summary strip + inline person chooser */}
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="type-caption font-bold text-accent-text">{selectedDateLabel}</p>
              <p className="mt-0.5 type-caption font-bold text-muted">
                {isViewingToday
                  ? t.today.dosesProgress(takenCount, profileStates.length, appClockLabel)
                  : isViewingFuture
                    ? `${profileScheduledDoses.length} scheduled medicines`
                    : `${selectedDayLogs.length} logged activities on this day`}
              </p>
              <h1 className="mt-1 type-display text-ink">{t.today.title}</h1>
            </div>

            {!isSignedInMode && isViewingToday && (
              <button
                type="button"
                onClick={fastForwardOneHour}
                aria-label="Fast-forward demo dose clock by 1 hour"
                className="inline-flex min-h-[48px] items-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-card"
              >
                <FastForward className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>{t.today.fastForward} · Demo</span>
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setWeekOffset((prev) => prev - 1)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-[12px] border border-border-subtle bg-card px-3 type-caption font-bold text-ink hover:bg-subtle"
                >
                  <ChevronLeft className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>Prev week</span>
                </button>
                <button
                  type="button"
                  onClick={() => setWeekOffset((prev) => prev + 1)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-[12px] border border-border-subtle bg-card px-3 type-caption font-bold text-ink hover:bg-subtle"
                >
                  <span>Next week</span>
                  <ChevronRight className="h-4 w-4 text-primary" aria-hidden="true" />
                </button>
                {(!isViewingToday || weekOffset !== 0) && (
                  <button
                    type="button"
                    onClick={handleJumpToToday}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[12px] bg-subtle px-3.5 type-caption font-bold text-accent-text hover:bg-card"
                  >
                    <Calendar className="h-4 w-4" aria-hidden="true" />
                    <span>Back to today</span>
                  </button>
                )}
              </div>

              <Link
                to="/app/history"
                className="inline-flex min-h-[44px] items-center rounded-[10px] px-2 type-caption font-bold text-accent-text underline underline-offset-4 hover:text-ink"
              >
                Browse older dates
              </Link>
            </div>

            <div
              role="group"
              aria-label="Choose a day to view activities"
              className="grid grid-cols-7 gap-1.5 sm:gap-2"
            >
              {todayCalendarDays.map((day) => {
                const isSelected = day.dateKey === selectedDateKey;
                const isActualToday = day.dateKey === todayDateKey;
                const hasActivity = loggedDateKeysForProfile.has(day.dateKey);

                return (
                  <button
                    key={day.dateKey}
                    type="button"
                    aria-pressed={isSelected}
                    aria-current={isActualToday ? 'date' : undefined}
                    onClick={() => setSelectedDateKey(day.dateKey)}
                    className={[
                      'flex flex-col items-center justify-center rounded-[14px] border px-1 py-2 text-center transition-colors',
                      isSelected
                        ? 'border-primary bg-primary text-on-primary'
                        : isActualToday
                          ? 'border-primary/60 bg-subtle text-ink hover:bg-card'
                          : 'border-border-subtle bg-card/85 text-ink hover:bg-subtle',
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'text-[11px] font-bold uppercase',
                        isSelected ? 'text-on-primary/90' : 'text-muted',
                      ].join(' ')}
                    >
                      {day.weekdayShort}
                    </span>
                    <span className="mt-0.5 font-display text-[1.15rem] font-normal leading-none">
                      {day.dayNumber}
                    </span>
                    <span
                      className={[
                        'mt-1 h-1.5 w-1.5 rounded-full',
                        hasActivity
                          ? isSelected
                            ? 'bg-on-primary'
                            : 'bg-primary'
                          : 'bg-transparent',
                      ].join(' ')}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      {speechNotice && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-subtle px-4 py-3 type-caption font-bold text-ink"
        >
          <span>{speechNotice}</span>
          <div className="flex flex-wrap items-center gap-2">
            {canFallbackToEnglish && (
              <button
                type="button"
                onClick={() => void readFallbackInEnglish()}
                className="inline-flex min-h-[48px] items-center justify-center rounded-[12px] bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
              >
                Read in English
              </button>
            )}
            <button
              type="button"
              onClick={dismissNotice}
              className="inline-flex min-h-[48px] items-center justify-center rounded-[12px] bg-canvas px-4 type-caption font-bold text-muted hover:bg-card"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="two-col-layout">
        <div className="min-w-0 space-y-6">
          {/* Persistent "Due now" in-app fallback banner (always works without push permission) */}
          {dueNowStates.length > 0 && (
            <section
              role="region"
              aria-label="Medicines due now"
              className="rounded-[24px] border-2 border-primary/45 bg-card p-5 shadow-[0_10px_28px_rgba(8,127,131,0.12)] space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 rounded-full bg-primary/12 px-3 py-1 type-caption font-bold text-primary">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  <span>Due now · {dueNowStates.length} medicine{dueNowStates.length === 1 ? '' : 's'}</span>
                </span>
                <Link
                  to="/app/offline"
                  className="type-caption font-bold text-primary underline"
                >
                  Notification settings
                </Link>
              </div>
              <ul className="space-y-2.5">
                {dueNowStates.map((state) => (
                  <li
                    key={`due-now-${state.dose.id}`}
                    className="flex flex-col gap-3 rounded-[18px] border border-border-subtle bg-canvas p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="type-body font-bold text-ink">{state.dose.medicineName}</p>
                      <p className="type-caption text-muted">
                        {state.dose.timeLabel} · {state.dose.foodInstruction}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleAction(state.dose, 'taken')}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        <span>Taken</span>
                      </button>
                      {state.canSnooze && (
                        <button
                          type="button"
                          onClick={() => handleAction(state.dose, 'snoozed')}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                        >
                          <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                          <span>Snooze 10 min</span>
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Patient card */}
          <PatientSummaryCard />

      {/* Live safety banner synced with POST /check */}
      {safetyBanner && (
        <section
          aria-label="Safety status"
          className={`rounded-[28px] border p-5 sm:p-6 ${safetyBanner.styles}`}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <safetyBanner.Icon
                className={`mt-0.5 h-5 w-5 shrink-0 ${safetyBanner.iconClass}`}
                aria-hidden="true"
              />
              <div className="max-w-[60ch] space-y-1.5">
                <h2 className="type-heading text-[#102B2C]">{safetyBanner.title}</h2>
                <p className="type-body text-[#3F5252]">{safetyBanner.summary}</p>
                {safetyBanner.showDraftNotice && (
                  <p className="inline-flex rounded-full border border-current/25 bg-card px-3 py-1 type-caption font-bold text-ink">
                    {t.draftTranslationNotice}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {safetyBanner.canListen && topUrgentReason && safetyResult && (
                <button
                  type="button"
                  onClick={() =>
                    void speak('today-warning', (lang) =>
                      buildWarningSpeechText(
                        topUrgentReason,
                        safetyResult.backendReachable,
                        lang,
                      ),
                    )
                  }
                  aria-pressed={speakingId === 'today-warning'}
                  aria-label={
                    speakingId === 'today-warning'
                      ? 'Stop reading top safety warning'
                      : 'Listen to top safety warning'
                  }
                  className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-current/30 bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
                >
                  {speakingId === 'today-warning' ? (
                    <VolumeX className="h-4 w-4 text-primary" aria-hidden="true" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-primary" aria-hidden="true" />
                  )}
                  <span>{speakingId === 'today-warning' ? 'Stop' : 'Listen'}</span>
                </button>
              )}

              <Link
                to="/app/safety"
                className="inline-flex min-h-[48px] shrink-0 items-center justify-center rounded-full border border-current/30 bg-card px-5 type-caption font-bold text-ink no-underline hover:bg-canvas"
              >
                {t.today.openSafetyWarnings}
              </Link>
            </div>
          </div>
        </section>
      )}

      {!isViewingToday ? (
        <section
          aria-labelledby="selected-day-activity-heading"
          className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-7 space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="type-caption font-bold text-accent-text">
                {isViewingFuture ? 'Planned schedule' : 'Day activity'}
              </p>
              <h2 id="selected-day-activity-heading" className="type-heading text-ink">
                {selectedDateLabel}
              </h2>
            </div>

            <button
              type="button"
              onClick={handleJumpToToday}
              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
            >
              <Calendar className="h-4 w-4" aria-hidden="true" />
              <span>Back to today</span>
            </button>
          </div>

          {isViewingFuture ? (
            profileScheduledDoses.length === 0 ? (
              <p className="type-body text-muted">
                No scheduled medicines yet for {activeProfile.shortName}.
              </p>
            ) : (
              <ul className="space-y-3">
                {profileScheduledDoses.map((dose) => (
                  <li
                    key={dose.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-canvas p-4"
                  >
                    <div className="flex items-center gap-3">
                      <PillPicture shape={dose.pillShape} />
                      <div>
                        <p className="type-body font-bold text-ink">{dose.medicineName}</p>
                        <p className="type-caption text-muted">
                          {dose.timeLabel} · {dose.doseDetail}
                        </p>
                      </div>
                    </div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-card px-3 py-1 type-caption font-bold text-muted">
                      <Clock className="h-4 w-4" aria-hidden="true" />
                      <span>Scheduled</span>
                    </span>
                  </li>
                ))}
              </ul>
            )
          ) : selectedDayLogs.length === 0 ? (
            <div className="space-y-3 rounded-[20px] border border-border-subtle bg-canvas p-5">
              <p className="type-body font-bold text-ink">No doses were logged on this date.</p>
              <p className="type-caption text-muted">
                You can browse older dates and yearly records anytime on History.
              </p>
              <Link
                to="/app/history"
                className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink no-underline hover:bg-subtle"
              >
                Open dose history
              </Link>
            </div>
          ) : (
            <ul className="space-y-3">
              {selectedDayLogs.map((entry, idx) => (
                <li
                  key={`${entry.doseId}-${entry.timestamp}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-canvas p-4"
                >
                  <div>
                    <p className="type-body font-bold text-ink">{entry.medicineName}</p>
                    <p className="type-caption text-muted">Logged time: {entry.displayTime}</p>
                  </div>
                  <StatusBadge
                    status={entry.status}
                    label={formatStatusLabel(entry.status, entry.displayTime, 0, entry.displayTime)}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
      <>
      {/* Next-dose card: answers "What do I take now?" */}
      <section
        aria-labelledby="next-dose-heading"
        className="rounded-[28px] border border-border-subtle bg-subtle p-6 sm:p-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="type-caption font-bold text-primary">{t.today.whatToTakeNow}</p>

          <button
            type="button"
            onClick={() =>
              void speak('next-dose-card', (lang) =>
                buildNextDoseAndWarningSpeech(
                  activeProfile.shortName,
                  nextDoseState?.dose ?? null,
                  safetyResult,
                  lang,
                ),
              )
            }
            aria-pressed={speakingId === 'next-dose-card'}
            aria-label={
              speakingId === 'next-dose-card'
                ? 'Stop reading next dose'
                : 'Listen to next dose'
            }
            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
          >
            {speakingId === 'next-dose-card' ? (
              <VolumeX className="h-4 w-4 text-primary" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4 text-primary" aria-hidden="true" />
            )}
            <span>{speakingId === 'next-dose-card' ? 'Stop' : 'Listen'}</span>
          </button>
        </div>

        {nextDoseState ? (
          <div className="mt-3 space-y-5">
            <div className="flex flex-wrap items-start gap-4">
              <PillPicture shape={nextDoseState.dose.pillShape} />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 id="next-dose-heading" className="type-heading text-ink">
                    {nextDoseState.dose.medicineName}
                  </h2>
                  <StatusBadge
                    status={nextDoseState.status}
                    label={formatStatusLabel(
                      nextDoseState.status,
                      nextDoseState.log?.displayTime,
                      nextDoseState.overdueMinutes,
                      nextDoseState.dose.timeLabel,
                    )}
                  />
                </div>
                <MedicinePurposeLine
                  purpose={nextDoseState.dose.purpose}
                  label={t.today.medicinePurpose ?? 'For'}
                />
                <p className="type-body text-ink">
                  {nextDoseState.dose.timeLabel} · {nextDoseState.dose.doseDetail}
                </p>
                <p className="max-w-[60ch] type-caption text-muted">
                  {translateFoodNote(nextDoseState.dose.foodInstruction, t)}
                </p>
              </div>
            </div>

            {nextDoseState.status !== 'missed' && (
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleAction(nextDoseState.dose, 'taken')}
                  className="inline-flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover sm:flex-none"
                >
                  <Check className="h-5 w-5" aria-hidden="true" />
                  <span>{t.today.iTookIt}</span>
                </button>
                {nextDoseState.canSnooze && (
                  <button
                    type="button"
                    onClick={() => handleAction(nextDoseState.dose, 'snoozed')}
                    className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink hover:bg-canvas"
                  >
                    {t.today.snooze15}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleAction(nextDoseState.dose, 'skipped')}
                  className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-muted hover:bg-canvas"
                >
                  {t.today.skipThisDose}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-1">
            <h2 id="next-dose-heading" className="type-heading text-safe-fg">
              {t.today.allDoneHeading}
            </h2>
            <p className="max-w-[60ch] type-body text-muted">
              {t.today.allDoneBody(activeProfile.shortName)}
            </p>
          </div>
        )}
      </section>

      {/* Medicines without a scheduled time yet (no reminders / never Missed until time is set) */}
      {medicinesNeedingTime.length > 0 && !activeProfile.isChildManaged && (
        <section
          aria-labelledby="unset-time-meds-heading"
          className="rounded-[24px] border border-border-subtle bg-card p-5 space-y-3"
        >
          <h2 id="unset-time-meds-heading" className="type-heading text-ink">
            Medicines without a set time
          </h2>
          <ul className="space-y-3">
            {medicinesNeedingTime.map((med) => {
              const isEditingThis = settingTimeMedId === med.id;
              return (
                <li
                  key={med.id}
                  className="rounded-[18px] border border-border-subtle bg-canvas p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="type-body font-bold text-ink">{med.name}</p>
                      {med.scheduleNote && (
                        <p className="type-caption text-muted">{med.scheduleNote}</p>
                      )}
                    </div>
                    {!isEditingThis && (
                      <button
                        type="button"
                        onClick={() => openSetTimeOnToday(med.id, med.scheduleNote)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-primary bg-subtle px-4 type-caption font-bold text-primary hover:bg-card"
                      >
                        <Clock className="h-4 w-4" aria-hidden="true" />
                        <span>Set time</span>
                      </button>
                    )}
                  </div>

                  {isEditingThis && (
                    <div className="space-y-3 border-t border-border-subtle pt-3">
                      <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3">
                        <span className="type-caption font-bold text-ink">Only when needed</span>
                        <input
                          type="checkbox"
                          checked={setTimeAsNeeded}
                          onChange={(e) => {
                            setSetTimeAsNeeded(e.target.checked);
                            setSetTimeError(null);
                          }}
                          className="h-5 w-5 accent-[#0E7C86]"
                        />
                      </label>

                      {!setTimeAsNeeded && (
                        <>
                          <div className="grid grid-cols-4 gap-2">
                            {[1, 2, 3, 4].map((n) => (
                              <button
                                key={n}
                                type="button"
                                aria-pressed={setTimeCount === n}
                                onClick={() => {
                                  setSetTimeCount(n);
                                  const defs = getDefaultTimesForCount(n);
                                  setSetTimeValues((prev) => defs.map((d, i) => prev[i] || d));
                                }}
                                className={[
                                  'min-h-[44px] rounded-[12px] border type-caption font-bold',
                                  setTimeCount === n
                                    ? 'border-primary bg-primary text-on-primary'
                                    : 'border-border-subtle bg-card text-ink',
                                ].join(' ')}
                              >
                                {n}
                              </button>
                            ))}
                          </div>

                          <div className="grid gap-2.5 sm:grid-cols-2">
                            {setTimeValues.map((tVal, tIdx) => (
                              <div key={`today-time-${med.id}-${tIdx}`}>
                                <label
                                  htmlFor={`today-time-input-${med.id}-${tIdx}`}
                                  className="block type-caption font-bold text-muted"
                                >
                                  Dose {tIdx + 1} time
                                </label>
                                <input
                                  id={`today-time-input-${med.id}-${tIdx}`}
                                  type="time"
                                  value={tVal}
                                  onChange={(e) => {
                                    setSetTimeError(null);
                                    setSetTimeValues((prev) =>
                                      prev.map((x, i) => (i === tIdx ? e.target.value : x)),
                                    );
                                  }}
                                  className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body font-bold text-ink"
                                />
                              </div>
                            ))}
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              aria-pressed={setTimeDays.length === 0}
                              onClick={() => setSetTimeDays([])}
                              className={[
                                'min-h-[44px] rounded-full border px-3.5 type-caption font-bold',
                                setTimeDays.length === 0
                                  ? 'border-primary bg-primary text-on-primary'
                                  : 'border-border-subtle bg-card text-ink',
                              ].join(' ')}
                            >
                              Every day
                            </button>
                            {WEEKDAY_OPTIONS.map((day) => {
                              const active = setTimeDays.includes(day);
                              return (
                                <button
                                  key={day}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() =>
                                    setSetTimeDays((prev) =>
                                      prev.includes(day)
                                        ? prev.filter((d) => d !== day)
                                        : [...prev, day],
                                    )
                                  }
                                  className={[
                                    'min-h-[44px] min-w-[44px] rounded-full border px-3 type-caption font-bold',
                                    active
                                      ? 'border-primary bg-primary text-on-primary'
                                      : 'border-border-subtle bg-card text-ink',
                                  ].join(' ')}
                                >
                                  {day}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}

                      <div className="flex flex-wrap gap-2">
                        {MEAL_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            aria-pressed={setTimeMeal === opt}
                            onClick={() => setSetTimeMeal(opt)}
                            className={[
                              'min-h-[44px] rounded-full border px-3.5 type-caption font-bold',
                              setTimeMeal === opt
                                ? 'border-primary bg-primary text-on-primary'
                                : 'border-border-subtle bg-card text-ink',
                            ].join(' ')}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>

                      {setTimeError && (
                        <p role="alert" className="type-caption font-bold text-danger-fg">
                          {setTimeError}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveTimeOnToday(med.id)}
                          className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                        >
                          Save schedule
                        </button>
                        <button
                          type="button"
                          onClick={() => setSettingTimeMedId(null)}
                          className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-muted hover:text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Signature "Today" day path: morning to night */}
      <section aria-labelledby="day-path-heading" className="space-y-5">
        <div>
          <h2 id="day-path-heading" className="type-heading text-ink">
            {t.today.dayPathHeading}
          </h2>
          <p className="mt-1 max-w-[62ch] type-caption text-muted">
            {t.today.dayPathSubtitle}
          </p>
        </div>

        <ol className="relative space-y-6 border-l-2 border-border-subtle pl-5 sm:pl-7">
          {TIME_ORDER.map((period) => {
            const periodStates = profileStates.filter((s) => s.dose.timeOfDay === period);
            if (periodStates.length === 0) return null;
            const meta = t.today.periods[period];

            return (
              <li key={period} className="relative space-y-3">
                <span
                  className="absolute -left-[29px] top-1.5 h-3.5 w-3.5 rounded-full border-2 border-primary bg-canvas sm:-left-[37px]"
                  aria-hidden="true"
                />

                <div className="flex flex-wrap items-baseline gap-2">
                  <h3 className="type-heading text-ink">{meta.label}</h3>
                  <span className="type-caption text-muted">{meta.window}</span>
                </div>

                <div className="space-y-3">
                  {periodStates.map((state) => {
                    const { dose } = state;
                    const isTaken = state.status === 'taken';
                    const isTicking = recentlyTakenId === dose.id;
                    const doseSpeechId = `dose-${dose.id}`;
                    const isReadingThisDose = speakingId === doseSpeechId;

                    return (
                      <article
                        key={dose.id}
                        className={[
                          'rounded-[28px] border border-border-subtle bg-card p-5 transition-colors',
                          isTicking ? 'animate-dose-tick' : '',
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-start gap-4">
                          <PillPicture shape={dose.pillShape} />

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="type-caption font-bold text-primary">
                                {dose.timeLabel}
                              </p>
                              <div className="flex flex-wrap items-center gap-2">
                                <StatusBadge
                                  status={state.status}
                                  label={formatStatusLabel(
                                    state.status,
                                    state.log?.displayTime,
                                    state.overdueMinutes,
                                    dose.timeLabel,
                                  )}
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    void speak(doseSpeechId, (lang) =>
                                      buildDoseSpeechText(activeProfile.shortName, dose, lang),
                                    )
                                  }
                                  aria-pressed={isReadingThisDose}
                                  aria-label={
                                    isReadingThisDose
                                      ? `Stop reading ${dose.medicineName}`
                                      : `Listen to ${dose.medicineName}`
                                  }
                                  className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-ink hover:bg-subtle"
                                >
                                  {isReadingThisDose ? (
                                    <VolumeX className="h-4 w-4 text-primary" aria-hidden="true" />
                                  ) : (
                                    <Volume2 className="h-4 w-4 text-primary" aria-hidden="true" />
                                  )}
                                  <span>{isReadingThisDose ? 'Stop' : 'Listen'}</span>
                                </button>
                              </div>
                            </div>

                            <h4 className="font-display text-[1.375rem] font-semibold leading-tight tracking-[-0.015em] text-ink">
                              {dose.medicineName}
                            </h4>
                            <MedicinePurposeLine
                              purpose={dose.purpose}
                              label={t.today.medicinePurpose ?? 'For'}
                            />
                            <p className="type-body text-ink">{dose.doseDetail}</p>
                            <p className="max-w-[60ch] type-caption text-muted">
                              {translateFoodNote(dose.foodInstruction, t)}
                            </p>
                          </div>
                        </div>

                        {!isTaken && state.status !== 'missed' && (
                          <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-border-subtle pt-4">
                            <button
                              type="button"
                              onClick={() => handleAction(dose, 'taken')}
                              className="inline-flex min-h-[56px] flex-1 items-center justify-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover sm:flex-none"
                            >
                              <Check className="h-5 w-5" aria-hidden="true" />
                              <span>{t.today.iTookIt}</span>
                            </button>
                            {state.canSnooze && (
                              <button
                                type="button"
                                onClick={() => handleAction(dose, 'snoozed')}
                                className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                              >
                                {t.today.snooze15}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleAction(dose, 'skipped')}
                              className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-muted hover:bg-subtle"
                            >
                              {t.today.skipShort}
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ol>

        {profileStates.length === 0 && (
          <div className="space-y-3 rounded-[24px] bg-card p-6">
            <h3 className="type-heading text-ink">No doses scheduled today</h3>
            <p className="type-body text-muted">
              Add a medicine to build {activeProfile.shortName}&apos;s daily schedule.
            </p>
            <Link
              to="/app/medicines"
              className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
            >
              Add a medicine
            </Link>
          </div>
        )}
      </section>
      </>
      )}
        </div>

        {/* Right-hand context rail (320px at >=1100px, stacks below on phones) */}
        <aside aria-label="Today context" className="space-y-4">
          <SafetyContextCard />
          <NextAppointmentContextCard />
          <LowStockContextCard />
        </aside>
      </div>

      {/* Undo toast */}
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
