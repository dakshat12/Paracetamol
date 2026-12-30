import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  CalendarCheck,
  CalendarClock,
  Check,
  ExternalLink,
  Eye,
  FileImage,
  FileText,
  IdCard,
  Loader2,
  MessageCircle,
  Pill,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  DoctorAppointmentsSection,
  getDemoDoctorAppointmentsSnapshot,
} from '../components/doctors/DoctorAppointmentsSection';
import {
  DoctorProfileEditor,
  DoctorTimeOffSection,
  type DoctorTimeOffRow,
  type EditableDoctorProfile,
} from '../components/doctors/DoctorTimeOffAndProfile';
import { HealthChatbotSection } from '../components/landing/HealthChatbotSection';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { usePageSpeechData } from '../context/PageSpeechContext';
import { getTranslation } from '../i18n';
import { supabase } from '../lib/supabase';
import {
  canDoctorViewSharedReportsAndConditions,
  fetchDoctorSharedRecords,
  type DoctorSharedCondition,
  type DoctorSharedReport,
  type FetchDoctorSharedRecordsResult,
} from '../lib/doctorSharedRecords';
import {
  createReportSignedUrl,
  formatFileSize,
} from '../lib/medicalReportsApi';
import {
  getIstDateKey,
  getUpcomingAppointmentDates,
  isDateInTimeOff,
  formatIstTimeOnly,
  VISIT_TYPE_LABELS,
  type VisitType,
} from '../lib/appointmentsExport';
import {
  computeStatusBreakdown,
  computeStreaks,
  toLocalDateKey,
} from '../lib/historyStats';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import { formatMedicineLineText } from '../lib/formatMedicineText';

interface DoctorProfileRow {
  user_id: string;
  full_name: string;
  speciality: string;
  registration_number: string;
  city: string;
  clinic_address?: string;
  languages: string[];
  consultation_mode: 'in_person' | 'online' | 'both';
  status: 'pending' | 'approved' | 'rejected';
  bio?: string;
  accepting_new_bookings?: boolean;
}

interface DoctorTodayAppointment {
  id: string;
  visit_type: VisitType;
  slot_start: string;
  slot_end: string;
  status: string;
}

export type DoctorDashboardSection = 'home' | 'requests' | 'availability' | 'profile';

interface IncomingRequest {
  id: string;
  patient_user_id: string;
  patientName: string;
  note: string;
  share_profile: boolean;
  share_medicines: boolean;
  share_dose_logs: boolean;
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  expires_at: string;
}

interface SharedPatientSnapshot {
  requestId: string;
  patientName: string;
  shareProfile: boolean;
  shareDoseLogs: boolean;
  profile: {
    blood_group: string;
    weight_kg: string;
    allergies: string[];
    conditions: string[];
    kidney_notes: string;
    liver_notes: string;
  } | null;
  confirmedConditions: DoctorSharedCondition[];
  sharedReports: DoctorSharedReport[];
  recordsNotice?: string;
  medicines: { id: string; name: string; schedule_note: string; resolved_ingredient: string | null }[];
  doseLogs: { id: string; medicine_name: string; date_key: string; status: string; display_time: string }[];
  blockedMessage?: string;
}

function formatDoctorDate(dateKey: string | null): string {
  if (!dateKey) return '';
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return dateKey;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(dt.getTime())) return dateKey;
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

const INITIAL_DEMO_DOCTOR_PROFILE: DoctorProfileRow = {
  user_id: 'demo-doctor-1',
  full_name: 'Dr. Meera Kulkarni',
  speciality: 'Cardiologist',
  registration_number: 'MMC-2018-48219',
  city: 'Pune',
  clinic_address: 'FC Road, Shivajinagar, Pune',
  languages: ['English', 'Marathi', 'Hindi'],
  consultation_mode: 'both',
  status: 'approved',
  bio: 'Dr. Meera Kulkarni is a cardiologist with 12 years of experience in blood pressure, heart health, and senior medicine reviews. She consults in English, Marathi, and Hindi.',
  accepting_new_bookings: true,
};

function buildInitialDemoRequests(): IncomingRequest[] {
  const inSevenDays = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  return [
    {
      id: 'demo-req-1',
      patient_user_id: 'demo-sunita',
      patientName: 'Sunita Deshmukh (Aaji)',
      note: 'Sharing medicines and blood pressure history before clinic review.',
      share_profile: true,
      share_medicines: true,
      share_dose_logs: true,
      status: 'pending',
      expires_at: inSevenDays,
    },
    {
      id: 'demo-req-2',
      patient_user_id: 'demo-rohan',
      patientName: 'Rohan Deshmukh',
      note: 'Caregiver summary for mother’s evening medicines.',
      share_profile: true,
      share_medicines: true,
      share_dose_logs: false,
      status: 'accepted',
      expires_at: inSevenDays,
    },
  ];
}

