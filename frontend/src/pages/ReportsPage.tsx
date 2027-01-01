import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Download,
  FileSpreadsheet,
  HelpCircle,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useDoseLogs } from '../context/DoseLogContext';
import { useSafetyCheck } from '../context/SafetyCheckContext';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import {
  computeMonthlyOnTimeBars,
  computeStreaks,
} from '../lib/historyStats';
import {
  buildDoseScheduleIcs,
  buildWeeklyReportCsv,
  buildWeeklyReportData,
  triggerFileDownload,
} from '../lib/reportsExport';
import { readProfileUpdatesForProfile } from './HealthProfilePage';

function sanitizeFileSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'profile'
  );
}

export function ReportsPage() {
  const { activeProfile, isSignedInMode } = useDemoFamily();
  const { doses, logs, todayDateKey, getTodayStatesForProfile } = useDoseLogs();
  const { result: safetyResult } = useSafetyCheck();

  const isDemo = !isSignedInMode;
  const profileLogs = useMemo(
    () => logs.filter((entry) => entry.profileId === activeProfile.id),
    [logs, activeProfile.id],
  );
  const profileUpdates = useMemo(
    () => readProfileUpdatesForProfile(activeProfile.id),
    [activeProfile.id, activeProfile.allergies, activeProfile.conditions, activeProfile.kidneyNotes, activeProfile.liverNotes],
  );
  const monthlyBars = useMemo(() => computeMonthlyOnTimeBars(profileLogs, 12), [profileLogs]);
  const streaks = useMemo(
    () => computeStreaks(profileLogs, todayDateKey),
    [profileLogs, todayDateKey],
  );
  const generatedLabel = useMemo(
    () =>
      new Date().toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [],
  );

  const profileDoses = useMemo(
    () => doses.filter((d) => d.profileId === activeProfile.id),
    [doses, activeProfile.id],
  );

  const todayStates = useMemo(
    () => getTodayStatesForProfile(activeProfile.id),
    [getTodayStatesForProfile, activeProfile.id],
  );

  const weekly = useMemo(
    () =>
      buildWeeklyReportData({
        profileId: activeProfile.id,
        profileName: activeProfile.fullName,
        todayDateKey,
        logs,
        todayStates,
        isDemo,
      }),
    [activeProfile.id, activeProfile.fullName, todayDateKey, logs, todayStates, isDemo],
  );

  const redOrYellowWarnings = useMemo(
    () =>
      (safetyResult?.reasons ?? []).filter(
        (r) => r.severity === 'red' || r.severity === 'yellow',
      ),
    [safetyResult],
  );

  const maxDayTotal = useMemo(
    () => Math.max(1, ...weekly.days.map((d) => d.total)),
    [weekly.days],
  );

  const handleDownloadCsv = () => {
    const csv = buildWeeklyReportCsv(weekly);
    const slug = sanitizeFileSlug(activeProfile.shortName || activeProfile.fullName);
    triggerFileDownload(
      `paracetamol-weekly-report-${slug}-${todayDateKey}.csv`,
      csv,
      'text/csv;charset=utf-8',
    );
  };

  const handleDownloadIcs = () => {
    const ics = buildDoseScheduleIcs({
      profileName: activeProfile.fullName,
      doses: profileDoses,
      startDateKey: todayDateKey,
      isDemo,
      daysCount: 30,
    });
    const slug = sanitizeFileSlug(activeProfile.shortName || activeProfile.fullName);
    triggerFileDownload(
      `paracetamol-schedule-${slug}-${todayDateKey}.ics`,
      ics,
      'text/calendar;charset=utf-8',
    );
  };

  const headerSummary: HeaderSummaryItem[] = [
    { label: `${weekly.totals.adherencePercent}% 7-day adherence`, tone: 'safe' },
    {
      label: `${activeProfile.medicines.length} ${activeProfile.medicines.length === 1 ? 'medicine' : 'medicines'}`,
    },
    {
      label:
        !safetyResult || safetyResult.status === 'grey'
          ? 'Safety unchecked'
          : `${redOrYellowWarnings.length} ${redOrYellowWarnings.length === 1 ? 'warning' : 'warnings'}`,
      tone:
        safetyResult?.status === 'red'
          ? 'danger'
          : redOrYellowWarnings.length > 0
            ? 'caution'
            : safetyResult?.status === 'green'
              ? 'safe'
              : 'neutral',
    },
  ];

  return (
    <div className="space-y-10 print:space-y-0">
      {/* Frosted screen header (hidden on print so PDF stays a crisp one-page doctor summary) */}
      <div className="print:hidden">
        <PageHeaderBand summaryItems={headerSummary}>
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-1.5">
                <h1 className="type-display text-ink">Reports and exports</h1>
                <p className="max-w-[54ch] type-body text-muted">
                  Print a doctor summary or export your schedule.
                </p>
              </div>

              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
              >
                <Printer className="h-5 w-5" aria-hidden="true" />
                <span>Print / Save PDF</span>
              </button>
            </div>

            <PersonChooser />
          </div>
        </PageHeaderBand>
      </div>

      <div className="two-col-layout print:block">
        <div className="min-w-0 space-y-8 print:space-y-0">

      {/* ================================================================= */}
      {/* 1. Printable One-Page Doctor Summary                              */}
      {/* ================================================================= */}
      <article
        id="doctor-summary-sheet"
        aria-labelledby="doctor-summary-heading"
        className="doctor-print-sheet space-y-6 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 print:space-y-4 print:rounded-none print:border-0 print:bg-white print:p-0"
      >
        {/* Print-only demo notice so guest printouts never look like a real clinical sheet */}
        {isDemo && (
          <div className="hidden print:block rounded-[10px] border border-ink px-3 py-1.5 text-[12px] font-bold text-ink">
            Demo data — sample Pune family record for demonstration only.
          </div>
        )}

        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border-subtle pb-4 print:pb-3">
          <div>
            <p className="type-caption font-bold text-primary print:text-[11px]">
              One-page doctor summary
            </p>
            <h2
              id="doctor-summary-heading"
              className="mt-0.5 type-heading text-ink print:text-[20px]"
            >
              {activeProfile.fullName}
              {activeProfile.shortName && activeProfile.shortName !== activeProfile.fullName
                ? ` (${activeProfile.shortName})`
                : ''}
            </h2>
            <p className="mt-1 type-caption text-muted print:text-[12px]">
              {[
                activeProfile.age > 0 ? `Age ${activeProfile.age}` : '',
                activeProfile.city,
                activeProfile.bloodGroup ? `Blood group ${activeProfile.bloodGroup}` : '',
                activeProfile.weightKg ? `Weight ${activeProfile.weightKg}` : '',
              ]
                .filter(Boolean)
                .join(' · ') || 'Profile details not yet filled'}
            </p>
          </div>

          <div className="text-left sm:text-right">
            <p className="type-caption font-bold text-ink print:text-[11px]">Generated on</p>
            <p className="type-caption text-muted print:text-[11px]">{generatedLabel}</p>
          </div>
        </header>

        {/* Medicines, Allergies, Conditions, 7-Day Adherence */}
        <div className="grid gap-5 sm:grid-cols-2 print:grid-cols-2 print:gap-4">
          <section className="space-y-2">
            <h3 className="type-caption font-bold uppercase tracking-wide text-primary print:text-[11px]">
              Current medicines ({activeProfile.medicines.length})
            </h3>
            {activeProfile.medicines.length === 0 ? (
              <p className="type-caption text-muted">No medicines listed.</p>
            ) : (
              <ul className="space-y-1.5 type-caption text-ink print:text-[12px]">
                {activeProfile.medicines.map((med) => (
                  <li key={med.id} className="rounded-[12px] bg-canvas px-3 py-2 print:bg-transparent print:px-0 print:py-0.5">
                    <strong>{med.name}</strong>
                    {med.resolvedIngredient ? ` (${med.resolvedIngredient})` : ''}
                    {med.scheduleNote ? ` — ${med.scheduleNote}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="space-y-4 print:space-y-3">
            <section className="space-y-1.5">
              <h3 className="type-caption font-bold uppercase tracking-wide text-danger-fg print:text-[11px]">
                Allergies
              </h3>
              {activeProfile.allergies.length > 0 ? (
                <ul className="flex flex-wrap gap-2">
                  {activeProfile.allergies.map((allergy) => (
                    <li
                      key={allergy}
                      className="rounded-full border border-danger-fg/35 bg-danger-bg px-3 py-1 type-caption font-bold text-danger-fg print:text-[11px]"
                    >
                      {allergy}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="type-caption text-muted">No allergies recorded.</p>
              )}
            </section>

            <section className="space-y-1.5">
              <h3 className="type-caption font-bold uppercase tracking-wide text-ink print:text-[11px]">
                Conditions &amp; organ notes
              </h3>
              {activeProfile.conditions.length > 0 ? (
                <p className="type-caption text-ink print:text-[12px]">
                  {activeProfile.conditions.join(', ')}
                </p>
              ) : (
                <p className="type-caption text-muted">No conditions recorded.</p>
              )}
              {(activeProfile.kidneyNotes || activeProfile.liverNotes) && (
                <p className="text-[14px] text-muted print:text-[11px]">
                  {activeProfile.kidneyNotes ? `Kidney: ${activeProfile.kidneyNotes}` : ''}
                  {activeProfile.kidneyNotes && activeProfile.liverNotes ? ' · ' : ''}
                  {activeProfile.liverNotes ? `Liver: ${activeProfile.liverNotes}` : ''}
                </p>
              )}
              {profileUpdates.length > 0 && (
                <ul className="space-y-1 pt-1 text-[13px] text-ink print:text-[11px]">
                  {profileUpdates.slice(0, 5).map((entry) => (
                    <li key={entry.id}>
                      Profile update: {entry.summary} on {entry.readableDate}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-[16px] border border-border-subtle bg-canvas p-3.5 print:rounded-[8px] print:p-2.5">
              <h3 className="type-caption font-bold text-ink print:text-[11px]">
                7-day adherence summary
              </h3>
              <p className="mt-1 type-body font-bold text-primary print:text-[14px]">
                {weekly.totals.adherencePercent}% taken ({weekly.totals.taken} of{' '}
                {weekly.totals.total} due/logged doses)
              </p>
              <p className="mt-0.5 text-[14px] text-muted print:text-[11px]">
                Taken: {weekly.totals.taken} · Skipped: {weekly.totals.skipped} · Snoozed:{' '}
                {weekly.totals.snoozed} · Missed: {weekly.totals.missed} · Caregiver alerts:{' '}
                {weekly.caregiverAlerts.length}
              </p>
            </section>
          </div>
        </div>

        {/* Current Red or Yellow Warnings */}
        <section className="space-y-2.5 border-t border-border-subtle pt-4 print:pt-3">
          <h3 className="type-caption font-bold uppercase tracking-wide text-ink print:text-[11px]">
            Current red or yellow safety warnings
          </h3>

          {redOrYellowWarnings.length > 0 ? (
            <ul className="space-y-2.5">
              {redOrYellowWarnings.map((warning, idx) => {
                const isRed = warning.severity === 'red';
                return (
                  <li
                    key={`${warning.type}-${idx}`}
                    className={[
                      'rounded-[16px] border p-3.5 print:rounded-[8px] print:p-2.5',
                      isRed
                        ? 'border-danger-fg/35 bg-danger-bg text-danger-fg'
                        : 'border-caution-fg/35 bg-caution-bg text-caution-fg',
                    ].join(' ')}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="flex items-center gap-1.5 type-caption font-bold print:text-[12px]">
                        {isRed ? (
                          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {isRed ? 'Red' : 'Yellow'} · {warning.title}
                        </span>
                      </p>
                      {!warning.verified && (
                        <span className="rounded-full border border-border-subtle bg-card px-2 py-0.5 text-[11px] font-bold text-muted">
                          Not yet verified
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[14px] text-ink print:text-[11px]">
                      <strong>What:</strong> {warning.what} <strong>What to do:</strong>{' '}
                      {warning.what_to_do}
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : !safetyResult || !safetyResult.backendReachable || safetyResult.status === 'grey' ? (
            <div className="flex items-start gap-2 rounded-[16px] border border-unknown-fg/30 bg-unknown-bg p-3.5 text-unknown-fg print:rounded-[8px] print:p-2.5">
              <HelpCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="text-[14px] font-bold print:text-[11px]">
                {safetyResult?.message ||
                  'Safety check could not verify all medicines (Grey). Review medicines with your doctor or pharmacist.'}
              </p>
            </div>
          ) : (
            <p className="rounded-[16px] border border-safe-fg/30 bg-safe-bg px-3.5 py-2.5 type-caption font-bold text-safe-fg print:text-[11px]">
              No current red or yellow warnings. {safetyResult.message}
            </p>
          )}
        </section>

        {/* Mandatory footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3 text-[14px] font-bold text-muted print:pt-2 print:text-[11px]">
          <span>Information only. Not medical advice</span>
          <span>Paracetamol · Generated {generatedLabel}</span>
        </footer>
      </article>

      {/* ================================================================= */}
      {/* 2. Weekly Report: Counts, 7-Day Chart, Caregiver Alerts, CSV      */}
      {/* ================================================================= */}
      <section
        aria-labelledby="weekly-report-heading"
        className="print:hidden space-y-6 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="weekly-report-heading" className="type-heading text-ink">
              Weekly adherence report
            </h2>
            <p className="mt-1 max-w-[58ch] type-caption text-muted">
              Last 7 days for {activeProfile.shortName}: taken, skipped, snoozed, missed doses, and
              caregiver alerts.
            </p>
          </div>

          <button
            type="button"
            onClick={handleDownloadCsv}
            className="inline-flex min-h-[52px] items-center gap-2 rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-ink hover:bg-subtle"
          >
            <FileSpreadsheet className="h-5 w-5 text-primary" aria-hidden="true" />
            <span>Download CSV</span>
          </button>
        </div>

        {/* Stat tiles */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-[20px] border border-safe-fg/25 bg-safe-bg p-4">
            <p className="type-caption font-bold text-safe-fg">Taken</p>
            <p className="mt-1 type-display text-ink">{weekly.totals.taken}</p>
          </div>
          <div className="rounded-[20px] border border-border-subtle bg-canvas p-4">
            <p className="type-caption font-bold text-muted">Skipped</p>
            <p className="mt-1 type-display text-ink">{weekly.totals.skipped}</p>
          </div>
          <div className="rounded-[20px] border border-caution-fg/25 bg-caution-bg p-4">
            <p className="type-caption font-bold text-caution-fg">Snoozed</p>
            <p className="mt-1 type-display text-ink">{weekly.totals.snoozed}</p>
          </div>
          <div className="rounded-[20px] border border-danger-fg/25 bg-danger-bg p-4">
            <p className="type-caption font-bold text-danger-fg">Missed</p>
            <p className="mt-1 type-display text-ink">{weekly.totals.missed}</p>
          </div>
          <div className="col-span-2 rounded-[20px] border border-primary/25 bg-subtle p-4 sm:col-span-1">
            <p className="type-caption font-bold text-primary">Caregiver alerts</p>
            <p className="mt-1 type-display text-ink">{weekly.caregiverAlerts.length}</p>
          </div>
        </div>

        {/* Accessible 7-day SVG bar chart (static, zero motion on /app/*) */}
        <div className="rounded-[22px] border border-border-subtle bg-canvas p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="type-caption font-bold text-ink">7-day dose chart</h3>
            <div className="flex flex-wrap gap-3 text-[13px] font-bold text-ink">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-sm bg-[#2D6A4F]" aria-hidden="true" />
                Taken
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-sm bg-[#B07A12]" aria-hidden="true" />
                Snoozed
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-sm bg-[#78716C]" aria-hidden="true" />
                Skipped
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-sm bg-[#B91C1C]" aria-hidden="true" />
                Missed
              </span>
            </div>
          </div>

          <svg
            viewBox="0 0 700 220"
            role="img"
            aria-label={`7-day adherence chart for ${activeProfile.shortName}: ${weekly.totals.taken} taken, ${weekly.totals.skipped} skipped, ${weekly.totals.snoozed} snoozed, ${weekly.totals.missed} missed.`}
            className="h-auto w-full"
          >
            <title>7-day medication adherence chart</title>
            <line x1="30" y1="172" x2="680" y2="172" stroke="#E8DFD2" strokeWidth="1.5" />
            {weekly.days.map((day, idx) => {
              const x = 52 + idx * 92;
              const barWidth = 44;
              const chartHeight = 140;
              const scale = (n: number) => (n / maxDayTotal) * chartHeight;

              const hTaken = scale(day.taken);
              const hSnoozed = scale(day.snoozed);
              const hSkipped = scale(day.skipped);
              const hMissed = scale(day.missed);

              let currentY = 172;
              const yTaken = (currentY -= hTaken);
              const ySnoozed = (currentY -= hSnoozed);
              const ySkipped = (currentY -= hSkipped);
              const yMissed = (currentY -= hMissed);

              return (
                <g key={day.dateKey}>
                  {hTaken > 0 && (
                    <rect
                      x={x}
                      y={yTaken}
                      width={barWidth}
                      height={hTaken}
                      rx="4"
                      fill="#2D6A4F"
                    />
                  )}
                  {hSnoozed > 0 && (
                    <rect
                      x={x}
                      y={ySnoozed}
                      width={barWidth}
                      height={hSnoozed}
                      rx="4"
                      fill="#B07A12"
                    />
                  )}
                  {hSkipped > 0 && (
                    <rect
                      x={x}
                      y={ySkipped}
                      width={barWidth}
                      height={hSkipped}
                      rx="4"
                      fill="#78716C"
                    />
                  )}
                  {hMissed > 0 && (
                    <rect
                      x={x}
                      y={yMissed}
                      width={barWidth}
                      height={hMissed}
                      rx="4"
                      fill="#B91C1C"
                    />
                  )}
                  <text
                    x={x + barWidth / 2}
                    y={Math.max(16, currentY - 8)}
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="700"
                    fill="#2A2B2F"
                  >
                    {day.total > 0 ? `${day.taken}/${day.total}` : '0'}
                  </text>
                  <text
                    x={x + barWidth / 2}
                    y="196"
                    textAnchor="middle"
                    fontSize="13"
                    fontWeight="700"
                    fill="#5C554C"
                  >
                    {day.shortLabel}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Caregiver alerts list */}
        <div className="space-y-2.5">
          <h3 className="type-caption font-bold text-ink">
            Caregiver alerts (last 7 days)
          </h3>
          {weekly.caregiverAlerts.length === 0 ? (
            <p className="rounded-[18px] border border-border-subtle bg-canvas p-4 type-caption text-muted">
              No missed-dose caregiver alerts in the last 7 days.
            </p>
          ) : (
            <ul className="space-y-2">
              {weekly.caregiverAlerts.map((alert, idx) => (
                <li
                  key={`${alert.dateKey}-${alert.medicineName}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] border border-danger-fg/30 bg-danger-bg px-4 py-3"
                >
                  <p className="type-caption font-bold text-danger-fg">
                    {alert.medicineName} · {alert.timeLabel}
                  </p>
                  <p className="type-caption text-ink">
                    {alert.dateKey} — {alert.reason}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* ================================================================= */}
      {/* 3. Calendar Export (.ics)                                         */}
      {/* ================================================================= */}
      <section
        id="calendar-export"
        aria-labelledby="calendar-export-heading"
        className="print:hidden space-y-5 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 type-caption font-bold text-primary">
              <Calendar className="h-4 w-4" aria-hidden="true" />
              <span>Calendar export (.ics)</span>
            </div>
            <h2 id="calendar-export-heading" className="mt-1 type-heading text-ink">
              Export dose schedule to your calendar
            </h2>
            <p className="mt-1 max-w-[60ch] type-caption text-muted">
              Downloads a 30-day recurring .ics file you can import into Google Calendar, Apple
              Calendar, or Outlook. Each reminder fires 5 minutes before the dose.
            </p>
          </div>

          <button
            type="button"
            onClick={handleDownloadIcs}
            disabled={profileDoses.length === 0}
            className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
          >
            <Download className="h-5 w-5" aria-hidden="true" />
            <span>Download .ics schedule</span>
          </button>
        </div>

        {profileDoses.length === 0 ? (
          <div className="space-y-3 rounded-[18px] bg-canvas p-4">
            <p className="type-body text-muted">
              No schedule to export yet. Add a medicine to create a calendar file.
            </p>
            <Link
              to="/app/medicines"
              className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
            >
              Add a medicine
            </Link>
          </div>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {profileDoses.map((dose) => (
              <li
                key={dose.id}
                className="rounded-[20px] border border-border-subtle bg-canvas p-4 space-y-1"
              >
                <p className="type-caption font-bold text-primary">{dose.timeLabel}</p>
                <p className="type-body font-bold text-ink">{dose.medicineName}</p>
                <p className="type-caption text-muted">{dose.foodInstruction}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ================================================================= */}
      {/* 4. Dose History Summary (Real logs only; no invented outcomes)    */}
      {/* ================================================================= */}
      <section
        id="yearly-history"
        aria-labelledby="yearly-history-report-heading"
        className="print:hidden space-y-5 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h2 id="yearly-history-report-heading" className="type-heading text-ink">
              Dose history by month
            </h2>
            <p className="max-w-[60ch] type-body text-muted">
              Built only from saved dose logs for {activeProfile.shortName}.
            </p>
          </div>

          <Link
            to="/app/history"
            className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            <span>Open full dose history</span>
          </Link>
        </div>

        {monthlyBars.length === 0 ? (
          <div className="rounded-[22px] border border-border-subtle bg-canvas p-5 space-y-2">
            <p className="type-body font-bold text-ink">No saved dose logs yet</p>
            <p className="type-caption text-muted">
              Mark doses on Today to build monthly charts and streaks. No numbers are invented when
              logs are empty.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="type-caption font-bold text-muted">
              Current streak: {streaks.currentStreak} {streaks.currentStreak === 1 ? 'day' : 'days'}{' '}
              · Best streak: {streaks.bestStreak} {streaks.bestStreak === 1 ? 'day' : 'days'}
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              {monthlyBars.map((bar) => (
                <div
                  key={bar.monthKey}
                  className="rounded-[18px] border border-border-subtle bg-canvas p-4 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="type-caption font-bold text-ink">{bar.label}</span>
                    <span className="type-caption font-bold text-accent-text">
                      {bar.onTimePercent}%
                    </span>
                  </div>
                  <div
                    className="h-2.5 w-full overflow-hidden rounded-full bg-subtle"
                    aria-hidden="true"
                  >
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${bar.onTimePercent}%` }}
                    />
                  </div>
                  <p className="text-[12px] text-muted">
                    {bar.taken} of {bar.total} doses taken
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
        </div>

        {/* Right-hand context rail (320px at >=1100px, hidden on print): quick report summary & exports */}
        <aside aria-label="Report summary" className="print:hidden space-y-4">
          <section className="space-y-4 rounded-[24px] bg-card p-5">
            <h2 className="type-caption font-bold text-ink">
              Report summary · {activeProfile.shortName}
            </h2>
            <dl className="space-y-2 type-caption">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">7-day adherence</dt>
                <dd className="font-bold text-safe-fg">{weekly.totals.adherencePercent}%</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Doses taken</dt>
                <dd className="font-bold text-ink">{weekly.totals.taken}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Missed doses</dt>
                <dd className="font-bold text-ink">{weekly.totals.missed}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Active warnings</dt>
                <dd className="font-bold text-ink">{redOrYellowWarnings.length}</dd>
              </div>
            </dl>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleDownloadCsv}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-canvas"
              >
                <FileSpreadsheet className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Download weekly CSV</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadIcs}
                disabled={profileDoses.length === 0}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-canvas disabled:opacity-50"
              >
                <Download className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Download .ics schedule</span>
              </button>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
