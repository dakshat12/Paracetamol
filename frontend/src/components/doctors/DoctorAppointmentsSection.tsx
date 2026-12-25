import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Calendar, CalendarOff, Check, Clock, Plus, Trash2, Video, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../../lib/plainErrors';
import {
  DAY_OF_WEEK_LABELS,
  findOverlappingAvailabilityWindows,
  formatBookingError,
  formatIstDateTime,
  formatIstTimeOnly,
  formatShortDateKey,
  getIstDateKey,
  SLOT_LENGTH_OPTIONS,
  VISIT_TYPE_LABELS,
  type AppointmentStatus,
  type VisitType,
  type WeeklyAvailabilityRule,
} from '../../lib/appointmentsExport';

export interface DoctorAppointmentRow {
  id: string;
  patient_user_id: string;
  patientName: string;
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

export type SingleDateOverrideKind = 'custom_hours' | 'blocked' | 'time_off';

export interface SingleDateOverride {
  dateKey: string;
  kind: SingleDateOverrideKind;
  startTime?: string;
  endTime?: string;
  note?: string;
}

interface TimeWindowDraft {
  id: string;
  start_time: string;
  end_time: string;
}

interface DayDraft {
  day_of_week: number;
  is_active: boolean;
  windows: TimeWindowDraft[];
}

function makeWindowId(dow: number, idx: number): string {
  return `w-${dow}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

function buildDefaultSchedule(): DayDraft[] {
  return DAY_OF_WEEK_LABELS.map((_, dow) => ({
    day_of_week: dow,
    is_active: dow >= 1 && dow <= 6, // Mon-Sat by default
    windows:
      dow >= 1 && dow <= 5
        ? [
            { id: makeWindowId(dow, 0), start_time: '10:00', end_time: '13:00' },
            { id: makeWindowId(dow, 1), start_time: '16:00', end_time: '19:00' },
          ]
        : [{ id: makeWindowId(dow, 0), start_time: '10:00', end_time: '13:00' }],
  }));
}

function makeDemoIso(daysFromToday: number, hour: number, minute: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysFromToday);
  dt.setHours(hour, minute, 0, 0);
  return dt.toISOString();
}

function buildInitialDemoAppointments(): DoctorAppointmentRow[] {
  return [
    {
      id: 'demo-appt-1',
      patient_user_id: 'demo-sunita',
      patientName: 'Sunita Deshmukh (Aaji)',
      visit_type: 'clinic',
      slot_start: makeDemoIso(0, 11, 0),
      slot_end: makeDemoIso(0, 11, 30),
      status: 'pending',
      patient_note: 'Blood pressure follow-up and medicine review.',
      doctor_note: '',
      suggested_start: null,
      suggested_end: null,
      jitsi_meeting_url: null,
    },
    {
      id: 'demo-appt-2',
      patient_user_id: 'demo-rohan',
      patientName: 'Rohan Deshmukh',
      visit_type: 'online',
      slot_start: makeDemoIso(0, 16, 30),
      slot_end: makeDemoIso(0, 17, 0),
      status: 'accepted',
      patient_note: 'Reviewing mother’s Warfarin and Dolo 650 schedule.',
      doctor_note: '',
      suggested_start: null,
      suggested_end: null,
      jitsi_meeting_url: 'https://meet.jit.si/paracetamol-demo-visit',
    },
    {
      id: 'demo-appt-3',
      patient_user_id: 'demo-priya',
      patientName: 'Priya Joshi',
      visit_type: 'follow_up',
      slot_start: makeDemoIso(1, 10, 30),
      slot_end: makeDemoIso(1, 11, 0),
      status: 'pending',
      patient_note: 'Follow-up after ECG report.',
      doctor_note: '',
      suggested_start: null,
      suggested_end: null,
      jitsi_meeting_url: null,
    },
  ];
}

// In-memory store for demo mode & single-date overrides (persists across doctor tab navigation, never writes to Supabase)
let demoScheduleStore: DayDraft[] = buildDefaultSchedule();
let demoSlotLengthStore = 30;
let demoAppointmentsStore: DoctorAppointmentRow[] = buildInitialDemoAppointments();
let singleDateOverridesStore: SingleDateOverride[] = [];

export function getDemoDoctorAppointmentsSnapshot(): DoctorAppointmentRow[] {
  return demoAppointmentsStore;
}

function trimSeconds(timeStr: string): string {
  const parts = String(timeStr || '10:00').split(':');
  return `${parts[0] || '10'}:${parts[1] || '00'}`;
}

function toDatetimeLocalValue(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

interface DoctorAppointmentsSectionProps {
  doctorUserId: string;
  mode?: 'requests' | 'availability' | 'both';
  demoMode?: boolean;
  onAddSingleDateTimeOff?: (dateKey: string, note: string) => void;
  onAppointmentsChanged?: (appts: DoctorAppointmentRow[]) => void;
}

export function DoctorAppointmentsSection({
  doctorUserId,
  mode = 'both',
  demoMode = false,
  onAddSingleDateTimeOff,
  onAppointmentsChanged,
}: DoctorAppointmentsSectionProps) {
  const { handleSessionExpired } = useAuth();
  const [slotLength, setSlotLength] = useState<number>(() =>
    demoMode ? demoSlotLengthStore : 30,
  );
  const [schedule, setSchedule] = useState<DayDraft[]>(() =>
    demoMode ? demoScheduleStore : buildDefaultSchedule(),
  );
  const [appointments, setAppointments] = useState<DoctorAppointmentRow[]>(() =>
    demoMode ? demoAppointmentsStore : [],
  );
  const [dateOverrides, setDateOverrides] = useState<SingleDateOverride[]>(
    () => singleDateOverridesStore,
  );
  const [overrideDate, setOverrideDate] = useState<string>(() => getIstDateKey());
  const [overrideKind, setOverrideKind] = useState<SingleDateOverrideKind>('custom_hours');
  const [overrideStart, setOverrideStart] = useState('10:00');
  const [overrideEnd, setOverrideEnd] = useState('13:00');
  const [overrideNote, setOverrideNote] = useState('');

  const [savingSchedule, setSavingSchedule] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Suggest another time inline state
  const [suggestingId, setSuggestingId] = useState<string | null>(null);
  const [suggestStartLocal, setSuggestStartLocal] = useState('');
  const [suggestNote, setSuggestNote] = useState('');

  // Doctor cancel accepted appointment with reason inline state
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const showAvailability = mode === 'availability' || mode === 'both';
  const showRequests = mode === 'requests' || mode === 'both';

  const loadData = useCallback(async () => {
    if (demoMode) {
      setSlotLength(demoSlotLengthStore);
      setSchedule(demoScheduleStore);
      setAppointments(demoAppointmentsStore);
      setDateOverrides(singleDateOverridesStore);
      return;
    }
    if (!supabase) return;

    try {
      const [{ data: availRows, error: availErr }, { data: apptRows, error: apptErr }] =
        await withTimeout(
          Promise.all([
            supabase
              .from('doctor_availability')
              .select('day_of_week, start_time, end_time, slot_length_minutes, is_active')
              .eq('doctor_user_id', doctorUserId)
              .order('day_of_week', { ascending: true })
              .order('start_time', { ascending: true }),
            supabase
              .from('appointments')
              .select('*')
              .eq('doctor_user_id', doctorUserId)
              .order('slot_start', { ascending: true }),
          ]),
          12000,
        );

      if (isSessionExpiredError(availErr) || isSessionExpiredError(apptErr)) {
        void handleSessionExpired();
        setErrorMsg(toPlainServiceError(availErr || apptErr, 'database'));
        return;
      }
      if (availErr || apptErr) {
        setErrorMsg(toPlainServiceError(availErr || apptErr, 'database'));
      }

      const rules = (availRows ?? []) as WeeklyAvailabilityRule[];
      if (rules.length > 0) {
        setSlotLength(rules[0].slot_length_minutes || 30);
        const grouped = new Map<number, WeeklyAvailabilityRule[]>();
        for (const rule of rules) {
          const list = grouped.get(rule.day_of_week) ?? [];
          list.push(rule);
          grouped.set(rule.day_of_week, list);
        }

        setSchedule(
          DAY_OF_WEEK_LABELS.map((_, dow) => {
            const dayRules = grouped.get(dow) ?? [];
            const activeRules = dayRules.filter((r) => r.is_active);
            if (activeRules.length > 0) {
              return {
                day_of_week: dow,
                is_active: true,
                windows: activeRules.map((r, idx) => ({
                  id: makeWindowId(dow, idx),
                  start_time: trimSeconds(r.start_time),
                  end_time: trimSeconds(r.end_time),
                })),
              };
            }
            if (dayRules.length > 0) {
              return {
                day_of_week: dow,
                is_active: false,
                windows: dayRules.map((r, idx) => ({
                  id: makeWindowId(dow, idx),
                  start_time: trimSeconds(r.start_time),
                  end_time: trimSeconds(r.end_time),
                })),
              };
            }
            return {
              day_of_week: dow,
              is_active: false,
              windows: [{ id: makeWindowId(dow, 0), start_time: '10:00', end_time: '13:00' }],
            };
          }),
        );
      }

      const rawAppts = (apptRows ?? []) as Omit<DoctorAppointmentRow, 'patientName'>[];
      const patientIds = Array.from(new Set(rawAppts.map((a) => a.patient_user_id)));
      const nameMap = new Map<string, string>();
      if (patientIds.length > 0) {
        const { data: profs } = await withTimeout(
          supabase.from('profiles').select('id, full_name').in('id', patientIds),
          10000,
        );
        for (const p of profs ?? []) {
          nameMap.set(String(p.id), String(p.full_name || 'Patient'));
        }
      }

      setAppointments(
        rawAppts.map((a) => ({
          ...a,
          patientName: nameMap.get(a.patient_user_id) || 'Patient',
        })),
      );
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  }, [demoMode, doctorUserId, handleSessionExpired]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleAddWindow = (dow: number) => {
    setSchedule((prev) =>
      prev.map((day) => {
        if (day.day_of_week !== dow) return day;
        if (day.windows.length >= 6) return day;
        const lastEnd = day.windows[day.windows.length - 1]?.end_time || '13:00';
        const suggestedStart = lastEnd < '16:00' ? '16:00' : '18:00';
        const suggestedEnd = suggestedStart === '16:00' ? '19:00' : '20:00';
        return {
          ...day,
          is_active: true,
          windows: [
            ...day.windows,
            {
              id: makeWindowId(dow, day.windows.length),
              start_time: suggestedStart,
              end_time: suggestedEnd,
            },
          ],
        };
      }),
    );
  };

  const handleRemoveWindow = (dow: number, windowId: string) => {
    setSchedule((prev) =>
      prev.map((day) => {
        if (day.day_of_week !== dow) return day;
        const remaining = day.windows.filter((w) => w.id !== windowId);
        if (remaining.length === 0) {
          return {
            ...day,
            is_active: false,
            windows: [{ id: makeWindowId(dow, 0), start_time: '10:00', end_time: '13:00' }],
          };
        }
        return { ...day, windows: remaining };
      }),
    );
  };

  const handleUpdateWindow = (
    dow: number,
    windowId: string,
    field: 'start_time' | 'end_time',
    value: string,
  ) => {
    setSchedule((prev) =>
      prev.map((day) => {
        if (day.day_of_week !== dow) return day;
        return {
          ...day,
          windows: day.windows.map((w) =>
            w.id === windowId ? { ...w, [field]: value } : w,
          ),
        };
      }),
    );
  };

  const handleSaveDateOverride = (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    if (!overrideDate) {
      setErrorMsg('Choose a date to override.');
      return;
    }
    if (overrideKind === 'custom_hours' && overrideEnd <= overrideStart) {
      setErrorMsg('End time must be after start time.');
      return;
    }

    const entry: SingleDateOverride = {
      dateKey: overrideDate,
      kind: overrideKind,
      startTime: overrideKind === 'custom_hours' ? overrideStart : undefined,
      endTime: overrideKind === 'custom_hours' ? overrideEnd : undefined,
      note: overrideNote.trim().slice(0, 160) || undefined,
    };

    const next = [
      ...dateOverrides.filter((item) => item.dateKey !== overrideDate),
      entry,
    ].sort((a, b) => a.dateKey.localeCompare(b.dateKey));

    singleDateOverridesStore = next;
    setDateOverrides(next);
    setOverrideNote('');

    if (overrideKind === 'time_off') {
      onAddSingleDateTimeOff?.(overrideDate, entry.note || 'Single-day time off');
      setStatusMsg(`Marked ${formatShortDateKey(overrideDate)} as time off.`);
    } else if (overrideKind === 'blocked') {
      setStatusMsg(`Blocked ${formatShortDateKey(overrideDate)} for bookings.`);
    } else {
      setStatusMsg(
        `Saved custom hours (${overrideStart}–${overrideEnd}) for ${formatShortDateKey(overrideDate)}.`,
      );
    }
  };

  const handleRemoveDateOverride = (dateKey: string) => {
    const next = dateOverrides.filter((item) => item.dateKey !== dateKey);
    singleDateOverridesStore = next;
    setDateOverrides(next);
    setStatusMsg(`Removed date override for ${formatShortDateKey(dateKey)}.`);
  };

  const handleSaveAvailability = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    const payloadWindows: WeeklyAvailabilityRule[] = [];
    for (const day of schedule) {
      if (!day.is_active) continue;
      for (const win of day.windows) {
        payloadWindows.push({
          day_of_week: day.day_of_week,
          start_time: `${win.start_time}:00`,
          end_time: `${win.end_time}:00`,
          slot_length_minutes: slotLength,
          is_active: true,
        });
      }
    }

    const overlapError = findOverlappingAvailabilityWindows(payloadWindows);
    if (overlapError) {
      setErrorMsg(overlapError);
      return;
    }

    if (demoMode) {
      demoScheduleStore = schedule;
      demoSlotLengthStore = slotLength;
      setStatusMsg('Weekly availability saved in memory (demo mode).');
      return;
    }

    if (!supabase) return;

    setSavingSchedule(true);
    try {
      const { error } = await withTimeout(
        supabase.rpc('save_my_doctor_availability', {
          p_windows: payloadWindows,
        }),
        15000,
      );

      if (error) {
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
        }
        setErrorMsg(formatBookingError(error.message));
        return;
      }

      setStatusMsg('Weekly availability windows and slot length saved.');
      await loadData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleAppointmentAction = async (
    apptId: string,
    action: 'accept' | 'decline',
  ) => {
    setErrorMsg(null);
    setStatusMsg(null);

    if (demoMode) {
      const nextStatus: AppointmentStatus = action === 'accept' ? 'accepted' : 'declined';
      const next = appointments.map((a) =>
        a.id === apptId ? { ...a, status: nextStatus } : a,
      );
      demoAppointmentsStore = next;
      setAppointments(next);
      onAppointmentsChanged?.(next);
      setStatusMsg(action === 'accept' ? 'Appointment accepted.' : 'Appointment declined.');
      return;
    }

    if (!supabase) return;

    try {
      const { error } = await withTimeout(
        supabase.rpc('respond_to_appointment', {
          p_appointment_id: apptId,
          p_action: action,
          p_doctor_note: '',
          p_suggested_start: null,
          p_suggested_end: null,
        }),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
        }
        setErrorMsg(formatBookingError(error.message));
        return;
      }

      setStatusMsg(action === 'accept' ? 'Appointment accepted.' : 'Appointment declined.');
      await loadData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    }
  };

  const handleOpenSuggest = (appt: DoctorAppointmentRow) => {
    setCancellingId(null);
    setSuggestingId(appt.id);
    setSuggestStartLocal(toDatetimeLocalValue(appt.slot_start));
    setSuggestNote(appt.doctor_note || '');
  };

  const handleSubmitSuggest = async (event: FormEvent, appt: DoctorAppointmentRow) => {
    event.preventDefault();
    if (!suggestStartLocal) return;
    setErrorMsg(null);
    setStatusMsg(null);

    const startDt = new Date(suggestStartLocal);
    if (Number.isNaN(startDt.getTime())) {
      setErrorMsg('Please choose a valid suggested date and time.');
      return;
    }

    const durationMs = Math.max(
      15 * 60 * 1000,
      new Date(appt.slot_end).getTime() - new Date(appt.slot_start).getTime(),
    );
    const endDt = new Date(startDt.getTime() + durationMs);

    if (demoMode) {
      const next = appointments.map((a) =>
        a.id === appt.id
          ? {
              ...a,
              status: 'reschedule_suggested' as AppointmentStatus,
              suggested_start: startDt.toISOString(),
              suggested_end: endDt.toISOString(),
              doctor_note: suggestNote.trim(),
            }
          : a,
      );
      demoAppointmentsStore = next;
      setAppointments(next);
      onAppointmentsChanged?.(next);
      setSuggestingId(null);
      setSuggestNote('');
      setStatusMsg('Suggested a new appointment time to the patient.');
      return;
    }

    if (!supabase) return;

    try {
      const { error } = await withTimeout(
        supabase.rpc('respond_to_appointment', {
          p_appointment_id: appt.id,
          p_action: 'suggest_time',
          p_doctor_note: suggestNote.trim(),
          p_suggested_start: startDt.toISOString(),
          p_suggested_end: endDt.toISOString(),
        }),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
        }
        setErrorMsg(formatBookingError(error.message));
        return;
      }

      setSuggestingId(null);
      setSuggestNote('');
      setStatusMsg('Suggested a new appointment time to the patient.');
      await loadData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    }
  };

  const handleOpenDoctorCancel = (appt: DoctorAppointmentRow) => {
    setSuggestingId(null);
    setCancellingId(appt.id);
    setCancelReason('');
  };

  const handleSubmitDoctorCancel = async (event: FormEvent, apptId: string) => {
    event.preventDefault();
    const trimmed = cancelReason.trim();
    if (!trimmed) {
      setErrorMsg('Please write a short reason so the patient knows why the visit was cancelled.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);

    if (demoMode) {
      const next = appointments.map((a) =>
        a.id === apptId
          ? { ...a, status: 'cancelled' as AppointmentStatus, doctor_note: trimmed }
          : a,
      );
      demoAppointmentsStore = next;
      setAppointments(next);
      onAppointmentsChanged?.(next);
      setCancellingId(null);
      setCancelReason('');
      setStatusMsg('Appointment cancelled. The patient can now see your cancellation note.');
      return;
    }

    if (!supabase) return;

    try {
      const { error } = await withTimeout(
        supabase.rpc('doctor_cancel_appointment', {
          p_appointment_id: apptId,
          p_reason: trimmed,
        }),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
        }
        setErrorMsg(formatBookingError(error.message));
        return;
      }

      setCancellingId(null);
      setCancelReason('');
      setStatusMsg('Appointment cancelled. The patient can now see your cancellation note.');
      await loadData();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    }
  };

  return (
    <div className="space-y-8">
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

      {/* Availability view: compact weekly summary, single-date override picker, and weekly hours editor */}
      {showAvailability && (
      <>
      <section
        aria-labelledby="weekly-summary-heading"
        className="glass-card p-5 sm:p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="weekly-summary-heading" className="type-heading text-ink">
              Weekly summary
            </h2>
            <p className="type-caption text-muted">
              Slot length: {slotLength} minutes · India time
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
          {schedule.map((day) => {
            const shortDay = DAY_OF_WEEK_LABELS[day.day_of_week].slice(0, 3);
            return (
              <div
                key={day.day_of_week}
                className={[
                  'rounded-[16px] border p-3 space-y-1',
                  day.is_active
                    ? 'border-border-subtle bg-card'
                    : 'border-border-subtle bg-subtle/60',
                ].join(' ')}
              >
                <p className="text-[13px] font-bold text-ink">{shortDay}</p>
                {day.is_active ? (
                  <div className="space-y-0.5 text-[12px] text-accent-text font-semibold">
                    {day.windows.map((w) => (
                      <p key={w.id}>
                        {w.start_time}–{w.end_time}
                      </p>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12px] text-muted">Day off</p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section
        aria-labelledby="single-date-override-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CalendarOff className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 id="single-date-override-heading" className="type-heading text-ink">
              Override a single date
            </h2>
          </div>
          <p className="max-w-[60ch] type-caption text-muted">
            Pick any date to change hours for that day, block bookings, or mark time off.
          </p>
        </div>

        <form onSubmit={handleSaveDateOverride} className="space-y-4 rounded-[20px] bg-subtle p-4 sm:p-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="override-date-input" className="block type-caption font-bold text-ink">
                Select date
              </label>
              <input
                id="override-date-input"
                type="date"
                required
                value={overrideDate}
                onChange={(e) => setOverrideDate(e.target.value)}
                className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body text-ink"
              />
            </div>

            <div>
              <span className="block type-caption font-bold text-ink">Action for this date</span>
              <div className="mt-1 grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'custom_hours', label: 'Change hours' },
                    { id: 'blocked', label: 'Block day' },
                    { id: 'time_off', label: 'Time off' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={overrideKind === opt.id}
                    onClick={() => setOverrideKind(opt.id)}
                    className={[
                      'min-h-[48px] rounded-[12px] border px-2 text-[13px] font-bold transition-colors',
                      overrideKind === opt.id
                        ? 'border-primary bg-primary text-on-primary'
                        : 'border-border-subtle bg-card text-ink hover:bg-canvas',
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {overrideKind === 'custom_hours' && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="time"
                aria-label="Override start time"
                value={overrideStart}
                onChange={(e) => setOverrideStart(e.target.value)}
                className="min-h-[48px] rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
              />
              <span className="type-caption text-muted">to</span>
              <input
                type="time"
                aria-label="Override end time"
                value={overrideEnd}
                onChange={(e) => setOverrideEnd(e.target.value)}
                className="min-h-[48px] rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
              />
            </div>
          )}

          <div>
            <label htmlFor="override-note-input" className="block type-caption font-bold text-ink">
              Note (optional)
            </label>
            <input
              id="override-note-input"
              type="text"
              maxLength={160}
              value={overrideNote}
              onChange={(e) => setOverrideNote(e.target.value)}
              placeholder="Half-day clinic or hospital rounds"
              className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body text-ink"
            />
          </div>

          <button
            type="submit"
            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Save date override</span>
          </button>
        </form>

        {dateOverrides.length > 0 && (
          <ul className="space-y-2">
            {dateOverrides.map((ov) => (
              <li
                key={ov.dateKey}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-border-subtle bg-canvas px-4 py-3"
              >
                <div className="space-y-0.5">
                  <p className="type-body font-bold text-ink">
                    {formatShortDateKey(ov.dateKey)} ·{' '}
                    {ov.kind === 'custom_hours'
                      ? `${ov.startTime}–${ov.endTime}`
                      : ov.kind === 'blocked'
                        ? 'Day blocked'
                        : 'Time off'}
                  </p>
                  {ov.note && <p className="type-caption text-muted">{ov.note}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveDateOverride(ov.dateKey)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>Remove</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Weekly availability editor (supports multiple non-overlapping windows per day in India time) */}
      <section
        aria-labelledby="weekly-availability-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="weekly-availability-heading" className="type-heading text-ink">
              Weekly availability and slot length (India time)
            </h2>
            <p className="mt-1 max-w-[60ch] type-caption text-muted">
              Add one or more non-overlapping hours per day (for example 10:00–13:00 and
              16:00–19:00). Patients can only book slots inside these windows.
            </p>
          </div>

          <div>
            <label htmlFor="slot-length-select" className="block type-caption font-bold text-ink">
              Slot length
            </label>
            <select
              id="slot-length-select"
              value={slotLength}
              onChange={(e) => setSlotLength(Number(e.target.value))}
              className="mt-1 min-h-[48px] rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
            >
              {SLOT_LENGTH_OPTIONS.map((mins) => (
                <option key={mins} value={mins}>
                  {mins} minutes
                </option>
              ))}
            </select>
          </div>
        </div>

        <form onSubmit={handleSaveAvailability} className="space-y-3">
          <div className="divide-y divide-border-subtle rounded-[20px] border border-border-subtle bg-canvas p-4">
            {schedule.map((day) => (
              <div
                key={day.day_of_week}
                className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
              >
                <label className="flex min-w-[140px] min-h-[44px] items-center gap-2.5 type-body font-bold text-ink">
                  <input
                    type="checkbox"
                    checked={day.is_active}
                    onChange={(e) =>
                      setSchedule((prev) =>
                        prev.map((item) =>
                          item.day_of_week === day.day_of_week
                            ? { ...item, is_active: e.target.checked }
                            : item,
                        ),
                      )
                    }
                    className="h-4 w-4 accent-[#A84B2B]"
                  />
                  <span>{DAY_OF_WEEK_LABELS[day.day_of_week]}</span>
                </label>

                {day.is_active ? (
                  <div className="flex flex-1 flex-col gap-2 sm:items-end">
                    {day.windows.map((win, idx) => (
                      <div key={win.id} className="flex flex-wrap items-center gap-2">
                        <input
                          type="time"
                          aria-label={`${DAY_OF_WEEK_LABELS[day.day_of_week]} window ${idx + 1} start time`}
                          value={win.start_time}
                          onChange={(e) =>
                            handleUpdateWindow(day.day_of_week, win.id, 'start_time', e.target.value)
                          }
                          className="min-h-[44px] rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
                        />
                        <span className="type-caption text-muted">to</span>
                        <input
                          type="time"
                          aria-label={`${DAY_OF_WEEK_LABELS[day.day_of_week]} window ${idx + 1} end time`}
                          value={win.end_time}
                          onChange={(e) =>
                            handleUpdateWindow(day.day_of_week, win.id, 'end_time', e.target.value)
                          }
                          className="min-h-[44px] rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
                        />
                        {day.windows.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveWindow(day.day_of_week, win.id)}
                            aria-label={`Remove window ${idx + 1} on ${DAY_OF_WEEK_LABELS[day.day_of_week]}`}
                            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-border-subtle bg-card px-3 text-[13px] font-bold text-muted hover:text-ink"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    ))}

                    {day.windows.length < 6 && (
                      <button
                        type="button"
                        onClick={() => handleAddWindow(day.day_of_week)}
                        className="inline-flex min-h-[40px] items-center gap-1 rounded-full border border-border-subtle bg-card px-3.5 text-[13px] font-bold text-primary hover:bg-subtle"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add time window</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="type-caption text-muted sm:pt-2.5">Day off</span>
                )}
              </div>
            ))}
          </div>

          <button
            type="submit"
            disabled={savingSchedule}
            className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
          >
            {savingSchedule ? 'Saving...' : 'Save weekly availability'}
          </button>
        </form>
      </section>
      </>
      )}

      {/* Incoming appointments list */}
      {showRequests && (
      <section aria-labelledby="doctor-appointments-heading" className="space-y-4">
        <div className="flex items-center gap-2">
          <Calendar className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 id="doctor-appointments-heading" className="type-heading text-ink">
            Appointments ({appointments.length})
          </h2>
        </div>

        {appointments.length === 0 ? (
          <div className="rounded-[28px] border border-border-subtle bg-card p-6">
            <p className="type-body text-muted">
              No appointment bookings yet. Once approved and your weekly hours are saved, patients
              can request clinic, online, or follow-up slots.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {appointments.map((appt) => {
              const canRespond =
                appt.status === 'pending' || appt.status === 'reschedule_suggested';
              const canCancelAccepted = appt.status === 'accepted';
              const badgeTone =
                appt.status === 'accepted'
                  ? 'bg-safe-bg text-safe-fg'
                  : appt.status === 'declined' || appt.status === 'cancelled'
                    ? 'bg-unknown-bg text-unknown-fg'
                    : 'bg-caution-bg text-caution-fg';

              return (
                <li
                  key={appt.id}
                  className="space-y-4 rounded-[28px] border border-border-subtle bg-card p-6"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="type-heading text-ink">{appt.patientName}</h3>
                        <span
                          className={`rounded-full px-3 py-0.5 type-caption font-bold capitalize ${badgeTone}`}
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

                      {appt.patient_note && (
                        <p className="type-caption text-muted">Patient note: {appt.patient_note}</p>
                      )}

                      {appt.status === 'cancelled' && appt.doctor_note && (
                        <p className="type-caption font-bold text-danger-fg">
                          Cancellation reason: {appt.doctor_note}
                        </p>
                      )}

                      {appt.suggested_start && appt.suggested_end && (
                        <p className="type-caption font-bold text-primary">
                          Suggested new time: {formatIstDateTime(appt.suggested_start)}
                        </p>
                      )}

                      {appt.visit_type === 'online' &&
                        appt.jitsi_meeting_url &&
                        appt.status !== 'declined' &&
                        appt.status !== 'cancelled' && (
                          <a
                            href={appt.jitsi_meeting_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-primary/30 bg-subtle px-4 type-caption font-bold text-primary no-underline hover:bg-canvas"
                          >
                            <Video className="h-4 w-4" aria-hidden="true" />
                            <span>Open Jitsi video link</span>
                          </a>
                        )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {canRespond && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleAppointmentAction(appt.id, 'accept')}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                            <span>Accept</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenSuggest(appt)}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                          >
                            <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                            <span>Suggest time</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAppointmentAction(appt.id, 'decline')}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                            <span>Decline</span>
                          </button>
                        </>
                      )}

                      {canCancelAccepted && (
                        <button
                          type="button"
                          onClick={() => handleOpenDoctorCancel(appt)}
                          className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                          <span>Cancel with note</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {cancellingId === appt.id && (
                    <form
                      onSubmit={(e) => void handleSubmitDoctorCancel(e, appt.id)}
                      className="space-y-3 rounded-[20px] border border-danger-fg/30 bg-danger-bg p-4"
                    >
                      <p className="type-caption font-bold text-danger-fg">
                        Cancel accepted appointment with {appt.patientName}
                      </p>
                      <div>
                        <label
                          htmlFor={`cancel-reason-${appt.id}`}
                          className="block type-caption font-bold text-ink"
                        >
                          Reason shown to patient (required)
                        </label>
                        <input
                          id={`cancel-reason-${appt.id}`}
                          type="text"
                          required
                          maxLength={500}
                          value={cancelReason}
                          onChange={(e) => setCancelReason(e.target.value)}
                          placeholder="Emergency surgery came up; please rebook for tomorrow evening."
                          className="mt-1 min-h-[48px] w-full rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
                        />
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-danger-fg px-5 type-caption font-bold text-card"
                        >
                          Confirm cancellation
                        </button>
                        <button
                          type="button"
                          onClick={() => setCancellingId(null)}
                          className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
                        >
                          Keep appointment
                        </button>
                      </div>
                    </form>
                  )}

                  {suggestingId === appt.id && (
                    <form
                      onSubmit={(e) => void handleSubmitSuggest(e, appt)}
                      className="space-y-3 rounded-[20px] border border-border-subtle bg-subtle p-4"
                    >
                      <p className="type-caption font-bold text-ink">
                        Suggest another time for {appt.patientName}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor={`suggest-dt-${appt.id}`}
                            className="block type-caption font-bold text-ink"
                          >
                            New date and start time
                          </label>
                          <input
                            id={`suggest-dt-${appt.id}`}
                            type="datetime-local"
                            required
                            value={suggestStartLocal}
                            onChange={(e) => setSuggestStartLocal(e.target.value)}
                            className="mt-1 min-h-[48px] w-full rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`suggest-note-${appt.id}`}
                            className="block type-caption font-bold text-ink"
                          >
                            Short note (optional)
                          </label>
                          <input
                            id={`suggest-note-${appt.id}`}
                            type="text"
                            value={suggestNote}
                            onChange={(e) => setSuggestNote(e.target.value)}
                            placeholder="Morning clinic is full; 4 PM is open."
                            className="mt-1 min-h-[48px] w-full rounded-[12px] border border-border-subtle bg-card px-3 type-caption text-ink"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary"
                        >
                          Send suggested time
                        </button>
                        <button
                          type="button"
                          onClick={() => setSuggestingId(null)}
                          className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      )}
    </div>
  );
}