function buildDemoSnapshot(req: IncomingRequest): SharedPatientSnapshot {
  const todayKey = toLocalDateKey(new Date());
  const canViewSharedProfile = canDoctorViewSharedReportsAndConditions(req);
  return {
    requestId: req.id,
    patientName: req.patientName,
    shareProfile: req.share_profile,
    shareDoseLogs: req.share_dose_logs,
    profile: canViewSharedProfile
      ? {
          blood_group: 'O+',
          weight_kg: '58 kg',
          allergies: ['Penicillin', 'Sulfa drugs'],
          conditions: ['Hypertension', 'Atrial fibrillation'],
          kidney_notes: 'Mild age-related reduction (eGFR 62)',
          liver_notes: 'Normal',
        }
      : null,
    confirmedConditions: canViewSharedProfile
      ? [
          {
            id: 'demo-cond-1',
            name: 'Hypertension',
            status: 'confirmed',
            isCritical: true,
            source: 'report',
            reportId: 'demo-rep-1',
            reportTitle: 'Cardiology Follow-up & ECG Summary',
            reportDate: '2026-11-18',
            confirmedAt: '2026-11-19T09:00:00Z',
          },
          {
            id: 'demo-cond-2',
            name: 'Vitamin D Deficiency',
            status: 'resolved',
            isCritical: false,
            source: 'report',
            reportId: 'demo-rep-2',
            reportTitle: 'Annual Blood Panel',
            reportDate: '2026-08-12',
            confirmedAt: '2026-08-14T10:30:00Z',
          },
        ]
      : [],
    sharedReports: canViewSharedProfile
      ? [
          {
            id: 'demo-rep-1',
            title: 'Cardiology Follow-up & ECG Summary',
            reportType: 'discharge_summary',
            reportDate: '2026-11-18',
            filePath: '',
            fileMime: 'application/pdf',
            fileSize: 428000,
            summary: 'Blood pressure stable on current therapy; routine follow-up advised.',
            isDemo: true,
          },
          {
            id: 'demo-rep-2',
            title: 'Annual Blood Panel',
            reportType: 'blood_test',
            reportDate: '2026-08-12',
            filePath: '',
            fileMime: 'application/pdf',
            fileSize: 215000,
            summary: 'Routine CBC and metabolic panel reviewed.',
            isDemo: true,
          },
        ]
      : [],
    medicines: req.share_medicines
      ? [
          {
            id: 'dm-1',
            name: 'Amlodipine 5 mg',
            schedule_note: '8:00 AM · After breakfast',
            resolved_ingredient: 'Amlodipine',
          },
          {
            id: 'dm-2',
            name: 'Dolo 650',
            schedule_note: '1:30 PM · After lunch, if knee aches',
            resolved_ingredient: 'Paracetamol',
          },
          {
            id: 'dm-3',
            name: 'Warfarin 2 mg',
            schedule_note: '9:00 PM · Same time nightly',
            resolved_ingredient: 'Warfarin',
          },
        ]
      : [],
    doseLogs: req.share_dose_logs
      ? [
          {
            id: 'dl-1',
            medicine_name: 'Amlodipine 5 mg',
            date_key: todayKey,
            status: 'taken',
            display_time: '8:05 AM',
          },
          {
            id: 'dl-2',
            medicine_name: 'Warfarin 2 mg',
            date_key: todayKey,
            status: 'taken',
            display_time: '9:00 PM',
          },
        ]
      : [],
  };
}

function buildInitialDemoTimeOff(): DoctorTimeOffRow[] {
  const dt = new Date();
  dt.setDate(dt.getDate() + 5);
  const key = getIstDateKey(dt.getTime());
  return [
    {
      id: 'demo-to-1',
      start_date: key,
      end_date: key,
      note: 'Cardiology conference',
    },
  ];
}

// In-memory demo stores so changes persist across doctor tab navigation without writing to Supabase
let demoDoctorProfileStore: DoctorProfileRow = INITIAL_DEMO_DOCTOR_PROFILE;
let demoRequestsStore: IncomingRequest[] = buildInitialDemoRequests();
let demoTimeOffStore: DoctorTimeOffRow[] = buildInitialDemoTimeOff();

const PROFILE_PROMPT_SESSION_KEY = 'paracetamol.doctorProfilePromptDismissed';

function isProfilePromptDismissed(userId: string): boolean {
  try {
    return sessionStorage.getItem(`${PROFILE_PROMPT_SESSION_KEY}.${userId}`) === '1';
  } catch {
    return false;
  }
}

function markProfilePromptDismissed(userId: string): void {
  try {
    sessionStorage.setItem(`${PROFILE_PROMPT_SESSION_KEY}.${userId}`, '1');
  } catch {
    // Ignore storage errors
  }
}

const DOCTOR_HOME_QUICK_LINKS = [
  { to: '/doctor/requests', label: 'Requests', description: 'Accept or decline visits', icon: CalendarCheck },
  { to: '/doctor/availability', label: 'Availability', description: 'Weekly hours & date overrides', icon: CalendarClock },
  { to: '/doctor/chat', label: 'Chat', description: 'Health Q&A assistant', icon: MessageCircle },
  { to: '/doctor/safety', label: 'Safety check', description: 'Fixed-rule clash checker', icon: ShieldAlert },
  { to: '/doctor/medicines', label: 'Medicines', description: 'Ingredients & schedules', icon: Pill },
  { to: '/doctor/reports', label: 'Reports and PDF', description: 'Summaries & exports', icon: FileText },
  { to: '/doctor/card', label: 'Emergency card', description: 'Printable emergency view', icon: IdCard },
];

export function DoctorChatPage() {
  return (
    <div className="space-y-6 pb-8">
      <header className="glass-card p-5 sm:p-6 space-y-2">
        <p className="type-caption font-bold text-accent-text">Doctor workspace</p>
        <h1 className="type-display text-ink">Health assistant</h1>
        <p className="max-w-[60ch] type-body text-muted">
          General health and medicine information in English, Hindi, or Marathi. Medicine pair
          questions run our fixed safety rules.
        </p>
      </header>

      <HealthChatbotSection variant="drawer" />
    </div>
  );
}

