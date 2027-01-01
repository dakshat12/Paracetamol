import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Calendar, Download, RefreshCw, ShieldOff, Video } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import {
  buildAppointmentIcs,
  buildAppointmentsListIcs,
  formatBookingError,
  formatIstDateTime,
  formatIstTimeOnly,
  isWithinJoinWindow,
  VISIT_TYPE_LABELS,
  type AppointmentExportItem,
  type AppointmentStatus,
  type VisitType,
} from '../lib/appointmentsExport';
import { triggerFileDownload } from '../lib/reportsExport';
import { NOTIFICATION_PREF_STORAGE_KEY } from '../lib/remindersAndOffline';
import { REMINDER_SETTINGS_EVENT } from '../lib/reminderScheduler';
import { showReliableSystemNotification } from '../lib/pushNotifications';

interface PatientAppointmentRow {
  id: string;
  doctor_user_id: string;
  visit_type: VisitType;
  slot_start: string;
  slot_end: string;
  status: AppointmentStatus;
  patient_note: string;
  doctor_note: string;
  suggested_start: string | null;
  suggested_end: string | null;
  jitsi_meeting_url: string | null;
}

interface PatientShareRequest {
  id: string;
  doctor_user_id: string;
  note: string;
  share_profile: boolean;
  share_medicines: boolean;
  share_dose_logs: boolean;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  expires_at: string;
  created_at: string;
}

function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

