import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Calendar,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  FolderHeart,
  Loader2,
  ShieldAlert,
  SkipForward,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useDoseLogs } from '../context/DoseLogContext';
import { usePageSpeechData } from '../context/PageSpeechContext';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import { getTranslation } from '../i18n';
import {
  loadHealthTimelineForPerson,
  type HealthTimelineEvent,
} from '../lib/confirmedHealthProfile';
import { readProfileUpdatesForProfile } from './HealthProfilePage';
import {
  computeLast30DaysLine,
  computeMonthlyOnTimeBars,
  computeStatusBreakdown,
  computeStreaks,
  computeTimeOfDayBars,
  filterLogsByRange,
  formatDateKeyReadable,
  HISTORY_CHART_PALETTE,
  shiftDateKey,
  type HistoryRange,
} from '../lib/historyStats';
import type { TimeOfDay } from '../data/demoDoses';

const RANGE_OPTIONS: { id: HistoryRange; label: string }[] = [
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];

export function HistoryPage() {
  const { user, handleSessionExpired } = useAuth();
  const { language } = useAppSettings();
  const t = getTranslation(language);
  const tl = t.medicalReports.timeline;
  const tr = t.medicalReports;

  const { activeProfile, isSignedInMode } = useDemoFamily();
  const { doses, logs, todayDateKey } = useDoseLogs();
  const { updatePageSpeechData } = usePageSpeechData();

  const [range, setRange] = useState<HistoryRange>('month');
  const [selectedDateKey, setSelectedDateKey] = useState<string>(todayDateKey);
  const [timelineEvents, setTimelineEvents] = useState<HealthTimelineEvent[]>([]);
  const [timelineLoading, setTimelineLoading] = useState<boolean>(false);
  const isDemo = !isSignedInMode;

  useEffect(() => {
    if (!isSignedInMode || !user) {
      setTimelineEvents([]);
      setTimelineLoading(false);
      return;
    }

    let cancelled = false;
    setTimelineLoading(true);
    const targetUserId = activeProfile.ownerUserId || user.id;
    const familyMemberId = activeProfile.childProfileId ?? null;
    const includeReports = activeProfile.isReadOnlyShared
      ? Boolean(activeProfile.shareRecords)
      : true;
    const includeConditions = activeProfile.isReadOnlyShared
      ? Boolean(activeProfile.shareProfile || activeProfile.shareRecords)
      : true;

    void loadHealthTimelineForPerson({
      targetUserId,
      familyMemberId,
      includeReports,
      includeConditions,
    }).then((res) => {
      if (cancelled) return;
      if (res.sessionExpired) void handleSessionExpired();
      setTimelineEvents(res.events);
      setTimelineLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [
    isSignedInMode,
    user,
    activeProfile.ownerUserId,
    activeProfile.childProfileId,
    activeProfile.isReadOnlyShared,
    activeProfile.shareRecords,
    activeProfile.shareProfile,
    handleSessionExpired,
  ]);

  const profileLogs = useMemo(
    () => logs.filter((entry) => entry.profileId === activeProfile.id),
    [logs, activeProfile.id],
  );

  const profileUpdates = useMemo(
    () => readProfileUpdatesForProfile(activeProfile.id),
    [activeProfile.id, activeProfile.allergies, activeProfile.conditions, activeProfile.kidneyNotes, activeProfile.liverNotes],
  );

  const selectedDateLogs = useMemo(
    () => profileLogs.filter((entry) => entry.dateKey === selectedDateKey),
    [profileLogs, selectedDateKey],
  );

  const selectedDateLabel = useMemo(
    () => formatDateKeyReadable(selectedDateKey),
    [selectedDateKey],
  );

  const selectableYears = useMemo(() => {
    const currentYear = Number(todayDateKey.slice(0, 4)) || new Date().getFullYear();
    const years = new Set<number>();
    for (let y = currentYear; y >= currentYear - 5; y--) {
      years.add(y);
    }
    for (const entry of profileLogs) {
      const y = Number(entry.dateKey.slice(0, 4));
      if (!Number.isNaN(y) && y >= 2000 && y <= currentYear) {
        years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [profileLogs, todayDateKey]);

  const handleYearChange = (nextYear: string) => {
    const monthDay = selectedDateKey.slice(4); // -MM-DD
    const candidate = `${nextYear}${monthDay}`;
    setSelectedDateKey(candidate > todayDateKey ? todayDateKey : candidate);
  };

  const rangeLogs = useMemo(
    () => filterLogsByRange(profileLogs, range, todayDateKey),
    [profileLogs, range, todayDateKey],
  );

  const dosePeriodLookup = useMemo(() => {
    const map: Record<string, TimeOfDay> = {};
    for (const d of doses) {
      if (d.profileId === activeProfile.id) {
        map[d.id] = d.timeOfDay;
      }
    }
    return map;
  }, [doses, activeProfile.id]);

  const breakdown = useMemo(() => computeStatusBreakdown(rangeLogs), [rangeLogs]);
  const streaks = useMemo(
    () => computeStreaks(profileLogs, todayDateKey),
    [profileLogs, todayDateKey],
  );
  const monthlyBars = useMemo(() => computeMonthlyOnTimeBars(rangeLogs, 12), [rangeLogs]);
  const timeOfDayBars = useMemo(
    () => computeTimeOfDayBars(rangeLogs, dosePeriodLookup),
    [rangeLogs, dosePeriodLookup],
  );
  const last30Days = useMemo(
    () => computeLast30DaysLine(profileLogs, todayDateKey),
    [profileLogs, todayDateKey],
  );
  const loggedLast30Days = useMemo(
    () => last30Days.filter((p) => p.onTimePercent !== null),
    [last30Days],
  );

  useEffect(() => {
    updatePageSpeechData({
      historyOnTimePercent: breakdown.onTimePercent,
      historyCurrentStreak: streaks.currentStreak,
      historyTotalLogs: breakdown.total,
    });
  }, [breakdown.onTimePercent, breakdown.total, streaks.currentStreak, updatePageSpeechData]);

  const headerSummary: HeaderSummaryItem[] =
    breakdown.total === 0
      ? [{ label: 'No saved dose logs yet' }]
      : [
          { label: `${breakdown.onTimePercent}% taken on time` },
          {
            label: `Current streak: ${streaks.currentStreak} ${streaks.currentStreak === 1 ? 'day' : 'days'}`,
          },
          {
            label: `${breakdown.total} logged ${breakdown.total === 1 ? 'dose' : 'doses'}`,
          },
        ];

  // Donut segments (radius 56, circumference ~ 351.86)
  const donutRadius = 56;
  const donutCirc = 2 * Math.PI * donutRadius;
  const donutSegments = useMemo(() => {
    const items = [
      {
        key: 'taken',
        label: 'Taken',
        count: breakdown.taken,
        fill: HISTORY_CHART_PALETTE.taken,
        patternId: 'hist-pat-taken',
        patternLabel: 'Solid teal',
      },
      {
        key: 'snoozed',
        label: 'Snoozed',
        count: breakdown.snoozed,
        fill: HISTORY_CHART_PALETTE.snoozed,
        patternId: 'hist-pat-snoozed',
        patternLabel: 'Diagonal sea green',
      },
      {
        key: 'skipped',
        label: 'Skipped',
        count: breakdown.skipped,
        fill: HISTORY_CHART_PALETTE.skipped,
        patternId: 'hist-pat-skipped',
        patternLabel: 'Dotted blue',
      },
      {
        key: 'missed',
        label: 'Missed',
        count: breakdown.missed,
        fill: HISTORY_CHART_PALETTE.missed,
        patternId: 'hist-pat-missed',
        patternLabel: 'Crosshatch deep teal',
      },
    ];

    let offset = 0;
    return items.map((item) => {
      const fraction = breakdown.total > 0 ? item.count / breakdown.total : 0;
      const length = fraction * donutCirc;
      const seg = {
        ...item,
        percent: breakdown.total > 0 ? Math.round(fraction * 100) : 0,
        dashArray: `${length.toFixed(2)} ${(donutCirc - length).toFixed(2)}`,
        dashOffset: -offset,
      };
      offset += length;
      return seg;
    });
  }, [breakdown, donutCirc]);

  // 30-day SVG line polyline segments (breaks gaps on unlogged days instead of inventing values)
  const linePaths = useMemo(() => {
    const paths: string[] = [];
    let currentPath: string[] = [];
    const totalPoints = Math.max(1, last30Days.length - 1);

    last30Days.forEach((pt, idx) => {
      if (pt.onTimePercent === null) {
        if (currentPath.length > 1) {
          paths.push(currentPath.join(' '));
        }
        currentPath = [];
        return;
      }
      const x = 36 + (idx / totalPoints) * 484;
      const y = 166 - (pt.onTimePercent / 100) * 136;
      currentPath.push(`${currentPath.length === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
    });

    if (currentPath.length > 1) {
      paths.push(currentPath.join(' '));
    }
    return paths;
  }, [last30Days]);

  const maxTimeOfDayTotal = useMemo(
    () => Math.max(1, ...timeOfDayBars.map((b) => b.total)),
    [timeOfDayBars],
  );

  return (
    <div className="history-fade-in space-y-8">
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="type-display text-ink">
                  Dose <em className="italic text-accent-text">history</em>
                </h1>
                {isDemo && (
                  <span className="inline-flex items-center rounded-full bg-subtle px-3.5 py-1 type-caption font-bold text-accent-text">
                    Sample data
                  </span>
                )}
              </div>
              <p className="max-w-[56ch] type-body text-muted">
                Real charts and streaks built from {activeProfile.shortName}&apos;s saved dose logs.
              </p>
            </div>

            <div
              role="group"
              aria-label="Filter history time range"
              className="flex flex-wrap items-center gap-2"
            >
              {RANGE_OPTIONS.map((opt) => {
                const active = range === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRange(opt.id)}
                    aria-pressed={active}
                    className={[
                      'inline-flex min-h-[48px] items-center justify-center rounded-full border px-5 type-caption font-bold transition-colors',
                      active
                        ? 'border-primary bg-primary text-on-primary'
                        : 'border-border-subtle bg-card text-ink hover:bg-subtle',
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      {/* Jump to any past date or year to inspect real logged activities */}
      <section aria-labelledby="history-date-lookup-heading" className="glass-card space-y-5 p-6 sm:p-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <p className="type-caption font-bold text-accent-text">Any date or year</p>
            <h2 id="history-date-lookup-heading" className="type-heading text-ink">
              Check activities by date
            </h2>
            <p className="type-caption text-muted">
              Pick any day or jump back to an earlier year to see what was logged for{' '}
              {activeProfile.shortName}.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            <div>
              <label htmlFor="history-year-select" className="block text-[12px] font-bold text-muted">
                Year
              </label>
              <select
                id="history-year-select"
                value={selectedDateKey.slice(0, 4)}
                onChange={(e) => handleYearChange(e.target.value)}
                className="mt-1 min-h-[48px] rounded-[14px] border border-border-subtle bg-card px-3 type-caption font-bold text-ink"
              >
                {selectableYears.map((yr) => (
                  <option key={yr} value={String(yr)}>
                    {yr}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="history-date-picker" className="block text-[12px] font-bold text-muted">
                Date
              </label>
              <input
                id="history-date-picker"
                type="date"
                max={todayDateKey}
                value={selectedDateKey}
                onChange={(e) => {
                  if (e.target.value) {
                    setSelectedDateKey(e.target.value);
                  }
                }}
                className="mt-1 min-h-[48px] rounded-[14px] border border-border-subtle bg-card px-3 type-caption font-bold text-ink"
              />
            </div>

            <button
              type="button"
              onClick={() => setSelectedDateKey((prev) => shiftDateKey(prev, -1))}
              className="inline-flex min-h-[48px] items-center gap-1 rounded-[14px] border border-border-subtle bg-card px-3 type-caption font-bold text-ink hover:bg-subtle"
            >
              <ChevronLeft className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>Prev day</span>
            </button>

            <button
              type="button"
              disabled={selectedDateKey >= todayDateKey}
              onClick={() =>
                setSelectedDateKey((prev) => {
                  const next = shiftDateKey(prev, 1);
                  return next > todayDateKey ? todayDateKey : next;
                })
              }
              className="inline-flex min-h-[48px] items-center gap-1 rounded-[14px] border border-border-subtle bg-card px-3 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-45"
            >
              <span>Next day</span>
              <ChevronRight className="h-4 w-4 text-primary" aria-hidden="true" />
            </button>

            {selectedDateKey !== todayDateKey && (
              <button
                type="button"
                onClick={() => setSelectedDateKey(todayDateKey)}
                className="inline-flex min-h-[48px] items-center gap-1.5 rounded-[14px] bg-subtle px-3.5 type-caption font-bold text-accent-text hover:bg-card"
              >
                <Calendar className="h-4 w-4" aria-hidden="true" />
                <span>Today</span>
              </button>
            )}
          </div>
        </div>

        <div className="space-y-3 border-t border-border-subtle pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-body font-bold text-ink">{selectedDateLabel}</h3>
            <span className="type-caption font-bold text-muted">
              {selectedDateLogs.length}{' '}
              {selectedDateLogs.length === 1 ? 'activity logged' : 'activities logged'}
            </span>
          </div>

          {selectedDateLogs.length === 0 ? (
            <p className="rounded-[18px] border border-border-subtle bg-canvas px-4 py-3.5 type-caption text-muted">
              No doses were logged on this date.
            </p>
          ) : (
            <ul className="grid gap-2.5 sm:grid-cols-2">
              {selectedDateLogs.map((entry, idx) => (
                <li
                  key={`${entry.doseId}-${entry.timestamp}-${idx}`}
                  className="flex items-center justify-between gap-3 rounded-[18px] border border-border-subtle bg-canvas px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate type-body font-bold text-ink">{entry.medicineName}</p>
                    <p className="type-caption text-muted">{entry.displayTime}</p>
                  </div>
                  <span
                    className={[
                      'inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[12px] font-bold capitalize',
                      entry.status === 'taken'
                        ? 'bg-safe-bg text-safe-fg'
                        : entry.status === 'missed'
                          ? 'bg-danger-bg text-danger-fg'
                          : entry.status === 'snoozed'
                            ? 'bg-caution-bg text-caution-fg'
                            : 'bg-unknown-bg text-unknown-fg',
                    ].join(' ')}
                  >
                    {entry.status === 'taken' ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : entry.status === 'missed' ? (
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : entry.status === 'snoozed' ? (
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{entry.status}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {profileLogs.length === 0 ? (
        <section
          aria-labelledby="empty-history-heading"
          className="glass-card space-y-4 p-6 sm:p-8"
        >
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-[16px] bg-subtle text-accent-text">
            <CalendarClock className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 id="empty-history-heading" className="type-heading text-ink">
            No dose logs yet for {activeProfile.shortName}
          </h2>
          <p className="max-w-[58ch] type-body text-muted">
            History charts appear automatically once doses are marked taken, snoozed, or skipped on
            Today. Nothing is invented when logs are empty.
          </p>
          <Link
            to="/app/today"
            className="inline-flex min-h-[52px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            <span>Open Today</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </section>
      ) : (
        <div className="space-y-8">
          {/* Streak & summary numbers */}
          <section aria-labelledby="streaks-heading" className="grid gap-4 sm:grid-cols-3">
            <h2 id="streaks-heading" className="sr-only">
              Streaks and on-time summary
            </h2>

            <article className="glass-card p-6 space-y-1.5">
              <p className="type-caption font-bold text-accent-text">Current streak</p>
              <p className="font-display text-[2.5rem] font-normal leading-none text-ink">
                {streaks.currentStreak}{' '}
                <span className="type-body font-sans text-muted">
                  {streaks.currentStreak === 1 ? 'day' : 'days'}
                </span>
              </p>
              <p className="type-caption text-muted">
                Consecutive days with every logged dose taken.
              </p>
            </article>

            <article className="glass-card p-6 space-y-1.5">
              <p className="type-caption font-bold text-accent-text">Best streak</p>
              <p className="font-display text-[2.5rem] font-normal leading-none text-ink">
                {streaks.bestStreak}{' '}
                <span className="type-body font-sans text-muted">
                  {streaks.bestStreak === 1 ? 'day' : 'days'}
                </span>
              </p>
              <p className="type-caption text-muted">
                Longest run across all saved logs for {activeProfile.shortName}.
              </p>
            </article>

            <article className="glass-card p-6 space-y-1.5">
              <p className="type-caption font-bold text-accent-text">Taken on time</p>
              <p className="font-display text-[2.5rem] font-normal leading-none text-ink">
                {breakdown.onTimePercent}%
              </p>
              <p className="type-caption text-muted">
                {breakdown.taken} of {breakdown.total} logged doses in this view.
              </p>
            </article>
          </section>

          {rangeLogs.length === 0 ? (
            <section className="glass-card p-6 space-y-2">
              <h2 className="type-heading text-ink">No logs in this time range</h2>
              <p className="type-body text-muted">
                Switch to Month or Year above to view older saved logs for {activeProfile.shortName}.
              </p>
            </section>
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              {/* 1. Doses on time by month (bar chart) */}
              <section
                aria-labelledby="monthly-bars-heading"
                className="glass-card flex flex-col justify-between gap-5 p-6"
              >
                <div className="space-y-1.5">
                  <h2 id="monthly-bars-heading" className="type-heading text-ink">
                    Doses on time, <em className="italic text-accent-text">by month</em>
                  </h2>
                  <p className="type-caption text-muted">
                    {monthlyBars.length === 1
                      ? `${monthlyBars[0].label}: ${monthlyBars[0].onTimePercent}% taken (${monthlyBars[0].taken} of ${monthlyBars[0].total}).`
                      : `Showing ${monthlyBars.length} months with saved logs, from ${monthlyBars[0]?.label} to ${monthlyBars[monthlyBars.length - 1]?.label}.`}
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <svg
                    viewBox={`0 0 ${Math.max(320, monthlyBars.length * 84 + 44)} 200`}
                    role="img"
                    aria-label={`Bar chart of doses taken on time by month for ${activeProfile.shortName}`}
                    className="block h-auto min-w-[280px] w-full"
                  >
                    <defs>
                      <pattern
                        id="hist-month-stripe"
                        width="8"
                        height="8"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                      >
                        <rect width="8" height="8" fill={HISTORY_CHART_PALETTE.taken} />
                        <line
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="8"
                          stroke="#FFFFFF"
                          strokeOpacity="0.24"
                          strokeWidth="2"
                        />
                      </pattern>
                    </defs>

                    {[0, 50, 100].map((pct) => {
                      const y = 160 - (pct / 100) * 124;
                      return (
                        <g key={pct}>
                          <line
                            x1="34"
                            y1={y}
                            x2={Math.max(308, monthlyBars.length * 84 + 34)}
                            y2={y}
                            stroke="#0E2A2F"
                            strokeOpacity="0.14"
                            strokeDasharray="3 3"
                          />
                          <text x="28" y={y + 4} textAnchor="end" fontSize="11" fill="#3A5459">
                            {pct}%
                          </text>
                        </g>
                      );
                    })}

                    {monthlyBars.map((bar, idx) => {
                      const barW = 46;
                      const x = 48 + idx * 84;
                      const barH = Math.max(4, (bar.onTimePercent / 100) * 124);
                      const y = 160 - barH;
                      return (
                        <g key={bar.monthKey}>
                          <rect
                            x={x}
                            y={y}
                            width={barW}
                            height={barH}
                            rx="10"
                            fill="url(#hist-month-stripe)"
                            stroke="#0B4F5C"
                            strokeWidth="1"
                          />
                          <text
                            x={x + barW / 2}
                            y={Math.max(18, y - 8)}
                            textAnchor="middle"
                            fontSize="12"
                            fontWeight="700"
                            fill="#0E2A2F"
                          >
                            {bar.onTimePercent}%
                          </text>
                          <text
                            x={x + barW / 2}
                            y="182"
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="700"
                            fill="#3A5459"
                          >
                            {bar.label}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                <div className="overflow-x-auto border-t border-border-subtle pt-4">
                  <table className="w-full text-left type-caption">
                    <caption className="sr-only">Doses on time by month data table</caption>
                    <thead>
                      <tr className="border-b border-border-subtle text-muted">
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Month
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Taken
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Logged
                        </th>
                        <th scope="col" className="py-2 font-bold">
                          On time
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyBars.map((bar) => (
                        <tr key={bar.monthKey} className="border-b border-border-subtle/60">
                          <th scope="row" className="py-2 pr-3 font-bold text-ink">
                            {bar.label}
                          </th>
                          <td className="py-2 pr-3 text-ink">{bar.taken}</td>
                          <td className="py-2 pr-3 text-ink">{bar.total}</td>
                          <td className="py-2 font-bold text-accent-text">{bar.onTimePercent}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* 2. Taken, skipped, snoozed, and missed (donut chart) */}
              <section
                aria-labelledby="status-donut-heading"
                className="glass-card flex flex-col justify-between gap-5 p-6"
              >
                <div className="space-y-1.5">
                  <h2 id="status-donut-heading" className="type-heading text-ink">
                    Dose status <em className="italic text-accent-text">breakdown</em>
                  </h2>
                  <p className="type-caption text-muted">
                    Out of {breakdown.total} logged doses: {breakdown.taken} taken,{' '}
                    {breakdown.snoozed} snoozed, {breakdown.skipped} skipped, and {breakdown.missed}{' '}
                    missed.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-6">
                  <svg
                    viewBox="0 0 160 160"
                    role="img"
                    aria-label={`Donut chart showing ${breakdown.taken} taken, ${breakdown.snoozed} snoozed, ${breakdown.skipped} skipped, and ${breakdown.missed} missed`}
                    className="h-44 w-44 shrink-0"
                  >
                    <defs>
                      <pattern
                        id="hist-pat-taken"
                        width="8"
                        height="8"
                        patternUnits="userSpaceOnUse"
                      >
                        <rect width="8" height="8" fill={HISTORY_CHART_PALETTE.taken} />
                      </pattern>
                      <pattern
                        id="hist-pat-snoozed"
                        width="7"
                        height="7"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                      >
                        <rect width="7" height="7" fill={HISTORY_CHART_PALETTE.snoozed} />
                        <line x1="0" y1="0" x2="0" y2="7" stroke="#FFFFFF" strokeWidth="2" />
                      </pattern>
                      <pattern
                        id="hist-pat-skipped"
                        width="7"
                        height="7"
                        patternUnits="userSpaceOnUse"
                      >
                        <rect width="7" height="7" fill={HISTORY_CHART_PALETTE.skipped} />
                        <circle cx="3.5" cy="3.5" r="1.4" fill="#FFFFFF" />
                      </pattern>
                      <pattern
                        id="hist-pat-missed"
                        width="8"
                        height="8"
                        patternUnits="userSpaceOnUse"
                      >
                        <rect width="8" height="8" fill={HISTORY_CHART_PALETTE.missed} />
                        <path
                          d="M 0 0 L 8 8 M 8 0 L 0 8"
                          stroke="#FFFFFF"
                          strokeOpacity="0.45"
                          strokeWidth="1.2"
                        />
                      </pattern>
                    </defs>

                    <circle
                      cx="80"
                      cy="80"
                      r={donutRadius}
                      fill="none"
                      stroke="#D9EEF0"
                      strokeWidth="24"
                    />
                    {donutSegments.map((seg) =>
                      seg.count > 0 ? (
                        <circle
                          key={seg.key}
                          cx="80"
                          cy="80"
                          r={donutRadius}
                          fill="none"
                          stroke={`url(#${seg.patternId})`}
                          strokeWidth="24"
                          strokeDasharray={seg.dashArray}
                          strokeDashoffset={seg.dashOffset}
                          transform="rotate(-90 80 80)"
                        />
                      ) : null,
                    )}
                    <text
                      x="80"
                      y="76"
                      textAnchor="middle"
                      fontSize="22"
                      fontWeight="700"
                      fill="#0E2A2F"
                    >
                      {breakdown.onTimePercent}%
                    </text>
                    <text
                      x="80"
                      y="96"
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="700"
                      fill="#3A5459"
                    >
                      Taken
                    </text>
                  </svg>

                  <ul className="space-y-2.5 type-caption">
                    {donutSegments.map((seg) => (
                      <li key={seg.key} className="flex items-center gap-2.5">
                        <span
                          className="inline-block h-4 w-4 shrink-0 rounded-[5px] border border-ink/20"
                          style={{ backgroundColor: seg.fill }}
                          aria-hidden="true"
                        />
                        <span className="font-bold text-ink">{seg.label}:</span>
                        <span className="text-muted">
                          {seg.count} ({seg.percent}%)
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="overflow-x-auto border-t border-border-subtle pt-4">
                  <table className="w-full text-left type-caption">
                    <caption className="sr-only">Dose status breakdown data table</caption>
                    <thead>
                      <tr className="border-b border-border-subtle text-muted">
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Status
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Pattern
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Count
                        </th>
                        <th scope="col" className="py-2 font-bold">
                          Share
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {donutSegments.map((seg) => (
                        <tr key={seg.key} className="border-b border-border-subtle/60">
                          <th scope="row" className="py-2 pr-3 font-bold text-ink">
                            {seg.label}
                          </th>
                          <td className="py-2 pr-3 text-muted">{seg.patternLabel}</td>
                          <td className="py-2 pr-3 text-ink">{seg.count}</td>
                          <td className="py-2 font-bold text-accent-text">{seg.percent}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* 3. Doses by time of day (bar chart) */}
              <section
                aria-labelledby="time-of-day-heading"
                className="glass-card flex flex-col justify-between gap-5 p-6"
              >
                <div className="space-y-1.5">
                  <h2 id="time-of-day-heading" className="type-heading text-ink">
                    Doses by <em className="italic text-accent-text">time of day</em>
                  </h2>
                  <p className="type-caption text-muted">
                    {timeOfDayBars
                      .map((b) => `${b.label}: ${b.taken}/${b.total}`)
                      .join(' · ')}
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <svg
                    viewBox="0 0 380 200"
                    role="img"
                    aria-label={`Bar chart of doses by time of day for ${activeProfile.shortName}`}
                    className="block h-auto min-w-[280px] w-full"
                  >
                    <defs>
                      <pattern
                        id="tod-morning"
                        width="8"
                        height="8"
                        patternUnits="userSpaceOnUse"
                      >
                        <rect width="8" height="8" fill={HISTORY_CHART_PALETTE.taken} />
                      </pattern>
                      <pattern
                        id="tod-afternoon"
                        width="8"
                        height="8"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                      >
                        <rect width="8" height="8" fill={HISTORY_CHART_PALETTE.snoozed} />
                        <line x1="0" y1="0" x2="0" y2="8" stroke="#FFFFFF" strokeWidth="2" />
                      </pattern>
                      <pattern
                        id="tod-evening"
                        width="7"
                        height="7"
                        patternUnits="userSpaceOnUse"
                      >
                        <rect width="7" height="7" fill={HISTORY_CHART_PALETTE.skipped} />
                        <circle cx="3.5" cy="3.5" r="1.3" fill="#FFFFFF" />
                      </pattern>
                      <pattern
                        id="tod-night"
                        width="8"
                        height="8"
                        patternUnits="userSpaceOnUse"
                      >
                        <rect width="8" height="8" fill={HISTORY_CHART_PALETTE.missed} />
                        <path
                          d="M 0 0 L 8 8 M 8 0 L 0 8"
                          stroke="#FFFFFF"
                          strokeOpacity="0.4"
                          strokeWidth="1.2"
                        />
                      </pattern>
                    </defs>

                    <line
                      x1="20"
                      y1="160"
                      x2="360"
                      y2="160"
                      stroke="#0E2A2F"
                      strokeOpacity="0.16"
                    />

                    {timeOfDayBars.map((bar, idx) => {
                      const barW = 54;
                      const x = 34 + idx * 84;
                      const totalH = (bar.total / maxTimeOfDayTotal) * 120;
                      const takenH = (bar.taken / maxTimeOfDayTotal) * 120;
                      const patternId = `tod-${bar.period}`;
                      return (
                        <g key={bar.period}>
                          {bar.total > 0 && (
                            <rect
                              x={x}
                              y={160 - totalH}
                              width={barW}
                              height={totalH}
                              rx="10"
                              fill="#D9EEF0"
                              stroke="#0B4F5C"
                              strokeOpacity="0.3"
                              strokeWidth="1"
                            />
                          )}
                          {bar.taken > 0 && (
                            <rect
                              x={x}
                              y={160 - takenH}
                              width={barW}
                              height={takenH}
                              rx="10"
                              fill={`url(#${patternId})`}
                            />
                          )}
                          <text
                            x={x + barW / 2}
                            y={Math.max(20, 160 - totalH - 8)}
                            textAnchor="middle"
                            fontSize="12"
                            fontWeight="700"
                            fill="#0E2A2F"
                          >
                            {bar.taken}/{bar.total}
                          </text>
                          <text
                            x={x + barW / 2}
                            y="182"
                            textAnchor="middle"
                            fontSize="12"
                            fontWeight="700"
                            fill="#3A5459"
                          >
                            {bar.label}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                <div className="overflow-x-auto border-t border-border-subtle pt-4">
                  <table className="w-full text-left type-caption">
                    <caption className="sr-only">Doses by time of day data table</caption>
                    <thead>
                      <tr className="border-b border-border-subtle text-muted">
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Time of day
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Taken
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Logged
                        </th>
                        <th scope="col" className="py-2 font-bold">
                          On time
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {timeOfDayBars.map((bar) => (
                        <tr key={bar.period} className="border-b border-border-subtle/60">
                          <th scope="row" className="py-2 pr-3 font-bold text-ink">
                            {bar.label}
                          </th>
                          <td className="py-2 pr-3 text-ink">{bar.taken}</td>
                          <td className="py-2 pr-3 text-ink">{bar.total}</td>
                          <td className="py-2 font-bold text-accent-text">
                            {bar.total > 0 ? `${bar.onTimePercent}%` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* 4. Last 30 days (line chart) */}
              <section
                aria-labelledby="last-30-days-heading"
                className="glass-card flex flex-col justify-between gap-5 p-6"
              >
                <div className="space-y-1.5">
                  <h2 id="last-30-days-heading" className="type-heading text-ink">
                    Last 30 days <em className="italic text-accent-text">trend</em>
                  </h2>
                  <p className="type-caption text-muted">
                    {loggedLast30Days.length === 0
                      ? 'No doses logged in the last 30 days.'
                      : `${loggedLast30Days.length} days with saved logs in the last 30 days. Days without logs are left blank.`}
                  </p>
                </div>

                <div className="overflow-x-auto">
                  <svg
                    viewBox="0 0 540 200"
                    role="img"
                    aria-label={`Line chart of daily on-time percentage over the last 30 days for ${activeProfile.shortName}`}
                    className="block h-auto min-w-[300px] w-full"
                  >
                    {[0, 50, 100].map((pct) => {
                      const y = 166 - (pct / 100) * 136;
                      return (
                        <g key={pct}>
                          <line
                            x1="36"
                            y1={y}
                            x2="520"
                            y2={y}
                            stroke="#0E2A2F"
                            strokeOpacity="0.14"
                            strokeDasharray="3 3"
                          />
                          <text x="30" y={y + 4} textAnchor="end" fontSize="11" fill="#3A5459">
                            {pct}%
                          </text>
                        </g>
                      );
                    })}

                    {linePaths.map((d, idx) => (
                      <path
                        key={idx}
                        d={d}
                        fill="none"
                        stroke={HISTORY_CHART_PALETTE.taken}
                        strokeWidth="2.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}

                    {last30Days.map((pt, idx) => {
                      if (pt.onTimePercent === null) return null;
                      const x = 36 + (idx / Math.max(1, last30Days.length - 1)) * 484;
                      const y = 166 - (pt.onTimePercent / 100) * 136;
                      return (
                        <circle
                          key={pt.dateKey}
                          cx={x}
                          cy={y}
                          r="4"
                          fill={
                            pt.onTimePercent === 100
                              ? HISTORY_CHART_PALETTE.taken
                              : HISTORY_CHART_PALETTE.skipped
                          }
                          stroke="#FFFFFF"
                          strokeWidth="1.5"
                        />
                      );
                    })}

                    {[0, 9, 19, 29].map((idx) => {
                      const pt = last30Days[idx];
                      if (!pt) return null;
                      const x = 36 + (idx / Math.max(1, last30Days.length - 1)) * 484;
                      return (
                        <text
                          key={pt.dateKey}
                          x={x}
                          y="188"
                          textAnchor="middle"
                          fontSize="11"
                          fontWeight="700"
                          fill="#3A5459"
                        >
                          {pt.shortLabel}
                        </text>
                      );
                    })}
                  </svg>
                </div>

                <div className="max-h-56 overflow-auto border-t border-border-subtle pt-4">
                  <table className="w-full text-left type-caption">
                    <caption className="sr-only">Last 30 days daily dose log data table</caption>
                    <thead>
                      <tr className="border-b border-border-subtle text-muted">
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Date
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Taken
                        </th>
                        <th scope="col" className="py-2 pr-3 font-bold">
                          Logged
                        </th>
                        <th scope="col" className="py-2 font-bold">
                          On time
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {loggedLast30Days
                        .slice()
                        .reverse()
                        .map((pt) => (
                          <tr key={pt.dateKey} className="border-b border-border-subtle/60">
                            <th scope="row" className="py-2 pr-3 font-bold text-ink">
                              {pt.shortLabel}
                            </th>
                            <td className="py-2 pr-3 text-ink">{pt.taken}</td>
                            <td className="py-2 pr-3 text-ink">{pt.total}</td>
                            <td className="py-2 font-bold text-accent-text">
                              {pt.onTimePercent}%
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {/* Dated profile updates (conditions, allergies, kidney/liver notes) */}
      {profileUpdates.length > 0 && (
        <section
          aria-labelledby="profile-updates-history-heading"
          className="glass-card space-y-4 p-6 sm:p-7"
        >
          <h2 id="profile-updates-history-heading" className="type-heading text-ink">
            Profile updates
          </h2>
          <ul className="space-y-2.5">
            {profileUpdates.map((entry) => (
              <li
                key={entry.id}
                className="rounded-[18px] border border-border-subtle bg-canvas px-4 py-3 type-body text-ink"
              >
                Profile update: {entry.summary} on {entry.readableDate}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Unified medical reports, abnormal findings & confirmed/resolved conditions timeline */}
      {isSignedInMode && (
        <section
          aria-labelledby="medical-timeline-heading"
          className="glass-card space-y-5 p-6 sm:p-7"
        >
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1">
              <h2 id="medical-timeline-heading" className="type-heading text-ink">
                {tl.heading}
              </h2>
              <p className="max-w-[60ch] type-caption text-muted">{tl.subtitle}</p>
            </div>

            {!activeProfile.isReadOnlyShared && (
              <Link
                to="/app/medical-reports"
                className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink no-underline hover:bg-subtle"
              >
                <FolderHeart className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>{tl.openVaultButton}</span>
              </Link>
            )}
          </div>

          {activeProfile.isReadOnlyShared && (
            <p className="rounded-[14px] bg-subtle px-4 py-2.5 type-caption font-bold text-accent-text">
              {tl.readOnlySharedNotice}
            </p>
          )}

          {timelineLoading ? (
            <div role="status" className="flex items-center gap-2.5 type-caption text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
              <span>{tl.loading}</span>
            </div>
          ) : timelineEvents.length === 0 ? (
            <div className="rounded-[18px] border border-border-subtle bg-canvas p-5 space-y-1.5">
              <h3 className="type-body font-bold text-ink">{tl.emptyTitle}</h3>
              <p className="type-caption text-muted">{tl.emptyBody}</p>
            </div>
          ) : (
            <ol className="space-y-3">
              {timelineEvents.map((ev) => (
                <li
                  key={ev.id}
                  className="rounded-[20px] border border-border-subtle bg-canvas p-4 sm:p-5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {ev.kind === 'report' ? (
                        <>
                          <span className="inline-flex items-center gap-1 rounded-full bg-subtle px-3 py-1 text-[12px] font-bold text-accent-text">
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{tl.reportBadge}</span>
                          </span>
                          <span className="inline-flex items-center rounded-full border border-border-subtle bg-card px-2.5 py-0.5 text-[12px] font-bold text-ink">
                            {tr.types[ev.reportType]}
                          </span>
                        </>
                      ) : (
                        <>
                          <span
                            className={[
                              'inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12px] font-bold',
                              ev.isCritical
                                ? 'bg-danger-bg text-danger-fg'
                                : ev.status === 'resolved'
                                  ? 'bg-safe-bg text-safe-fg'
                                  : 'bg-subtle text-accent-text',
                            ].join(' ')}
                          >
                            {ev.isCritical && (
                              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {ev.status === 'resolved'
                                ? tl.resolvedBadge
                                : tl.confirmedBadge}
                            </span>
                          </span>
                          {ev.isCritical && (
                            <span className="inline-flex items-center rounded-full border border-danger-fg/30 bg-card px-2.5 py-0.5 text-[11px] font-bold text-danger-fg">
                              {t.emergency.criticalConditionBadge}
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <time className="type-caption font-bold text-muted">
                      {formatDateKeyReadable(ev.dateKey)}
                    </time>
                  </div>

                  {ev.kind === 'report' ? (
                    <>
                      <h3 className="type-body font-bold text-ink">{ev.title}</h3>
                      {ev.summary && <p className="type-caption text-muted">{ev.summary}</p>}
                      {ev.abnormalFindings.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <p className="text-[12px] font-bold text-muted">
                            {tl.abnormalFindingsLabel}
                          </p>
                          <ul className="flex flex-wrap gap-2">
                            {ev.abnormalFindings.map((f) => (
                              <li
                                key={f.id}
                                className={[
                                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-bold',
                                  f.flag === 'critical'
                                    ? 'border-danger-fg/35 bg-danger-bg text-danger-fg'
                                    : 'border-caution-fg/35 bg-caution-bg text-caution-fg',
                                ].join(' ')}
                              >
                                <span>{f.name}:</span>
                                <span>{[f.value, f.unit].filter(Boolean).join(' ')}</span>
                                <span>({tr.analysis.flags[f.flag]})</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <h3 className="type-body font-bold text-ink">{ev.name}</h3>
                      {ev.reportTitle && (
                        <p className="type-caption text-muted">
                          {t.emergency.sourceReportLabel(ev.reportTitle, '')}
                        </p>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