export function DoctorDashboardPage({
  section = 'home',
}: {
  section?: DoctorDashboardSection;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { profile, user, isDoctorDemo, handleSessionExpired } = useAuth();
  const { language } = useAppSettings();
  const t = getTranslation(language);
  const tr = t.medicalReports;
  const tdv = tr.doctorView;
  const { updatePageSpeechData } = usePageSpeechData();
  const locationState = (location.state as { completeProfile?: boolean } | null) ?? null;

  const [docProfile, setDocProfile] = useState<DoctorProfileRow | null>(() =>
    isDoctorDemo ? demoDoctorProfileStore : null,
  );
  const [requests, setRequests] = useState<IncomingRequest[]>(() =>
    isDoctorDemo ? demoRequestsStore : [],
  );
  const [doctorAppts, setDoctorAppts] = useState<DoctorTodayAppointment[]>(() =>
    isDoctorDemo ? getDemoDoctorAppointmentsSnapshot() : [],
  );
  const [timeOffRows, setTimeOffRows] = useState<DoctorTimeOffRow[]>(() =>
    isDoctorDemo ? demoTimeOffStore : [],
  );
  const [loading, setLoading] = useState(!isDoctorDemo);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeSnapshot, setActiveSnapshot] = useState<SharedPatientSnapshot | null>(null);
  const [openingReportId, setOpeningReportId] = useState<string | null>(null);
  const [reportOpenError, setReportOpenError] = useState<string | null>(null);

  const effectiveDoctorUserId = isDoctorDemo
    ? demoDoctorProfileStore.user_id
    : (user?.id ?? '');

  const loadDoctorWorkspace = useCallback(async () => {
    if (isDoctorDemo) {
      setDocProfile(demoDoctorProfileStore);
      setRequests(demoRequestsStore);
      setDoctorAppts(getDemoDoctorAppointmentsSnapshot());
      setTimeOffRows(demoTimeOffStore);
      setLoading(false);
      return;
    }

    if (!supabase || !user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);

    try {
      const [
        { data: dpRows, error: dpErr },
        { data: reqRows, error: reqErr },
        { data: apptRows },
      ] = await withTimeout(
        Promise.all([
          supabase.rpc('get_my_doctor_profile'),
          supabase
            .from('doctor_share_requests')
            .select('*')
            .eq('doctor_user_id', user.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('appointments')
            .select('id, visit_type, slot_start, slot_end, status')
            .eq('doctor_user_id', user.id)
            .order('slot_start', { ascending: true }),
        ]),
        12000,
      );
      setDoctorAppts((apptRows ?? []) as DoctorTodayAppointment[]);

      if (isSessionExpiredError(dpErr) || isSessionExpiredError(reqErr)) {
        void handleSessionExpired();
        setErrorMsg(toPlainServiceError(dpErr || reqErr, 'database'));
        return;
      }
      if (dpErr || reqErr) {
        setErrorMsg(toPlainServiceError(dpErr || reqErr, 'database'));
      }
      const ownDoctorRow = Array.isArray(dpRows)
        ? ((dpRows[0] as DoctorProfileRow | undefined) ?? null)
        : ((dpRows as DoctorProfileRow | null) ?? null);
      setDocProfile(ownDoctorRow);

      const rawReqs = (reqRows ?? []) as Omit<IncomingRequest, 'patientName'>[];
      const patientIds = Array.from(new Set(rawReqs.map((r) => r.patient_user_id)));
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

      const mappedRequests: IncomingRequest[] = rawReqs.map((r) => ({
        ...r,
        patientName: nameMap.get(r.patient_user_id) || 'Patient (access ended)',
      }));
      setRequests(mappedRequests);

      setActiveSnapshot((prev) => {
        if (!prev) return null;
        const matching = mappedRequests.find((r) => r.id === prev.requestId);
        if (
          !matching ||
          matching.status !== 'accepted' ||
          new Date(matching.expires_at).getTime() <= Date.now()
        ) {
          return null;
        }
        return prev;
      });
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoading(false);
    }
  }, [isDoctorDemo, user, handleSessionExpired]);

  useEffect(() => {
    void loadDoctorWorkspace();
  }, [loadDoctorWorkspace]);

  // One-time prompt for real doctors with an empty summary: redirect to /doctor/profile once
  useEffect(() => {
    if (isDoctorDemo || loading || !docProfile || !user) return;
    if (section === 'profile') return;
    if ((docProfile.bio ?? '').trim().length > 0) return;
    if (isProfilePromptDismissed(user.id)) return;
    markProfilePromptDismissed(user.id);
    navigate('/doctor/profile', { replace: true, state: { completeProfile: true } });
  }, [isDoctorDemo, loading, docProfile, user, section, navigate]);

  useEffect(() => {
    updatePageSpeechData({
      doctorWorkspaceStatus: docProfile?.status ?? null,
      doctorIncomingCount: requests.length,
    });
  }, [docProfile?.status, requests.length, updatePageSpeechData]);

  const handleRespond = async (req: IncomingRequest, nextStatus: 'accepted' | 'declined') => {
    if (req.status !== 'pending' || new Date(req.expires_at).getTime() <= Date.now()) {
      setErrorMsg('Only active pending requests can be accepted or declined.');
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);

    if (isDoctorDemo) {
      const next = requests.map((r) =>
        r.id === req.id ? { ...r, status: nextStatus } : r,
      );
      demoRequestsStore = next;
      setRequests(next);
      setStatusMsg(
        nextStatus === 'accepted'
          ? 'Request accepted. You can now view the shared data.'
          : 'Request declined.',
      );
      if (nextStatus === 'declined' && activeSnapshot?.requestId === req.id) {
        setActiveSnapshot(null);
      }
      return;
    }

    if (!supabase || !user) return;

    try {
      const { error } = await withTimeout(
        supabase
          .from('doctor_share_requests')
          .update({ status: nextStatus })
          .eq('id', req.id)
          .eq('doctor_user_id', user.id),
        12000,
      );

      if (error) {
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
        }
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      setStatusMsg(
        nextStatus === 'accepted'
          ? 'Request accepted. You can now view the shared data.'
          : 'Request declined.',
      );
      if (nextStatus === 'declined' && activeSnapshot?.requestId === req.id) {
        setActiveSnapshot(null);
      }
      await loadDoctorWorkspace();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleViewSharedData = async (req: IncomingRequest) => {
    setErrorMsg(null);
    setReportOpenError(null);

    const isExpired = new Date(req.expires_at).getTime() <= Date.now();
    if (req.status === 'pending') {
      setErrorMsg('Accept this request before viewing shared patient data.');
      return;
    }
    if (req.status !== 'accepted' || isExpired) {
      setActiveSnapshot({
        requestId: req.id,
        patientName: req.patientName,
        shareProfile: false,
        shareDoseLogs: false,
        profile: null,
        confirmedConditions: [],
        sharedReports: [],
        medicines: [],
        doseLogs: [],
        blockedMessage: 'Access has expired or been withdrawn by the patient.',
      });
      return;
    }

    if (isDoctorDemo) {
      setActiveSnapshot(buildDemoSnapshot(req));
      return;
    }

    if (!supabase || !user) return;

    try {
      void supabase.from('doctor_view_logs').insert({
        request_id: req.id,
        doctor_user_id: user.id,
        patient_user_id: req.patient_user_id,
      });

      const canLoadSharedRecords = canDoctorViewSharedReportsAndConditions(req);

      const [profRes, medRes, logRes, sharedRecordsRes] = await withTimeout(
        Promise.all([
          req.share_profile
            ? supabase
                .from('patient_profiles')
                .select('blood_group, weight_kg, allergies, conditions, kidney_notes, liver_notes')
                .eq('user_id', req.patient_user_id)
                .maybeSingle()
            : Promise.resolve({ data: null, error: null }),
          req.share_medicines
            ? supabase
                .from('medicines')
                .select('id, name, schedule_note, resolved_ingredient')
                .eq('patient_user_id', req.patient_user_id)
                .order('created_at', { ascending: true })
            : Promise.resolve({ data: [], error: null }),
          req.share_dose_logs
            ? supabase
                .from('dose_logs')
                .select('id, medicine_name, date_key, status, display_time')
                .eq('patient_user_id', req.patient_user_id)
                .order('date_key', { ascending: false })
                .limit(120)
            : Promise.resolve({ data: [], error: null }),
          canLoadSharedRecords
            ? fetchDoctorSharedRecords(req.patient_user_id, req)
            : Promise.resolve<FetchDoctorSharedRecordsResult>({
                allowed: false,
                conditions: [],
                reports: [],
              }),
        ]),
        12000,
      );

      const anyErr = profRes.error || medRes.error || logRes.error;
      if (
        (anyErr && isSessionExpiredError(anyErr)) ||
        sharedRecordsRes.sessionExpired
      ) {
        void handleSessionExpired();
        setErrorMsg(toPlainServiceError(anyErr || sharedRecordsRes.error, 'database'));
        return;
      }

      setActiveSnapshot({
        requestId: req.id,
        patientName: req.patientName,
        shareProfile: req.share_profile,
        shareDoseLogs: req.share_dose_logs,
        profile: (profRes.data as SharedPatientSnapshot['profile']) ?? null,
        confirmedConditions: sharedRecordsRes.conditions,
        sharedReports: sharedRecordsRes.reports,
        recordsNotice: sharedRecordsRes.error ? tdv.recordsUnavailable : undefined,
        medicines: (medRes.data ?? []) as SharedPatientSnapshot['medicines'],
        doseLogs: (logRes.data ?? []) as SharedPatientSnapshot['doseLogs'],
      });
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const handleOpenSharedReport = async (report: DoctorSharedReport) => {
    setReportOpenError(null);
    if (report.isDemo || !report.filePath) {
      setReportOpenError(tdv.demoReportNotice);
      return;
    }

    setOpeningReportId(report.id);
    const res = await createReportSignedUrl(report.filePath);
    setOpeningReportId(null);

    if (res.sessionExpired) {
      void handleSessionExpired();
      return;
    }

    if (!res.ok || !res.data) {
      setReportOpenError(res.error || tdv.openReportFailed);
      return;
    }

    window.open(res.data, '_blank', 'noopener,noreferrer');
  };

  const handleTimeOffChange = useCallback(
    (rows: DoctorTimeOffRow[]) => {
      if (isDoctorDemo) {
        demoTimeOffStore = rows;
      }
      setTimeOffRows(rows);
    },
    [isDoctorDemo],
  );

  const handleAddSingleDateTimeOff = useCallback(
    (dateKey: string, note: string) => {
      const nextRow: DoctorTimeOffRow = {
        id: `single-day-${dateKey}-${Date.now()}`,
        start_date: dateKey,
        end_date: dateKey,
        note,
      };
      setTimeOffRows((prev) => {
        const next = [...prev, nextRow].sort((a, b) => a.start_date.localeCompare(b.start_date));
        if (isDoctorDemo) {
          demoTimeOffStore = next;
        }
        return next;
      });
    },
    [isDoctorDemo],
  );

  const handleDemoProfileSave = useCallback((updates: Partial<EditableDoctorProfile>) => {
    demoDoctorProfileStore = { ...demoDoctorProfileStore, ...updates };
    setDocProfile(demoDoctorProfileStore);
  }, []);

  const approvalBadge =
    docProfile?.status === 'approved'
      ? 'bg-safe-bg text-safe-fg'
      : docProfile?.status === 'rejected'
        ? 'bg-danger-bg text-danger-fg'
        : 'bg-caution-bg text-caution-fg';

  const sectionHeading =
    section === 'requests'
      ? 'Requests'
      : section === 'availability'
        ? 'Availability'
        : section === 'profile'
          ? 'Doctor profile'
          : docProfile?.full_name || profile?.full_name || user?.email || 'Doctor workspace';

  const sectionSubtitle =
    section === 'requests'
      ? 'Accept or decline patient appointment bookings and read-only health sharing requests.'
      : section === 'availability'
        ? 'Set your weekly hours once, override any single date, and manage time off.'
        : section === 'profile'
          ? 'Update your public practice details and booking status.'
          : docProfile
            ? `${docProfile.speciality} · ${docProfile.city} · Reg: ${docProfile.registration_number} · Languages: ${docProfile.languages.join(', ')}`
            : 'Manage patient requests, weekly hours, and clinical tools.';

  const todayKey = getIstDateKey();
  const todaysAppts = doctorAppts.filter(
    (a) =>
      getIstDateKey(new Date(a.slot_start).getTime()) === todayKey &&
      a.status !== 'cancelled' &&
      a.status !== 'declined',
  );
  const onLeaveToday = isDateInTimeOff(todayKey, timeOffRows);
  const weekDays = getUpcomingAppointmentDates(7);

  return (
    <div className="space-y-6 pb-8">
      {/* Shared page header band matching patient pages */}
      <header className="glass-card p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex rounded-full bg-subtle px-3.5 py-1 type-caption font-bold text-primary">
                Doctor workspace
              </span>
              {isDoctorDemo && (
                <span className="inline-flex rounded-full bg-caution-bg px-3.5 py-1 type-caption font-bold text-caution-fg">
                  Demo mode
                </span>
              )}
              <span
                className={`inline-flex rounded-full px-3.5 py-1 type-caption font-bold capitalize ${approvalBadge}`}
              >
                Status: {docProfile?.status || (loading ? 'loading' : 'no profile')}
              </span>
            </div>
            <h1 className="type-display text-ink">{sectionHeading}</h1>
            <p className="max-w-[64ch] type-caption text-muted">{sectionSubtitle}</p>
          </div>

          {!isDoctorDemo && (
            <button
              type="button"
              onClick={() => void loadDoctorWorkspace()}
              disabled={loading}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          )}
        </div>
      </header>

      {!loading && !docProfile ? (
        <div
          role="note"
          className="rounded-[24px] border border-border-subtle bg-card p-6 type-body text-muted"
        >
          Your doctor profile is empty or was deleted. You are not listed in the patient directory,
          and appointment booking is off until a doctor profile is set up again.
        </div>
      ) : (
        docProfile?.status !== 'approved' && (
          <div
            role="note"
            className="rounded-[24px] border border-caution-fg/30 bg-caution-bg p-5 type-caption font-bold text-caution-fg"
          >
            {docProfile?.status === 'rejected'
              ? 'Your registration was not approved. You are not visible in the patient directory.'
              : 'Your profile is pending admin verification. Patients cannot see you in the directory until an admin approves your registration.'}
          </div>
        )
      )}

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

      {/* HOME: quick actions + today's schedule + 7-day week calendar */}
      {section === 'home' && docProfile && (
        <>
          <section aria-labelledby="doc-quick-links-heading" className="space-y-3">
            <h2
              id="doc-quick-links-heading"
              className="px-1 text-[0.8125rem] font-bold uppercase tracking-[0.06em] text-muted"
            >
              Quick actions
            </h2>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {DOCTOR_HOME_QUICK_LINKS.map(({ to, label, description, icon: Icon }) => (
                <li key={to} className="min-w-0">
                  <Link
                    to={to}
                    className="glass-card flex min-h-[104px] w-full flex-col items-start justify-between gap-2 p-4 text-left no-underline transition-colors hover:bg-subtle/60"
                  >
                    <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                    <div>
                      <p className="text-[15px] font-bold leading-snug text-ink">{label}</p>
                      <p className="mt-0.5 text-[12px] text-muted">{description}</p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="doc-today-heading"
            className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="doc-today-heading" className="type-heading text-ink">
                Today ({todaysAppts.length})
              </h2>
              <Link
                to="/doctor/requests"
                className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-primary no-underline hover:bg-subtle"
              >
                Open Requests
              </Link>
            </div>
            {onLeaveToday && (
              <p className="rounded-[16px] bg-caution-bg px-4 py-3 type-caption font-bold text-caution-fg">
                You are marked on leave today.
              </p>
            )}
            {todaysAppts.length === 0 ? (
              <p className="type-body text-muted">No visits scheduled for today.</p>
            ) : (
              <ul className="space-y-2.5">
                {todaysAppts.map((a) => (
                  <li
                    key={a.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] border border-border-subtle bg-canvas px-4 py-3"
                  >
                    <p className="type-body font-bold text-ink">
                      {formatIstTimeOnly(a.slot_start)} – {formatIstTimeOnly(a.slot_end)}
                    </p>
                    <p className="type-caption text-muted">
                      {VISIT_TYPE_LABELS[a.visit_type]} · {a.status.replace('_', ' ')}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            aria-labelledby="doc-week-heading"
            className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="doc-week-heading" className="type-heading text-ink">
                Week calendar
              </h2>
              <Link
                to="/doctor/availability"
                className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-primary no-underline hover:bg-subtle"
              >
                Edit Availability
              </Link>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {weekDays.map((d) => {
                const onLeave = isDateInTimeOff(d.dateKey, timeOffRows);
                const count = doctorAppts.filter(
                  (a) =>
                    getIstDateKey(new Date(a.slot_start).getTime()) === d.dateKey &&
                    a.status !== 'cancelled' &&
                    a.status !== 'declined',
                ).length;
                return (
                  <div
                    key={d.dateKey}
                    className={[
                      'rounded-[18px] border p-4 space-y-1',
                      onLeave
                        ? 'border-caution-fg/30 bg-caution-bg'
                        : 'border-border-subtle bg-canvas',
                    ].join(' ')}
                  >
                    <p className="type-caption font-bold text-ink">{d.label}</p>
                    <p className="type-caption text-muted">
                      {onLeave
                        ? 'On leave'
                        : count === 0
                          ? 'No visits'
                          : `${count} ${count === 1 ? 'visit' : 'visits'}`}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}

      {/* AVAILABILITY: compact weekly summary + single-date overrides + weekly editor + DoctorTimeOffSection */}
      {section === 'availability' && docProfile && effectiveDoctorUserId && (
        <>
          <DoctorAppointmentsSection
            doctorUserId={effectiveDoctorUserId}
            mode="availability"
            demoMode={isDoctorDemo}
            onAddSingleDateTimeOff={handleAddSingleDateTimeOff}
          />
          <DoctorTimeOffSection
            doctorUserId={effectiveDoctorUserId}
            demoMode={isDoctorDemo}
            externalRows={isDoctorDemo ? timeOffRows : undefined}
            onTimeOffChange={handleTimeOffChange}
          />
        </>
      )}

      {/* PROFILE: DoctorProfileEditor */}
      {section === 'profile' && docProfile && (
        <DoctorProfileEditor
          profile={docProfile}
          demoMode={isDoctorDemo}
          isSetupPrompt={
            !isDoctorDemo &&
            (Boolean(locationState?.completeProfile) || !(docProfile.bio ?? '').trim())
          }
          onSkipSetup={() => {
            if (user) markProfilePromptDismissed(user.id);
            navigate('/doctor', { replace: true });
          }}
          onDemoSave={handleDemoProfileSave}
          onSaved={async () => {
            if (user) markProfilePromptDismissed(user.id);
            await loadDoctorWorkspace();
            if (locationState?.completeProfile) {
              navigate('/doctor', { replace: true });
            }
          }}
        />
      )}

      {/* REQUESTS: appointments (requests & booked visits only — NO availability times) + patient sharing requests */}
      {section === 'requests' && docProfile && effectiveDoctorUserId && (
        <>
          <DoctorAppointmentsSection
            doctorUserId={effectiveDoctorUserId}
            mode="requests"
            demoMode={isDoctorDemo}
            onAppointmentsChanged={(appts) => setDoctorAppts(appts)}
          />

          <section aria-labelledby="incoming-heading" className="space-y-4">
            <h2 id="incoming-heading" className="type-heading text-ink">
              Incoming patient requests ({requests.length})
            </h2>

            {requests.length === 0 ? (
              <div className="rounded-[28px] border border-border-subtle bg-card p-6">
                <p className="type-body text-muted">
                  No patients have shared data with you yet. Row Level Security ensures you can only
                  see patients who send you an active, unexpired request.
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {requests.map((req) => {
                  const isOpenStatus = req.status === 'pending' || req.status === 'accepted';
                  const isExpired = new Date(req.expires_at).getTime() <= Date.now();
                  const isPendingActive = req.status === 'pending' && !isExpired;
                  const isAcceptedActive = req.status === 'accepted' && !isExpired;
                  const displayStatus = isOpenStatus && isExpired ? 'expired' : req.status;
                  const sharedTags = [
                    req.share_profile && 'Profile',
                    req.share_medicines && 'Medicines',
                    req.share_dose_logs && 'Dose logs',
                  ].filter(Boolean);

                  return (
                    <li
                      key={req.id}
                      className="flex flex-wrap items-start justify-between gap-4 rounded-[28px] border border-border-subtle bg-card p-6"
                    >
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="type-heading text-ink">{req.patientName}</h3>
                          <span
                            className={[
                              'rounded-full px-3 py-0.5 type-caption font-bold capitalize',
                              isAcceptedActive
                                ? 'bg-safe-bg text-safe-fg'
                                : req.status === 'withdrawn' || req.status === 'declined' || isExpired
                                  ? 'bg-unknown-bg text-unknown-fg'
                                  : 'bg-caution-bg text-caution-fg',
                            ].join(' ')}
                          >
                            {displayStatus}
                          </span>
                        </div>

                        {isPendingActive ? (
                          <p className="type-caption text-muted">
                            Accept this request to view the patient&apos;s shared data.
                          </p>
                        ) : isAcceptedActive ? (
                          <p className="type-caption text-muted">
                            Shared (read-only): {sharedTags.join(', ') || 'None'} · Expires{' '}
                            {new Date(req.expires_at).toLocaleString()}
                          </p>
                        ) : (
                          <p className="type-caption text-muted">
                            Access ended ({displayStatus}).
                          </p>
                        )}

                        {req.note && <p className="type-body text-ink">Note: {req.note}</p>}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {isAcceptedActive && (
                          <button
                            type="button"
                            onClick={() => void handleViewSharedData(req)}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                          >
                            <Eye className="h-4 w-4 text-primary" aria-hidden="true" />
                            <span>View shared data</span>
                          </button>
                        )}

                        {isPendingActive && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleRespond(req, 'accepted')}
                              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                            >
                              <Check className="h-4 w-4" aria-hidden="true" />
                              <span>Accept</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRespond(req, 'declined')}
                              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg px-4 type-caption font-bold text-danger-fg hover:opacity-90"
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                              <span>Decline</span>
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {activeSnapshot && (
            <section
              aria-labelledby="shared-viewer-heading"
              className="rounded-[28px] border-2 border-primary/40 bg-subtle p-6 sm:p-8 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="type-caption font-bold text-primary">Read-only patient summary</p>
                  <h2 id="shared-viewer-heading" className="type-heading text-ink">
                    {activeSnapshot.patientName}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSnapshot(null)}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
                >
                  Close summary
                </button>
              </div>

              {activeSnapshot.blockedMessage ? (
                <p className="rounded-[16px] bg-unknown-bg p-4 type-body font-bold text-unknown-fg">
                  {activeSnapshot.blockedMessage}
                </p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-2">
                    <h3 className="type-caption font-bold text-primary">Health profile</h3>
                    {activeSnapshot.profile ? (
                      <dl className="space-y-1.5 type-caption text-ink">
                        <div>
                          <dt className="font-bold text-muted">Blood group / Weight</dt>
                          <dd>
                            {activeSnapshot.profile.blood_group || '—'} ·{' '}
                            {activeSnapshot.profile.weight_kg || '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-bold text-danger-fg">Allergies</dt>
                          <dd>
                            {activeSnapshot.profile.allergies.length > 0
                              ? activeSnapshot.profile.allergies.join(', ')
                              : 'None recorded'}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-bold text-muted">Conditions</dt>
                          <dd>
                            {activeSnapshot.profile.conditions.length > 0
                              ? activeSnapshot.profile.conditions.join(', ')
                              : 'None recorded'}
                          </dd>
                        </div>
                        <div>
                          <dt className="font-bold text-muted">Kidney / Liver</dt>
                          <dd>
                            {activeSnapshot.profile.kidney_notes || '—'} /{' '}
                            {activeSnapshot.profile.liver_notes || '—'}
                          </dd>
                        </div>
                      </dl>
                    ) : (
                      <p className="type-caption text-muted">Not shared by patient.</p>
                    )}
                  </div>

                  <div className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-2">
                    <h3 className="type-caption font-bold text-primary">Medicines</h3>
                    {activeSnapshot.medicines.length > 0 ? (
                      <ul className="space-y-1.5 type-caption text-ink">
                        {activeSnapshot.medicines.map((m) => (
                          <li key={m.id}>
                            <strong>{m.name}</strong>
                            {m.resolved_ingredient ? ` (${m.resolved_ingredient})` : ''}
                            {m.schedule_note ? ` — ${formatMedicineLineText(m.schedule_note)}` : ''}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="type-caption text-muted">None shared or none listed.</p>
                    )}
                  </div>

                  <div className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-3">
                    <h3 className="type-caption font-bold text-primary">
                      Dose history &amp; recent logs
                    </h3>
                    {!activeSnapshot.shareDoseLogs ? (
                      <p className="type-caption text-muted">Not shared by patient.</p>
                    ) : activeSnapshot.doseLogs.length > 0 ? (
                      (() => {
                        const historyInputs = activeSnapshot.doseLogs
                          .filter(
                            (l) =>
                              l.status === 'taken' ||
                              l.status === 'skipped' ||
                              l.status === 'snoozed' ||
                              l.status === 'missed',
                          )
                          .map((l) => ({
                            doseId: l.id,
                            profileId: activeSnapshot.requestId,
                            medicineName: l.medicine_name,
                            dateKey: l.date_key,
                            status: l.status as 'taken' | 'skipped' | 'snoozed' | 'missed',
                            displayTime: l.display_time,
                          }));
                        const stats = computeStatusBreakdown(historyInputs);
                        const streakStats = computeStreaks(
                          historyInputs,
                          toLocalDateKey(new Date()),
                        );

                        return (
                          <div className="space-y-3">
                            <div className="rounded-[14px] bg-subtle p-3 type-caption space-y-1">
                              <p className="font-bold text-ink">
                                {stats.onTimePercent}% taken ({stats.taken}/{stats.total})
                              </p>
                              <p className="text-muted">
                                Current streak: {streakStats.currentStreak}d · Best:{' '}
                                {streakStats.bestStreak}d
                              </p>
                            </div>
                            <ul className="space-y-1.5 type-caption text-ink">
                              {activeSnapshot.doseLogs.slice(0, 6).map((l) => (
                                <li key={l.id}>
                                  {l.date_key} · {l.medicine_name} —{' '}
                                  <span className="capitalize">{l.status}</span> ({l.display_time})
                                </li>
                              ))}
                            </ul>
                          </div>
                        );
                      })()
                    ) : (
                      <p className="type-caption text-muted">No recent dose logs shared.</p>
                    )}
                  </div>
                </div>
              )}

              {!activeSnapshot.blockedMessage && (
                <div className="grid gap-4 lg:grid-cols-2">
                  {/* Confirmed & resolved health conditions (read-only) */}
                  <div className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="type-caption font-bold text-primary">
                        {tdv.conditionsHeading}
                      </h3>
                      <span className="rounded-full bg-subtle px-2.5 py-0.5 text-[11px] font-bold text-muted">
                        {tdv.readOnlyBadge}
                      </span>
                    </div>

                    {!activeSnapshot.shareProfile ? (
                      <p className="type-caption text-muted">{tdv.profileNotShared}</p>
                    ) : activeSnapshot.recordsNotice ? (
                      <p className="rounded-[14px] bg-unknown-bg px-3.5 py-2.5 type-caption font-bold text-unknown-fg">
                        {activeSnapshot.recordsNotice}
                      </p>
                    ) : activeSnapshot.confirmedConditions.length === 0 ? (
                      <p className="type-caption text-muted">{tdv.noConditions}</p>
                    ) : (
                      <ul className="space-y-2.5">
                        {activeSnapshot.confirmedConditions.map((cond) => (
                          <li
                            key={cond.id}
                            className={[
                              'rounded-[14px] border p-3.5 space-y-1',
                              cond.isCritical && cond.status === 'confirmed'
                                ? 'border-danger-fg/35 bg-danger-bg/60'
                                : 'border-border-subtle bg-canvas',
                            ].join(' ')}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="type-body font-bold text-ink">{cond.name}</span>
                              <span
                                className={[
                                  'rounded-full border px-2 py-0.5 text-[11px] font-bold',
                                  cond.status === 'confirmed'
                                    ? 'border-safe-fg/30 bg-safe-bg text-safe-fg'
                                    : 'border-border-subtle bg-subtle text-muted',
                                ].join(' ')}
                              >
                                {cond.status === 'confirmed'
                                  ? tr.timeline.confirmedBadge
                                  : tr.timeline.resolvedBadge}
                              </span>
                              {cond.isCritical && (
                                <span className="rounded-full border border-danger-fg/30 bg-danger-bg px-2 py-0.5 text-[11px] font-bold text-danger-fg">
                                  {tr.analysis.criticalBadge}
                                </span>
                              )}
                            </div>
                            <p className="type-caption text-muted">
                              {cond.reportTitle
                                ? tdv.sourceReportWithDate(
                                    cond.reportTitle,
                                    formatDoctorDate(cond.reportDate),
                                  )
                                : tdv.sourceManualWithDate(formatDoctorDate(cond.reportDate))}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Shared medical reports (read-only, signed URL on click) */}
                  <div className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="type-caption font-bold text-primary">
                        {tdv.reportsHeading}
                      </h3>
                      <span className="rounded-full bg-subtle px-2.5 py-0.5 text-[11px] font-bold text-muted">
                        {tdv.readOnlyBadge}
                      </span>
                    </div>

                    {reportOpenError && (
                      <p
                        role="alert"
                        className="rounded-[14px] border border-caution-fg/30 bg-caution-bg px-3.5 py-2.5 type-caption font-bold text-caution-fg"
                      >
                        {reportOpenError}
                      </p>
                    )}

                    {!activeSnapshot.shareProfile ? (
                      <p className="type-caption text-muted">{tdv.profileNotShared}</p>
                    ) : activeSnapshot.recordsNotice ? (
                      <p className="rounded-[14px] bg-unknown-bg px-3.5 py-2.5 type-caption font-bold text-unknown-fg">
                        {activeSnapshot.recordsNotice}
                      </p>
                    ) : activeSnapshot.sharedReports.length === 0 ? (
                      <p className="type-caption text-muted">{tdv.noReports}</p>
                    ) : (
                      <ul className="space-y-2.5">
                        {activeSnapshot.sharedReports.map((rep) => {
                          const isPdf = rep.fileMime === 'application/pdf';
                          const isOpening = openingReportId === rep.id;
                          return (
                            <li
                              key={rep.id}
                              className="rounded-[14px] border border-border-subtle bg-canvas p-3.5 space-y-2"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="inline-flex items-center gap-1 rounded-full bg-subtle px-2.5 py-0.5 text-[11px] font-bold text-accent-text">
                                      {isPdf ? (
                                        <FileText className="h-3 w-3" aria-hidden="true" />
                                      ) : (
                                        <FileImage className="h-3 w-3" aria-hidden="true" />
                                      )}
                                      <span>{tr.types[rep.reportType]}</span>
                                    </span>
                                    <span className="type-caption text-muted">
                                      {formatDoctorDate(rep.reportDate)} ·{' '}
                                      {formatFileSize(rep.fileSize)}
                                    </span>
                                  </div>
                                  <p className="type-body font-bold text-ink break-words">
                                    {rep.title}
                                  </p>
                                </div>

                                <button
                                  type="button"
                                  disabled={isOpening}
                                  onClick={() => void handleOpenSharedReport(rep)}
                                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-3.5 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-55"
                                >
                                  {isOpening ? (
                                    <Loader2
                                      className="h-4 w-4 animate-spin text-primary"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <ExternalLink
                                      className="h-4 w-4 text-primary"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span>{isOpening ? tr.openingFile : tdv.openReportButton}</span>
                                </button>
                              </div>

                              {rep.summary && (
                                <p className="type-caption text-muted">{rep.summary}</p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