export function AppointmentsPage() {
  const { user, handleSessionExpired } = useAuth();
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [appointments, setAppointments] = useState<PatientAppointmentRow[]>([]);
  const [requests, setRequests] = useState<PatientShareRequest[]>([]);
  const [doctorLookup, setDoctorLookup] = useState<
    Record<string, { name: string; speciality: string; city: string }>
  >({});
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Plain inline cancel confirmation
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  // Appointment reminders (browser notification permission)
  const [notifPermission, setNotifPermission] = useState(() =>
    getBrowserNotificationPermission(),
  );
  const [showReminderExplain, setShowReminderExplain] = useState(false);
  const [reminderNotice, setReminderNotice] = useState<string | null>(null);

  const loadAppointments = useCallback(async () => {
    if (!supabase || !user) {
      setAppointments([]);
      setRequests([]);
      setDoctorLookup({});
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    try {
      const [{ data: apptRows, error: apptErr }, { data: reqRows, error: reqErr }] =
        await withTimeout(
          Promise.all([
            supabase
              .from('appointments')
              .select('*')
              .eq('patient_user_id', user.id)
              .order('slot_start', { ascending: true }),
            supabase
              .from('doctor_share_requests')
              .select('*')
              .eq('patient_user_id', user.id)
              .order('created_at', { ascending: false }),
          ]),
          12000,
        );

      if (isSessionExpiredError(apptErr) || isSessionExpiredError(reqErr)) {
        void handleSessionExpired();
        setErrorMsg(toPlainServiceError(apptErr || reqErr, 'database'));
        return;
      }
      if (apptErr || reqErr) {
        setErrorMsg(toPlainServiceError(apptErr || reqErr, 'database'));
      }

      const loadedAppts = (apptRows ?? []) as PatientAppointmentRow[];
      const loadedReqs = (reqRows ?? []) as PatientShareRequest[];
      setAppointments(loadedAppts);
      setRequests(loadedReqs);

      const doctorIds = Array.from(
        new Set([
          ...loadedAppts.map((a) => a.doctor_user_id),
          ...loadedReqs.map((r) => r.doctor_user_id),
        ]),
      );

      if (doctorIds.length > 0) {
        // Explicit public columns ONLY — never select('*') or private columns
        const { data: docInfoRows } = await withTimeout(
          supabase
            .from('doctor_profiles')
            .select('user_id, full_name, speciality, city, languages, consultation_mode, status')
            .in('user_id', doctorIds),
          10000,
        );
        const lookup: Record<string, { name: string; speciality: string; city: string }> = {};
        for (const row of docInfoRows ?? []) {
          lookup[String(row.user_id)] = {
            name: String(row.full_name || 'Doctor'),
            speciality: String(row.speciality || ''),
            city: String(row.city || ''),
          };
        }
        setDoctorLookup(lookup);
      } else {
        setDoctorLookup({});
      }
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoading(false);
    }
  }, [user, handleSessionExpired]);

  useEffect(() => {
    void loadAppointments();
  }, [loadAppointments]);

  const nowMs = Date.now();

  const { upcomingList, pastList } = useMemo(() => {
    const up: PatientAppointmentRow[] = [];
    const past: PatientAppointmentRow[] = [];
    for (const appt of appointments) {
      const isOpen =
        appt.status === 'pending' ||
        appt.status === 'accepted' ||
        appt.status === 'reschedule_suggested';
      const endMs = new Date(appt.slot_end).getTime();
      if (isOpen && endMs > nowMs) {
        up.push(appt);
      } else {
        past.push(appt);
      }
    }
    past.sort(
      (a, b) => new Date(b.slot_start).getTime() - new Date(a.slot_start).getTime(),
    );
    return { upcomingList: up, pastList: past };
  }, [appointments, nowMs]);

  const visibleList = tab === 'upcoming' ? upcomingList : pastList;

  const activeSharesByDoctor = useMemo(() => {
    const map = new Map<string, PatientShareRequest>();
    for (const req of requests) {
      const isOpenStatus = req.status === 'pending' || req.status === 'accepted';
      const expired = new Date(req.expires_at).getTime() <= Date.now();
      if (isOpenStatus && !expired && !map.has(req.doctor_user_id)) {
        map.set(req.doctor_user_id, req);
      }
    }
    return map;
  }, [requests]);

  const handleAcceptSuggestedTime = async (apptId: string) => {
    if (!supabase) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { error } = await withTimeout(
        supabase.rpc('accept_suggested_appointment_time', {
          p_appointment_id: apptId,
        }),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(formatBookingError(error.message));
        return;
      }
      setStatusMsg('New appointment time confirmed.');
      await loadAppointments();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    }
  };

  const handleCancelAppointment = async (apptId: string, declinedSuggestion = false) => {
    if (!supabase) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { error } = await withTimeout(
        supabase.rpc('cancel_my_appointment', {
          p_appointment_id: apptId,
        }),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(formatBookingError(error.message));
        return;
      }
      setConfirmCancelId(null);
      setStatusMsg(
        declinedSuggestion ? 'Suggested time declined and visit cancelled.' : 'Appointment cancelled.',
      );
      await loadAppointments();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    }
  };

  const handleWithdrawRequest = async (req: PatientShareRequest) => {
    if (!supabase || !user) return;
    if (req.status === 'withdrawn' || req.status === 'declined') {
      setErrorMsg('This request is already closed.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { error } = await withTimeout(
        supabase
          .from('doctor_share_requests')
          .update({ status: 'withdrawn' })
          .eq('id', req.id)
          .eq('patient_user_id', user.id),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }
      setStatusMsg('Sharing withdrawn. The doctor can no longer view your data.');
      await loadAppointments();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const toExportItem = (appt: PatientAppointmentRow): AppointmentExportItem => {
    const info = doctorLookup[appt.doctor_user_id];
    return {
      id: appt.id,
      doctorName: info?.name || 'Doctor',
      doctorSpeciality: info?.speciality,
      doctorCity: info?.city,
      visitType: appt.visit_type,
      status: appt.status,
      slotStart: appt.slot_start,
      slotEnd: appt.slot_end,
      patientNote: appt.patient_note,
      doctorNote: appt.doctor_note,
      jitsiMeetingUrl: appt.jitsi_meeting_url,
    };
  };

  const handleExportSingleIcs = (appt: PatientAppointmentRow) => {
    const ics = buildAppointmentIcs(toExportItem(appt));
    triggerFileDownload(
      `paracetamol-appointment-${appt.id.slice(0, 8)}.ics`,
      ics,
      'text/calendar;charset=utf-8',
    );
  };

  const handleExportAllUpcomingIcs = () => {
    if (upcomingList.length === 0) return;
    const ics = buildAppointmentsListIcs(upcomingList.map(toExportItem));
    triggerFileDownload('paracetamol-appointments.ics', ics, 'text/calendar;charset=utf-8');
  };

  const handleEnableAppointmentReminders = async () => {
    if (typeof Notification === 'undefined') {
      setReminderNotice(
        'Browser notifications are not supported here. Download the .ics calendar file for phone reminders.',
      );
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifPermission(perm);
    setShowReminderExplain(false);
    if (perm === 'granted') {
      try {
        localStorage.setItem(NOTIFICATION_PREF_STORAGE_KEY, 'true');
      } catch {
        // Ignore
      }
      window.dispatchEvent(new Event(REMINDER_SETTINGS_EVENT));
      setReminderNotice('Appointment reminders enabled while the app is open.');
    } else {
      setReminderNotice(
        'Notifications were not enabled. You can still export any appointment as an .ics file.',
      );
    }
  };

  const handleTestAppointmentReminder = async () => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      setReminderNotice('Enable browser notifications first to send a test reminder.');
      return;
    }
    const res = await showReliableSystemNotification({
      title: 'Paracetamol appointment reminder',
      body: 'Test reminder: check your upcoming visit details and Jitsi link in Paracetamol.',
      tag: 'paracetamol-appt-test',
      url: '/app/appointments',
    });
    setReminderNotice(
      res.ok ? 'Sent a test appointment notification.' : res.error || 'Could not send test notification.',
    );
  };

  const headerSummary: HeaderSummaryItem[] = [
    { label: `${upcomingList.length} upcoming` },
    { label: `${pastList.length} past` },
  ];

  return (
    <div className="space-y-8">
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="type-display text-ink">My appointments</h1>
            <p className="mt-2 max-w-[54ch] type-body text-muted">
              Track your visits, calendar files, and what you shared with each doctor.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              to="/app/doctors"
              className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink no-underline hover:bg-subtle"
            >
              Find a doctor
            </Link>
            {user && (
              <button
                type="button"
                onClick={() => void loadAppointments()}
                disabled={loading}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-card"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </div>
      </PageHeaderBand>

      {!user ? (
        <section className="glass-card space-y-4 p-6 sm:p-8">
          <h2 className="type-heading text-ink">Sign in to view your appointments</h2>
          <p className="max-w-[58ch] type-body text-muted">
            Appointments and doctor sharing records are private to your account.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link
              to="/auth"
              className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
            >
              Sign in
            </Link>
            <Link
              to="/app/doctors"
              className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-card px-6 type-body font-bold text-ink no-underline hover:bg-subtle"
            >
              Find a doctor
            </Link>
          </div>
        </section>
      ) : (
        <>
          {errorMsg && (
            <div
              role="alert"
              className="rounded-[20px] border border-danger-fg/30 bg-danger-bg p-4 type-caption font-bold text-danger-fg"
            >
              {errorMsg}
            </div>
          )}

          {statusMsg && (
            <div
              role="status"
              className="rounded-[20px] border border-safe-fg/30 bg-safe-bg p-4 type-caption font-bold text-safe-fg"
            >
              {statusMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Upcoming or past appointments"
              className="inline-grid grid-cols-2 gap-1.5 rounded-full border border-border-subtle bg-subtle p-1.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'upcoming'}
                onClick={() => setTab('upcoming')}
                className={[
                  'min-h-[48px] rounded-full px-5 type-caption font-bold transition-colors',
                  tab === 'upcoming' ? 'bg-primary text-on-primary' : 'text-ink hover:bg-card',
                ].join(' ')}
              >
                Upcoming ({upcomingList.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'past'}
                onClick={() => setTab('past')}
                className={[
                  'min-h-[48px] rounded-full px-5 type-caption font-bold transition-colors',
                  tab === 'past' ? 'bg-primary text-on-primary' : 'text-ink hover:bg-card',
                ].join(' ')}
              >
                Past ({pastList.length})
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {notifPermission === 'granted' ? (
                <button
                  type="button"
                  onClick={handleTestAppointmentReminder}
                  className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                >
                  <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>Test reminder</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowReminderExplain((prev) => !prev)}
                  className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                >
                  <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>Appointment reminders</span>
                </button>
              )}

              {upcomingList.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportAllUpcomingIcs}
                  className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>Export all (.ics)</span>
                </button>
              )}
            </div>
          </div>

          {showReminderExplain && notifPermission !== 'granted' && (
            <div className="rounded-[24px] border border-border-subtle bg-subtle p-5 space-y-3">
              <p className="max-w-[60ch] type-caption text-ink">
                Paracetamol can show browser notifications for upcoming visits while the app is
                open. For reliable alarms when the browser is closed or on iPhone, download the .ics
                calendar file instead.
              </p>
              <button
                type="button"
                onClick={() => void handleEnableAppointmentReminders()}
                className="inline-flex min-h-[48px] items-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary"
              >
                Enable browser reminders
              </button>
            </div>
          )}

          {reminderNotice && (
            <div
              role="status"
              className="rounded-[20px] border border-border-subtle bg-subtle px-4 py-3 type-caption font-bold text-ink"
            >
              {reminderNotice}
            </div>
          )}

          {visibleList.length === 0 ? (
            <section className="glass-card space-y-3 p-6 sm:p-8">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-[14px] bg-subtle text-accent-text">
                <Calendar className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="type-heading text-ink">
                {tab === 'upcoming' ? 'No upcoming visits' : 'No past visits yet'}
              </h2>
              <p className="max-w-[56ch] type-body text-muted">
                {tab === 'upcoming'
                  ? 'Book a clinic, online, or follow-up slot from Find a doctor.'
                  : 'Completed, declined, and cancelled visits appear here.'}
              </p>
              {tab === 'upcoming' && (
                <Link
                  to="/app/doctors"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
                >
                  Find a doctor
                </Link>
              )}
            </section>
          ) : (
            <ul className="space-y-4">
              {visibleList.map((appt) => {
                const docInfo = doctorLookup[appt.doctor_user_id];
                const isOpen =
                  appt.status === 'pending' ||
                  appt.status === 'accepted' ||
                  appt.status === 'reschedule_suggested';
                const canJoinNow =
                  appt.visit_type === 'online' &&
                  appt.status === 'accepted' &&
                  Boolean(appt.jitsi_meeting_url) &&
                  isWithinJoinWindow(appt.slot_start, appt.slot_end, nowMs);
                const sharedWithDoctor = activeSharesByDoctor.get(appt.doctor_user_id);
                const sharedTags = sharedWithDoctor
                  ? [
                      sharedWithDoctor.share_profile && 'Profile',
                      sharedWithDoctor.share_medicines && 'Medicines',
                      sharedWithDoctor.share_dose_logs && 'Dose logs',
                    ].filter(Boolean)
                  : [];

                const statusBadge =
                  appt.status === 'accepted'
                    ? 'bg-safe-bg text-safe-fg'
                    : appt.status === 'declined' || appt.status === 'cancelled'
                      ? 'bg-unknown-bg text-unknown-fg'
                      : 'bg-caution-bg text-caution-fg';

                return (
                  <li key={appt.id} className="glass-card space-y-4 p-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="type-heading text-ink">{docInfo?.name || 'Doctor'}</h2>
                          <span
                            className={`rounded-full px-3 py-0.5 type-caption font-bold capitalize ${statusBadge}`}
                          >
                            {appt.status.replace('_', ' ')}
                          </span>
                          <span className="rounded-full bg-subtle px-3 py-0.5 type-caption font-bold text-ink">
                            {VISIT_TYPE_LABELS[appt.visit_type]}
                          </span>
                        </div>
                        <p className="type-body text-ink">
                          {formatIstDateTime(appt.slot_start)} – {formatIstTimeOnly(appt.slot_end)}
                        </p>
                        {appt.doctor_note && (
                          <p
                            className={
                              appt.status === 'cancelled'
                                ? 'type-caption font-bold text-danger-fg'
                                : 'type-caption text-muted'
                            }
                          >
                            {appt.status === 'cancelled'
                              ? `Doctor cancellation note: ${appt.doctor_note}`
                              : `Doctor note: ${appt.doctor_note}`}
                          </p>
                        )}
                        {appt.status === 'reschedule_suggested' && appt.suggested_start && (
                          <p className="type-caption font-bold text-primary">
                            Doctor suggested a new time: {formatIstDateTime(appt.suggested_start)}
                          </p>
                        )}
                        {appt.visit_type === 'online' &&
                          appt.status === 'accepted' &&
                          !canJoinNow &&
                          isOpen && (
                            <p className="type-caption text-muted">
                              Video link opens 15 minutes before your visit.
                            </p>
                          )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {canJoinNow && appt.jitsi_meeting_url && (
                          <a
                            href={appt.jitsi_meeting_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
                          >
                            <Video className="h-4 w-4" aria-hidden="true" />
                            <span>Join video call</span>
                          </a>
                        )}

                        {appt.status === 'reschedule_suggested' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleAcceptSuggestedTime(appt.id)}
                              className="inline-flex min-h-[48px] items-center rounded-full bg-primary px-4 type-caption font-bold text-on-primary"
                            >
                              Accept suggested time
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCancelAppointment(appt.id, true)}
                              className="inline-flex min-h-[48px] items-center rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                            >
                              Decline suggested time
                            </button>
                          </>
                        )}

                        {isOpen && (
                          <button
                            type="button"
                            onClick={() => handleExportSingleIcs(appt)}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                          >
                            <Download className="h-4 w-4 text-primary" aria-hidden="true" />
                            <span>Add to calendar (.ics)</span>
                          </button>
                        )}

                        {isOpen && confirmCancelId !== appt.id && (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(appt.id)}
                            className="inline-flex min-h-[48px] items-center rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Plain inline cancellation confirmation */}
                    {confirmCancelId === appt.id && (
                      <div
                        role="alertdialog"
                        aria-label="Confirm appointment cancellation"
                        className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-danger-fg/30 bg-danger-bg p-4"
                      >
                        <p className="type-caption font-bold text-ink">
                          Cancel this appointment? This cannot be undone.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCancelAppointment(appt.id, false)}
                            className="inline-flex min-h-[48px] items-center rounded-full bg-danger-fg px-4 type-caption font-bold text-card"
                          >
                            Yes, cancel visit
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(null)}
                            className="inline-flex min-h-[48px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
                          >
                            Keep visit
                          </button>
                        </div>
                      </div>
                    )}

                    {/* What I shared with this doctor + Withdraw button */}
                    {sharedWithDoctor && (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-border-subtle bg-subtle px-4 py-3">
                        <div className="space-y-0.5">
                          <p className="type-caption font-bold text-ink">
                            Shared with this doctor: {sharedTags.join(', ') || 'None'}
                          </p>
                          <p className="text-[13px] text-muted">
                            Expires {new Date(sharedWithDoctor.expires_at).toLocaleString()}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleWithdrawRequest(sharedWithDoctor)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                        >
                          <ShieldOff className="h-4 w-4" aria-hidden="true" />
                          <span>Withdraw</span>
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* Additional sharing records not tied to an appointment row */}
          <section aria-labelledby="all-shares-heading" className="space-y-4">
            <div>
              <h2 id="all-shares-heading" className="type-heading text-ink">
                What I shared with doctors ({requests.length})
              </h2>
              <p className="mt-1 type-caption text-muted">
                Withdraw sharing at any time to stop a doctor from viewing your data.
              </p>
            </div>

            {requests.length === 0 ? (
              <div className="glass-card p-6">
                <p className="type-body text-muted">
                  You have not shared your data with any doctor.
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {requests.map((req) => {
                  const isOpenStatus = req.status === 'pending' || req.status === 'accepted';
                  const expired = new Date(req.expires_at).getTime() <= Date.now();
                  const canWithdraw = isOpenStatus && !expired;
                  const displayStatus = isOpenStatus && expired ? 'expired' : req.status;
                  const sharedList = [
                    req.share_profile && 'Profile',
                    req.share_medicines && 'Medicines',
                    req.share_dose_logs && 'Dose logs',
                  ].filter(Boolean);

                  return (
                    <li
                      key={req.id}
                      className="glass-card flex flex-wrap items-center justify-between gap-4 p-5"
                    >
                      <div className="space-y-1">
                        <p className="type-body font-bold text-ink">
                          {doctorLookup[req.doctor_user_id]?.name || 'Doctor'} ·{' '}
                          <span className="capitalize">{displayStatus}</span>
                        </p>
                        <p className="type-caption text-muted">
                          Shared: {sharedList.join(', ') || 'None'} · Expires{' '}
                          {new Date(req.expires_at).toLocaleString()}
                        </p>
                        {req.note && <p className="type-caption text-muted">Note: {req.note}</p>}
                      </div>

                      {canWithdraw && (
                        <button
                          type="button"
                          onClick={() => void handleWithdrawRequest(req)}
                          className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                        >
                          <ShieldOff className="h-4 w-4" aria-hidden="true" />
                          <span>Withdraw</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
