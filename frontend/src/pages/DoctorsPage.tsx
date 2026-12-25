import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  MapPin,
  RefreshCw,
  Search,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { usePageSpeechData } from '../context/PageSpeechContext';
import { ApprovedDoctorsCityMap } from '../components/doctors/ApprovedDoctorsCityMap';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import {
  DEMO_DOCTORS,
  addDemoBookedSlotForDoctor,
  getDemoBookedSlotsForDoctor,
} from '../data/demoDoctors';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import {
  countUpcomingPatientAppointments,
  DAY_OF_WEEK_LABELS,
  formatBookingError,
  formatClockLabel,
  formatDistanceBand,
  formatShortDateKey,
  GENDER_LABELS,
  generateBookableSlots,
  getActiveTimeOffRange,
  getDoctorAvailabilityBadge,
  getIstDateKey,
  getUpcomingAppointmentDates,
  MAX_BOOKING_HORIZON_DAYS,
  MAX_UPCOMING_APPOINTMENTS,
  parseTimeToMinutes,
  VISIT_TYPE_LABELS,
  type AppointmentStatus,
  type BookedSlotRange,
  type DoctorGender,
  type TimeOffDateRange,
  type VisitType,
  type WeeklyAvailabilityRule,
} from '../lib/appointmentsExport';

interface DirectoryDoctor {
  doctor_user_id: string | null;
  name: string;
  speciality: string;
  clinic_name?: string;
  city: string;
  languages: string[];
  consultation_mode: 'in_person' | 'online' | 'both';
  gender: DoctorGender;
  distance_km: number | null;
  is_demo: boolean;
  online_available: boolean;
  same_day_available: boolean;
  slot_length_minutes: number;
  bio?: string;
  accepting_new_bookings?: boolean;
  demo_availability?: WeeklyAvailabilityRule[];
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

const MODE_LABELS: Record<DirectoryDoctor['consultation_mode'], string> = {
  in_person: 'In-person',
  online: 'Online',
  both: 'In-person and online',
};

const DURATION_OPTIONS = [
  { label: '24 hours', hours: 24 },
  { label: '7 days', hours: 24 * 7 },
  { label: '30 days', hours: 24 * 30 },
];

export function DoctorsPage() {
  const { user, handleSessionExpired } = useAuth();
  const { updatePageSpeechData } = usePageSpeechData();
  const [searchParams] = useSearchParams();
  const followUpFromScan = useMemo(() => {
    const visitType = searchParams.get('visitType');
    const followUpDate = (searchParams.get('followUpDate') || '').trim();
    const doctor = (searchParams.get('doctor') || '').trim();
    const note = (searchParams.get('note') || '').trim();
    if (visitType !== 'follow_up' && !followUpDate) return null;
    return { followUpDate, doctor, note };
  }, [searchParams]);
  const [doctors, setDoctors] = useState<DirectoryDoctor[]>([]);
  const [, setRequests] = useState<PatientShareRequest[]>([]);
  const [appointments, setAppointments] = useState<PatientAppointmentRow[]>([]);
  const [, setDoctorLookup] = useState<
    Record<string, { name: string; speciality: string; city: string }>
  >({});
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [usingFallbackSearch, setUsingFallbackSearch] = useState(false);

  // Filters: speciality, city, language, gender, online available, same-day available
  const [nameQuery, setNameQuery] = useState('');
  const [specialityQuery, setSpecialityQuery] = useState('');
  const [cityQuery, setCityQuery] = useState('');
  const [languageQuery, setLanguageQuery] = useState('');
  const [genderFilter, setGenderFilter] = useState<'any' | 'female' | 'male' | 'non_binary'>('any');
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [sameDayOnly, setSameDayOnly] = useState(false);

  // Optional in-memory coordinates for coarse distance bands ONLY (never stored)
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [showLocationExplain, setShowLocationExplain] = useState(false);

  // Share request form state
  const [selectedDoctorForShare, setSelectedDoctorForShare] = useState<DirectoryDoctor | null>(null);
  const [shareProfile, setShareProfile] = useState(true);
  const [shareMedicines, setShareMedicines] = useState(true);
  const [shareDoses, setShareDoses] = useState(false);
  const [durationHours, setDurationHours] = useState(24 * 7);
  const [requestNote, setRequestNote] = useState('');

  // Doctor profile preview & booking panel state
  const [profileDoctor, setProfileDoctor] = useState<DirectoryDoctor | null>(null);
  const [expandedBios, setExpandedBios] = useState<Record<string, boolean>>({});
  const [bookingDoctor, setBookingDoctor] = useState<DirectoryDoctor | null>(null);
  const [bookingVisitType, setBookingVisitType] = useState<VisitType>(
    followUpFromScan ? 'follow_up' : 'clinic',
  );
  const [bookingDateKey, setBookingDateKey] = useState(() => getIstDateKey());
  const [bookingRules, setBookingRules] = useState<WeeklyAvailabilityRule[]>([]);
  const [bookingBookedSlots, setBookingBookedSlots] = useState<BookedSlotRange[]>([]);
  const [bookingTimeOff, setBookingTimeOff] = useState<TimeOffDateRange[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlotStartIso, setSelectedSlotStartIso] = useState('');
  const [bookingNote, setBookingNote] = useState(() => followUpFromScan?.note ?? '');
  const [bookingSubmitting, setBookingSubmitting] = useState(false);

  const upcomingDates = useMemo(() => getUpcomingAppointmentDates(MAX_BOOKING_HORIZON_DAYS), []);
  const minBookingDateKey = upcomingDates[0]?.dateKey ?? getIstDateKey();
  const maxBookingDateKey =
    upcomingDates[upcomingDates.length - 1]?.dateKey ?? minBookingDateKey;

  const loadDirectory = useCallback(async () => {
    // Guest Demo mode (not signed in): show the 4 in-memory sample doctors only, never write to Supabase
    if (!user) {
      const spec = specialityQuery.trim().toLowerCase();
      const city = cityQuery.trim().toLowerCase();
      const lang = languageQuery.trim().toLowerCase();
      const todayDow = new Date().getDay();

      const demoList: DirectoryDoctor[] = DEMO_DOCTORS.map((d) => {
        const onlineAvail = d.consultation_mode === 'online' || d.consultation_mode === 'both';
        const sameDayAvail = d.availability.some((r) => r.is_active && r.day_of_week === todayDow);
        return {
          doctor_user_id: d.id,
          name: d.name,
          speciality: d.speciality,
          clinic_name: d.clinicName,
          city: d.city,
          languages: d.languages,
          consultation_mode: d.consultation_mode,
          gender: d.gender,
          distance_km: null,
          is_demo: true,
          online_available: onlineAvail,
          same_day_available: sameDayAvail,
          slot_length_minutes: d.slot_length_minutes,
          bio: d.summary,
          accepting_new_bookings: true,
          demo_availability: d.availability,
        };
      }).filter((d) => {
        if (spec && !d.speciality.toLowerCase().includes(spec)) return false;
        if (city && !d.city.toLowerCase().includes(city)) return false;
        if (lang && !d.languages.some((l) => l.toLowerCase().includes(lang))) return false;
        if (genderFilter !== 'any' && d.gender !== genderFilter) return false;
        if (onlineOnly && !d.online_available) return false;
        if (sameDayOnly && !d.same_day_available) return false;
        return true;
      });

      setDoctors(demoList);
      setRequests([]);
      setDoctorLookup({});
      setUsingFallbackSearch(false);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    if (!supabase) {
      setDoctors([]);
      setRequests([]);
      setAppointments([]);
      setErrorMsg(
        'Doctor directory could not connect because Supabase environment variables are missing in frontend/.env.local.',
      );
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);

    try {
      // 010 security fix: NEVER call search_bookable_doctors while signed out (revoked from anon).
      // Signed-out visitors use search_approved_doctors only (which exposes no doctor_user_id).
      let usedSignedInSearch = false;
      if (user) {
        const { data: bookableRows, error: bookableErr } = await withTimeout(
          supabase.rpc('search_bookable_doctors', {
            p_speciality: specialityQuery.trim() || null,
            p_city: cityQuery.trim() || null,
            p_language: languageQuery.trim() || null,
            p_gender: genderFilter === 'any' ? null : genderFilter,
            p_online_only: onlineOnly,
            p_same_day_only: sameDayOnly,
            p_lat: userCoords?.lat ?? null,
            p_lng: userCoords?.lng ?? null,
            p_limit: 25,
          }),
          12000,
        );

        if (bookableErr && isSessionExpiredError(bookableErr)) {
          void handleSessionExpired();
          setErrorMsg(toPlainServiceError(bookableErr, 'database'));
          return;
        }

        if (!bookableErr && Array.isArray(bookableRows)) {
          usedSignedInSearch = true;
          setUsingFallbackSearch(false);
          const mappedBookable: DirectoryDoctor[] = bookableRows
            .filter((row: Record<string, unknown>) => !Boolean(row.is_demo))
            .map((row: Record<string, unknown>) => ({
              doctor_user_id: typeof row.doctor_user_id === 'string' ? row.doctor_user_id : null,
              name: String(row.name || ''),
              speciality: String(row.speciality || ''),
              city: String(row.city || ''),
              languages: Array.isArray(row.languages) ? (row.languages as string[]) : [],
              consultation_mode:
                (row.consultation_mode as DirectoryDoctor['consultation_mode']) || 'both',
              gender: (row.gender as DoctorGender) || 'not_specified',
              distance_km: typeof row.distance_km === 'number' ? row.distance_km : null,
              is_demo: false,
              online_available: Boolean(row.online_available),
              same_day_available: Boolean(row.same_day_available),
              slot_length_minutes: Number(row.slot_length_minutes || 30),
              bio: typeof row.bio === 'string' ? row.bio.trim() : undefined,
              accepting_new_bookings:
                typeof row.accepting_new_bookings === 'boolean'
                  ? row.accepting_new_bookings
                  : undefined,
            }));

          const dirIds = mappedBookable
            .map((d) => d.doctor_user_id)
            .filter((id): id is string => Boolean(id));
          if (dirIds.length > 0) {
            const { data: bioRows } = await withTimeout(
              supabase
                .from('doctor_profiles')
                .select('user_id, bio, accepting_new_bookings')
                .in('user_id', dirIds),
              10000,
            );
            const bioMap = new Map<string, { bio: string; accepting: boolean }>();
            for (const b of bioRows ?? []) {
              bioMap.set(String(b.user_id), {
                bio: typeof b.bio === 'string' ? b.bio.trim() : '',
                accepting: typeof b.accepting_new_bookings === 'boolean' ? b.accepting_new_bookings : true,
              });
            }
            for (const doc of mappedBookable) {
              if (doc.doctor_user_id && bioMap.has(doc.doctor_user_id)) {
                const extra = bioMap.get(doc.doctor_user_id)!;
                if (!doc.bio && extra.bio) doc.bio = extra.bio;
                if (doc.accepting_new_bookings === undefined) {
                  doc.accepting_new_bookings = extra.accepting;
                }
              }
            }
          }
          setDoctors(mappedBookable);
        }
      }

      if (!usedSignedInSearch) {
        setUsingFallbackSearch(Boolean(user));
        const { data: fallbackRows, error: fallbackErr } = await withTimeout(
          supabase.rpc('search_approved_doctors', {
            p_speciality: specialityQuery.trim() || null,
            p_city: cityQuery.trim() || null,
            p_language: languageQuery.trim() || null,
            p_lat: userCoords?.lat ?? null,
            p_lng: userCoords?.lng ?? null,
            p_limit: 20,
          }),
          12000,
        );

        if (fallbackErr) {
          const status = (fallbackErr as { status?: number }).status ?? 'unknown';
          console.warn('doctor_search_rpc_failed', { status });
          setErrorMsg(toPlainServiceError(fallbackErr, 'database'));
          setDoctors([]);
        } else {
          const mapped: DirectoryDoctor[] = (fallbackRows ?? [])
            .filter((row: Record<string, unknown>) => !Boolean(row.is_demo))
            .map((row: Record<string, unknown>) => {
              const mode = (row.consultation_mode as DirectoryDoctor['consultation_mode']) || 'both';
              return {
                doctor_user_id: null,
                name: String(row.name || ''),
                speciality: String(row.speciality || ''),
                city: String(row.city || ''),
                languages: Array.isArray(row.languages) ? (row.languages as string[]) : [],
                consultation_mode: mode,
                gender: 'not_specified',
                distance_km: typeof row.distance_km === 'number' ? row.distance_km : null,
                is_demo: false,
                online_available: mode === 'online' || mode === 'both',
                same_day_available: false,
                slot_length_minutes: 30,
                bio: typeof row.bio === 'string' ? row.bio.trim() : undefined,
              };
            });
          setDoctors(
            mapped.filter(
              (d) => (!onlineOnly || d.online_available) && (!sameDayOnly || d.same_day_available),
            ),
          );
        }
      }

      if (user) {
        const [{ data: reqRows, error: reqErr }, { data: apptRows, error: apptErr }] =
          await withTimeout(
            Promise.all([
              supabase
                .from('doctor_share_requests')
                .select('*')
                .eq('patient_user_id', user.id)
                .order('created_at', { ascending: false }),
              supabase
                .from('appointments')
                .select('*')
                .eq('patient_user_id', user.id)
                .order('slot_start', { ascending: true }),
            ]),
            12000,
          );

        if (isSessionExpiredError(reqErr) || isSessionExpiredError(apptErr)) {
          void handleSessionExpired();
          setErrorMsg(toPlainServiceError(reqErr || apptErr, 'database'));
          return;
        }
        if (reqErr || apptErr) {
          setErrorMsg(toPlainServiceError(reqErr || apptErr, 'database'));
        }

        const loadedReqs = (reqRows ?? []) as PatientShareRequest[];
        const loadedAppts = (apptRows ?? []) as PatientAppointmentRow[];
        setRequests(loadedReqs);
        setAppointments(loadedAppts);

        const doctorIds = Array.from(
          new Set([
            ...loadedReqs.map((r) => r.doctor_user_id),
            ...loadedAppts.map((a) => a.doctor_user_id),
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
      } else {
        setRequests([]);
        setAppointments([]);
        setDoctorLookup({});
      }
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoading(false);
    }
  }, [
    user,
    handleSessionExpired,
    specialityQuery,
    cityQuery,
    languageQuery,
    genderFilter,
    onlineOnly,
    sameDayOnly,
    userCoords,
  ]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  // Load weekly availability + privacy-safe booked slot ranges + leave dates ONLY (never notes)
  const loadDoctorSlots = useCallback(async (doc: DirectoryDoctor) => {
    if (doc.is_demo && doc.doctor_user_id) {
      setBookingRules(doc.demo_availability ?? []);
      setBookingBookedSlots(getDemoBookedSlotsForDoctor(doc.doctor_user_id));
      setBookingTimeOff([]);
      setLoadingSlots(false);
      return;
    }
    if (!supabase || !doc.doctor_user_id) {
      setBookingRules([]);
      setBookingBookedSlots([]);
      setBookingTimeOff([]);
      return;
    }
    setLoadingSlots(true);
    try {
      const fromIso = new Date().toISOString();
      const toIso = new Date(
        Date.now() + (MAX_BOOKING_HORIZON_DAYS + 1) * 24 * 60 * 60 * 1000,
      ).toISOString();
      const fromDate = getIstDateKey();
      const toDate = getIstDateKey(
        Date.now() + (MAX_BOOKING_HORIZON_DAYS + 1) * 24 * 60 * 60 * 1000,
      );

      const [
        { data: availRows, error: availErr },
        { data: bookedRows, error: bookedErr },
        { data: timeOffRows },
      ] = await withTimeout(
        Promise.all([
          supabase
            .from('doctor_availability')
            .select('day_of_week, start_time, end_time, slot_length_minutes, is_active')
            .eq('doctor_user_id', doc.doctor_user_id)
            .eq('is_active', true)
            .order('day_of_week', { ascending: true })
            .order('start_time', { ascending: true }),
          supabase.rpc('get_doctor_booked_slots', {
            p_doctor_user_id: doc.doctor_user_id,
            p_from: fromIso,
            p_to: toIso,
          }),
          supabase.rpc('get_doctor_time_off_dates', {
            p_doctor_user_id: doc.doctor_user_id,
            p_from: fromDate,
            p_to: toDate,
          }),
        ]),
        12000,
      );

      if (isSessionExpiredError(availErr) || isSessionExpiredError(bookedErr)) {
        void handleSessionExpired();
        setErrorMsg(toPlainServiceError(availErr || bookedErr, 'database'));
        return;
      }
      if (availErr || bookedErr) {
        setErrorMsg(toPlainServiceError(availErr || bookedErr, 'booking'));
      }

      setBookingRules((availRows ?? []) as WeeklyAvailabilityRule[]);
      setBookingBookedSlots((bookedRows ?? []) as BookedSlotRange[]);
      setBookingTimeOff(
        Array.isArray(timeOffRows)
          ? (timeOffRows as TimeOffDateRange[]).map((r) => ({
              start_date: String(r.start_date),
              end_date: String(r.end_date),
            }))
          : [],
      );
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    } finally {
      setLoadingSlots(false);
    }
  }, [handleSessionExpired]);

  const handleOpenProfile = (doc: DirectoryDoctor) => {
    setProfileDoctor(doc);
    setBookingDoctor(null);
    setSelectedDoctorForShare(null);
    if (doc.is_demo || (doc.doctor_user_id && user)) {
      void loadDoctorSlots(doc);
    } else {
      setBookingRules([]);
      setBookingBookedSlots([]);
      setBookingTimeOff([]);
    }
  };

  const handleOpenBooking = (doc: DirectoryDoctor) => {
    if (doc.accepting_new_bookings === false) return;
    if (!doc.is_demo && !user) return;
    setSelectedDoctorForShare(null);
    setBookingDoctor(doc);
    setProfileDoctor(doc);
    setSelectedSlotStartIso('');
    setBookingNote('');
    setBookingVisitType(doc.consultation_mode === 'online' ? 'online' : 'clinic');
    void loadDoctorSlots(doc);
  };

  const availableSlots = useMemo(() => {
    if (!bookingDoctor) return [];
    return generateBookableSlots({
      dateKey: bookingDateKey,
      rules: bookingRules,
      bookedSlots: bookingBookedSlots,
      timeOffRanges: bookingTimeOff,
      acceptingNewBookings: bookingDoctor.accepting_new_bookings ?? true,
      isDemo: false,
    });
  }, [bookingDoctor, bookingDateKey, bookingRules, bookingBookedSlots, bookingTimeOff]);

  const selectedDateLeave = useMemo(
    () => getActiveTimeOffRange(bookingDateKey, bookingTimeOff),
    [bookingDateKey, bookingTimeOff],
  );

  const handleBookSlot = async (event: FormEvent) => {
    event.preventDefault();
    if (!bookingDoctor || !bookingDoctor.doctor_user_id) return;
    const chosenSlot = availableSlots.find((s) => s.startIso === selectedSlotStartIso);
    if (!chosenSlot) {
      setErrorMsg('Please select an available time slot first.');
      return;
    }

    // Guest Demo in-memory booking: never writes to Supabase
    if (bookingDoctor.is_demo && !user) {
      addDemoBookedSlotForDoctor(bookingDoctor.doctor_user_id, {
        slot_start: chosenSlot.startIso,
        slot_end: chosenSlot.endIso,
      });
      setAppointments((prev) => [
        ...prev,
        {
          id: `demo-booking-${Date.now()}`,
          doctor_user_id: bookingDoctor.doctor_user_id!,
          visit_type: bookingVisitType,
          slot_start: chosenSlot.startIso,
          slot_end: chosenSlot.endIso,
          status: 'pending',
          patient_note: bookingNote.trim(),
          doctor_note: '',
          suggested_start: null,
          suggested_end: null,
          jitsi_meeting_url:
            bookingVisitType === 'online' ? 'https://meet.jit.si/paracetamol-demo-visit' : null,
        },
      ]);
      setStatusMsg(
        `Demo appointment booked in memory with ${bookingDoctor.name} (${VISIT_TYPE_LABELS[bookingVisitType]}).`,
      );
      setBookingDoctor(null);
      setSelectedSlotStartIso('');
      setBookingNote('');
      return;
    }

    if (!supabase || !user) return;
    if (bookingDoctor.is_demo) {
      setErrorMsg('Demo doctors cannot receive bookings.');
      return;
    }

    setErrorMsg(null);
    setStatusMsg(null);
    setBookingSubmitting(true);

    try {
      const { error } = await withTimeout(
        supabase.rpc('book_appointment', {
          p_doctor_user_id: bookingDoctor.doctor_user_id,
          p_visit_type: bookingVisitType,
          p_slot_start: chosenSlot.startIso,
          p_slot_end: chosenSlot.endIso,
          p_patient_note: bookingNote.trim(),
        }),
        15000,
      );

      if (error) {
        if (isSessionExpiredError(error)) {
          void handleSessionExpired();
          setErrorMsg(toPlainServiceError(error, 'booking'));
          return;
        }
        setErrorMsg(formatBookingError(error.message));
        await loadDoctorSlots(bookingDoctor);
        return;
      }

      setStatusMsg(
        `Appointment requested with ${bookingDoctor.name} (${VISIT_TYPE_LABELS[bookingVisitType]}).`,
      );
      setBookingDoctor(null);
      setSelectedSlotStartIso('');
      setBookingNote('');
      await loadDirectory();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'booking'));
    } finally {
      setBookingSubmitting(false);
    }
  };

  const handleUseMyLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setErrorMsg('Browser location is not available on this device. Choose a city instead.');
      return;
    }
    setErrorMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserCoords({
          lat: Number(pos.coords.latitude.toFixed(3)),
          lng: Number(pos.coords.longitude.toFixed(3)),
        });
        setShowLocationExplain(false);
        setStatusMsg(
          'Showing coarse distance bands only. Your location is kept in memory and not stored.',
        );
      },
      () => {
        setErrorMsg('Location permission was not granted. You can filter by city instead.');
      },
      { maximumAge: 60_000, timeout: 8000 },
    );
  };

  const filteredDoctors = useMemo(() => {
    const n = nameQuery.trim().toLowerCase();
    if (!n) return doctors;
    return doctors.filter((doc) => doc.name.toLowerCase().includes(n));
  }, [doctors, nameQuery]);

  useEffect(() => {
    updatePageSpeechData({ matchingDoctorsCount: loading ? null : filteredDoctors.length });
  }, [filteredDoctors.length, loading, updatePageSpeechData]);

  const handleSendRequest = async (event: FormEvent) => {
    event.preventDefault();
    if (!supabase || !user || !selectedDoctorForShare) return;
    if (selectedDoctorForShare.is_demo) {
      setErrorMsg('Demo doctor, cannot receive requests.');
      return;
    }
    if (!shareProfile && !shareMedicines && !shareDoses) {
      setErrorMsg('Select at least one category to share with this doctor.');
      return;
    }

    setErrorMsg(null);
    setStatusMsg(null);

    try {
      let targetDoctorId = selectedDoctorForShare.doctor_user_id;
      if (!targetDoctorId) {
        const { data: targetDoc, error: resolveErr } = await withTimeout(
          supabase
            .from('doctor_profiles')
            .select('user_id, full_name, speciality, city, languages, consultation_mode, status')
            .eq('full_name', selectedDoctorForShare.name)
            .eq('city', selectedDoctorForShare.city)
            .eq('status', 'approved')
            .maybeSingle(),
          12000,
        );

        if (resolveErr && isSessionExpiredError(resolveErr)) {
          void handleSessionExpired();
          setErrorMsg(toPlainServiceError(resolveErr, 'database'));
          return;
        }
        if (resolveErr || !targetDoc?.user_id) {
          setErrorMsg(
            resolveErr
              ? toPlainServiceError(resolveErr, 'database')
              : 'Could not match this approved doctor for sharing.',
          );
          return;
        }
        targetDoctorId = String(targetDoc.user_id);
      }

      const expiresAt = new Date(Date.now() + durationHours * 60 * 60 * 1000).toISOString();

      const { error } = await withTimeout(
        supabase.from('doctor_share_requests').insert({
          patient_user_id: user.id,
          doctor_user_id: targetDoctorId,
          note: requestNote.trim(),
          share_profile: shareProfile,
          share_medicines: shareMedicines,
          share_dose_logs: shareDoses,
          status: 'pending',
          expires_at: expiresAt,
        }),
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
        `Shared request sent to ${selectedDoctorForShare.name}. You can withdraw it anytime.`,
      );
      setSelectedDoctorForShare(null);
      setRequestNote('');
      await loadDirectory();
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const upcomingCount = countUpcomingPatientAppointments(appointments);
  const reachedBookingLimit = upcomingCount >= MAX_UPCOMING_APPOINTMENTS;

  const activeDaySummary = useMemo(() => {
    const grouped = new Map<number, WeeklyAvailabilityRule[]>();
    for (const r of bookingRules) {
      if (!r.is_active) continue;
      const list = grouped.get(r.day_of_week) ?? [];
      list.push(r);
      grouped.set(r.day_of_week, list);
    }

    return Array.from(grouped.entries())
      .sort(([a], [b]) => a - b)
      .map(([dow, wins]) => {
        const sorted = [...wins].sort(
          (a, b) => parseTimeToMinutes(a.start_time) - parseTimeToMinutes(b.start_time),
        );
        const ranges = sorted
          .map(
            (r) =>
              `${formatClockLabel(parseTimeToMinutes(r.start_time))}–${formatClockLabel(
                parseTimeToMinutes(r.end_time),
              )}`,
          )
          .join(', ');
        return `${DAY_OF_WEEK_LABELS[dow].slice(0, 3)} ${ranges} (${sorted[0].slot_length_minutes}m)`;
      });
  }, [bookingRules]);

  const headerSummary: HeaderSummaryItem[] = [
    {
      label: `${filteredDoctors.length} approved ${filteredDoctors.length === 1 ? 'doctor' : 'doctors'}`,
    },
    {
      label: `${upcomingCount} upcoming ${upcomingCount === 1 ? 'visit' : 'visits'}`,
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="type-display text-ink">Find a doctor</h1>
            <p className="mt-2 max-w-[54ch] type-body text-muted">
              Search approved doctors by speciality, city, and language.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              to="/app/appointments"
              className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink no-underline hover:bg-subtle"
            >
              My appointments
            </Link>
            <button
              type="button"
              onClick={() => void loadDirectory()}
              disabled={loading}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-card"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      </PageHeaderBand>

      {followUpFromScan && (
        <div
          role="note"
          className="rounded-[24px] border border-primary/35 bg-subtle p-5 space-y-1.5"
        >
          <p className="type-caption font-bold text-primary">
            Follow-up from prescription{followUpFromScan.followUpDate ? ` · ${followUpFromScan.followUpDate}` : ''}
          </p>
          <p className="max-w-[64ch] type-body text-ink">
            No appointment has been booked yet. Choose an approved doctor below and pick an open
            follow-up slot yourself.
            {followUpFromScan.doctor ? ` Prescription mentions: ${followUpFromScan.doctor}.` : ''}
          </p>
          {followUpFromScan.note && (
            <p className="type-caption text-muted">Note: {followUpFromScan.note}</p>
          )}
        </div>
      )}

      {!user && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[24px] border border-caution-fg/25 bg-caution-bg p-5">
          <p className="max-w-[54ch] type-caption font-bold text-caution-fg">
            Browse approved doctors and the city map below. Sign in with a patient or caregiver
            account to book appointments or share selected health data.
          </p>
          <Link
            to="/auth"
            className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            Sign in
          </Link>
        </div>
      )}

      {usingFallbackSearch && (
        <div
          role="note"
          className="rounded-[20px] border border-caution-fg/25 bg-caution-bg p-4 type-caption font-bold text-caution-fg"
        >
          Run migration <code>009_appointments.sql</code> in Supabase to activate gender/same-day
          search filters and live appointment booking.
        </div>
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

      {/* Filters: speciality, city, language, gender, online available, same-day available */}
      <section
        aria-label="Filter approved doctors"
        className="rounded-[28px] border border-border-subtle bg-card p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 type-caption font-bold text-ink">
            <Search className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>Filter approved doctors</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {userCoords ? (
              <button
                type="button"
                onClick={() => setUserCoords(null)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink"
              >
                <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Clear distance bands</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowLocationExplain((prev) => !prev)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
              >
                <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>Show distance bands</span>
              </button>
            )}
          </div>
        </div>

        {showLocationExplain && !userCoords && (
          <div className="rounded-[20px] border border-border-subtle bg-subtle p-4 space-y-3">
            <p className="max-w-[60ch] type-caption text-ink">
              If you allow location once, Paracetamol shows coarse distance bands such as
              &ldquo;Within 5 km&rdquo;. Your location is never saved and exact clinic locations are
              never shown.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleUseMyLocation}
                className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-4 type-caption font-bold text-on-primary"
              >
                Allow location once
              </button>
              <button
                type="button"
                onClick={() => setShowLocationExplain(false)}
                className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
              >
                Use city filter instead
              </button>
            </div>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input
            type="search"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            placeholder="Doctor name"
            aria-label="Search by doctor name"
            className="min-h-[48px] rounded-[16px] border border-border-subtle bg-canvas px-4 type-caption text-ink"
          />
          <input
            type="search"
            value={specialityQuery}
            onChange={(e) => setSpecialityQuery(e.target.value)}
            placeholder="Speciality"
            aria-label="Filter by speciality"
            className="min-h-[48px] rounded-[16px] border border-border-subtle bg-canvas px-4 type-caption text-ink"
          />
          <input
            type="search"
            value={cityQuery}
            onChange={(e) => setCityQuery(e.target.value)}
            placeholder="City (e.g. Pune)"
            aria-label="Filter by city"
            className="min-h-[48px] rounded-[16px] border border-border-subtle bg-canvas px-4 type-caption text-ink"
          />
          <input
            type="search"
            value={languageQuery}
            onChange={(e) => setLanguageQuery(e.target.value)}
            placeholder="Language (e.g. Marathi)"
            aria-label="Filter by language"
            className="min-h-[48px] rounded-[16px] border border-border-subtle bg-canvas px-4 type-caption text-ink"
          />
          <select
            value={genderFilter}
            onChange={(e) =>
              setGenderFilter(e.target.value as 'any' | 'female' | 'male' | 'non_binary')
            }
            aria-label="Filter by doctor gender"
            className="min-h-[48px] rounded-[16px] border border-border-subtle bg-canvas px-4 type-caption text-ink"
          >
            <option value="any">Any gender</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
            <option value="non_binary">Non-binary</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-5 pt-1">
          <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
            <input
              type="checkbox"
              checked={onlineOnly}
              onChange={(e) => setOnlineOnly(e.target.checked)}
              className="h-4 w-4 accent-[#A84B2B]"
            />
            <span>Online available</span>
          </label>
          <label className="flex min-h-[44px] items-center gap-2 type-caption font-bold text-ink">
            <input
              type="checkbox"
              checked={sameDayOnly}
              onChange={(e) => setSameDayOnly(e.target.checked)}
              className="h-4 w-4 accent-[#A84B2B]"
            />
            <span>Same-day available</span>
          </label>
        </div>
      </section>

      {/* City-level Leaflet map (city hubs + distance bands only, never exact locations) */}
      <ApprovedDoctorsCityMap
        doctors={filteredDoctors}
        selectedCity={cityQuery}
        onSelectCity={(nextCity) => setCityQuery(nextCity)}
      />

      {/* Slot booking panel for an approved real doctor or a Guest Demo sample doctor */}
      {bookingDoctor && ((user && !bookingDoctor.is_demo) || (!user && bookingDoctor.is_demo)) && (
        <section
          aria-labelledby="book-slot-heading"
          className="rounded-[28px] border-2 border-primary bg-subtle p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="type-caption font-bold text-primary">Book an appointment</p>
              <h2 id="book-slot-heading" className="type-heading text-ink">
                {bookingDoctor.name} · {bookingDoctor.speciality}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setBookingDoctor(null)}
              className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
            >
              Cancel
            </button>
          </div>

          <form onSubmit={handleBookSlot} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="visit-type-select" className="block type-caption font-bold text-ink">
                  Visit type
                </label>
                <select
                  id="visit-type-select"
                  value={bookingVisitType}
                  onChange={(e) => setBookingVisitType(e.target.value as VisitType)}
                  className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-4 type-body text-ink"
                >
                  {bookingDoctor.consultation_mode !== 'online' && (
                    <option value="clinic">Clinic visit</option>
                  )}
                  {bookingDoctor.consultation_mode !== 'in_person' && (
                    <option value="online">Online video (Jitsi link)</option>
                  )}
                  <option value="follow_up">Follow-up visit</option>
                </select>
              </div>

              <div>
                <label htmlFor="booking-date-select" className="block type-caption font-bold text-ink">
                  Date (India time, up to {MAX_BOOKING_HORIZON_DAYS} days ahead)
                </label>
                <input
                  id="booking-date-select"
                  type="date"
                  min={minBookingDateKey}
                  max={maxBookingDateKey}
                  value={bookingDateKey}
                  onChange={(e) => {
                    setBookingDateKey(e.target.value);
                    setSelectedSlotStartIso('');
                  }}
                  className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-4 type-body text-ink"
                />
              </div>
            </div>

            {activeDaySummary.length > 0 && (
              <p className="type-caption text-muted">
                Weekly hours (India time): {activeDaySummary.join(' · ')}
              </p>
            )}

            {reachedBookingLimit && (
              <div
                role="alert"
                className="rounded-[16px] border border-caution-fg/30 bg-caution-bg p-4 type-caption font-bold text-caution-fg"
              >
                You already have {MAX_UPCOMING_APPOINTMENTS} upcoming appointments. Cancel one below
                before booking another.
              </div>
            )}

            <div className="space-y-2">
              <p className="type-caption font-bold text-ink">
                Open time slots in India time ({bookingRules[0]?.slot_length_minutes || bookingDoctor.slot_length_minutes} min)
              </p>
              {loadingSlots ? (
                <p className="type-caption text-muted">Loading open slots...</p>
              ) : selectedDateLeave ? (
                <p
                  role="note"
                  className="rounded-[16px] border border-caution-fg/30 bg-caution-bg p-4 type-caption font-bold text-caution-fg"
                >
                  On leave until {formatShortDateKey(selectedDateLeave.end_date)}. Please choose another date.
                </p>
              ) : availableSlots.length === 0 ? (
                <p className="rounded-[16px] border border-border-subtle bg-card p-4 type-caption text-muted">
                  No open slots on this date within the doctor&apos;s weekly hours (India time). Try
                  another open day within the next {MAX_BOOKING_HORIZON_DAYS} days.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {availableSlots.map((slot) => {
                    const selected = selectedSlotStartIso === slot.startIso;
                    return (
                      <button
                        key={slot.startIso}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedSlotStartIso(slot.startIso)}
                        className={[
                          'min-h-[48px] rounded-full border px-4 type-caption font-bold transition-colors',
                          selected
                            ? 'border-primary bg-primary text-on-primary'
                            : 'border-border-subtle bg-card text-ink hover:bg-canvas',
                        ].join(' ')}
                      >
                        {slot.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="booking-note-input" className="block type-caption font-bold text-ink">
                Short note for doctor (optional)
              </label>
              <input
                id="booking-note-input"
                type="text"
                maxLength={500}
                value={bookingNote}
                onChange={(e) => setBookingNote(e.target.value)}
                placeholder="Blood pressure follow-up and medicine review"
                className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-4 type-body text-ink"
              />
            </div>

            <button
              type="submit"
              disabled={bookingSubmitting || !selectedSlotStartIso || reachedBookingLimit}
              className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
            >
              {bookingSubmitting ? 'Requesting slot...' : 'Request appointment slot'}
            </button>
          </form>
        </section>
      )}

      {/* Send sharing request form */}
      {selectedDoctorForShare && user && !selectedDoctorForShare.is_demo && (
        <section
          aria-labelledby="share-doctor-heading"
          className="rounded-[28px] border-2 border-primary bg-subtle p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="type-caption font-bold text-primary">Time-limited read-only share</p>
              <h2 id="share-doctor-heading" className="type-heading text-ink">
                Share with {selectedDoctorForShare.name}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDoctorForShare(null)}
              className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
            >
              Cancel
            </button>
          </div>

          <form onSubmit={handleSendRequest} className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="type-caption font-bold text-ink">
                What should this doctor see?
              </legend>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={shareProfile}
                  onChange={(e) => setShareProfile(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Health profile, allergies, conditions, kidney and liver notes</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={shareMedicines}
                  onChange={(e) => setShareMedicines(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Current medicines list</span>
              </label>
              <label className="flex min-h-[44px] items-center gap-2.5 type-caption text-ink">
                <input
                  type="checkbox"
                  checked={shareDoses}
                  onChange={(e) => setShareDoses(e.target.checked)}
                  className="h-4 w-4 accent-[#A84B2B]"
                />
                <span>Recent dose logs</span>
              </label>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="share-duration" className="block type-caption font-bold text-ink">
                  Access expires after
                </label>
                <select
                  id="share-duration"
                  value={durationHours}
                  onChange={(e) => setDurationHours(Number(e.target.value))}
                  className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-4 type-body text-ink"
                >
                  {DURATION_OPTIONS.map((opt) => (
                    <option key={opt.hours} value={opt.hours}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="share-note" className="block type-caption font-bold text-ink">
                  Note for doctor (optional)
                </label>
                <input
                  id="share-note"
                  type="text"
                  value={requestNote}
                  onChange={(e) => setRequestNote(e.target.value)}
                  placeholder="Reviewing blood pressure medicines"
                  className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-4 type-body text-ink"
                />
              </div>
            </div>

            <button
              type="submit"
              className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
            >
              Send request and share selected data
            </button>
          </form>
        </section>
      )}

      {/* Doctor profile view panel */}
      {profileDoctor && !bookingDoctor && !selectedDoctorForShare && (
        <section
          aria-labelledby="doctor-profile-view-heading"
          className="glass-card space-y-4 p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="doctor-profile-view-heading" className="type-heading text-ink">
                  {profileDoctor.name}
                </h2>
                <span className="rounded-full bg-subtle px-3 py-0.5 type-caption font-bold text-accent-text">
                  {getDoctorAvailabilityBadge({
                    isDemo: profileDoctor.is_demo,
                    acceptingNewBookings: profileDoctor.accepting_new_bookings ?? true,
                    sameDayAvailable: profileDoctor.same_day_available,
                    timeOffRanges: bookingTimeOff,
                    rules: bookingRules,
                    bookedSlots: bookingBookedSlots,
                  })}
                </span>
              </div>
              <p className="type-body text-ink">
                {profileDoctor.speciality} · {profileDoctor.city}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setProfileDoctor(null)}
              className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink"
            >
              Close profile
            </button>
          </div>

          {profileDoctor.bio && (
            <p className="max-w-[62ch] type-body text-muted">{profileDoctor.bio}</p>
          )}

          <dl className="grid gap-3 sm:grid-cols-2 type-caption">
            <div className="rounded-[16px] bg-subtle p-3.5">
              <dt className="font-bold text-muted">Languages</dt>
              <dd className="mt-0.5 text-ink">{profileDoctor.languages.join(', ')}</dd>
            </div>
            <div className="rounded-[16px] bg-subtle p-3.5">
              <dt className="font-bold text-muted">Visit types</dt>
              <dd className="mt-0.5 text-ink">
                {MODE_LABELS[profileDoctor.consultation_mode] || profileDoctor.consultation_mode}
              </dd>
            </div>
          </dl>

          {profileDoctor.is_demo ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleOpenBooking(profileDoctor)}
                className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
              >
                Book demo slot
              </button>
              <span className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-muted">
                Sample doctor · Kept in memory only
              </span>
            </div>
          ) : profileDoctor.accepting_new_bookings === false ? (
            <span className="inline-flex min-h-[44px] items-center rounded-full bg-caution-bg px-4 type-caption font-bold text-caution-fg">
              Not accepting bookings
            </span>
          ) : (
            user &&
            profileDoctor.doctor_user_id && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleOpenBooking(profileDoctor)}
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                >
                  Book
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBookingDoctor(null);
                    setSelectedDoctorForShare(profileDoctor);
                  }}
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink hover:bg-subtle"
                >
                  Share records
                </button>
              </div>
            )
          )}
        </section>
      )}

      {/* Approved doctors list */}
      <section aria-labelledby="doctors-list-heading" className="space-y-4">
        <h2 id="doctors-list-heading" className="type-heading text-ink">
          Directory ({filteredDoctors.length})
        </h2>

        {filteredDoctors.length === 0 ? (
          <div className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4">
            <p className="type-body font-bold text-ink">No doctors have joined yet.</p>
            <p className="type-caption text-muted">
              Only real approved doctors appear in this directory. Pending doctor profiles stay
              hidden until reviewed by a person.
            </p>
            <div>
              <Link
                to="/auth"
                state={{ openDoctorSignUp: true }}
                className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-6 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                Join as a doctor
              </Link>
            </div>
          </div>
        ) : (
          <ul className="space-y-3">
            {filteredDoctors.map((doc, idx) => {
              const distBand = formatDistanceBand(doc.distance_km);
              const availabilityBadge = getDoctorAvailabilityBadge({
                isDemo: false,
                acceptingNewBookings: doc.accepting_new_bookings ?? true,
                sameDayAvailable: doc.same_day_available,
                timeOffRanges:
                  profileDoctor?.doctor_user_id === doc.doctor_user_id ? bookingTimeOff : [],
                rules:
                  profileDoctor?.doctor_user_id === doc.doctor_user_id ? bookingRules : [],
                bookedSlots:
                  profileDoctor?.doctor_user_id === doc.doctor_user_id ? bookingBookedSlots : [],
              });

              const cardKey = `${doc.doctor_user_id || doc.name}-${doc.city}-${idx}`;
              const trimmedBio = doc.bio?.trim() ?? '';
              const isBioExpanded = Boolean(expandedBios[cardKey]);

              return (
                <li
                  key={cardKey}
                  className="flex flex-wrap items-start justify-between gap-4 rounded-[28px] border border-border-subtle bg-card p-6"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="type-heading text-ink">{doc.name}</h3>
                      {doc.is_demo ? (
                        <span className="rounded-full bg-caution-bg px-3 py-0.5 type-caption font-bold text-caution-fg">
                          Sample doctor
                        </span>
                      ) : (
                        <span className="rounded-full bg-safe-bg px-3 py-0.5 type-caption font-bold text-safe-fg">
                          Approved
                        </span>
                      )}
                      <span className="rounded-full bg-subtle px-3 py-0.5 text-[13px] font-bold text-primary">
                        {availabilityBadge}
                      </span>
                      {distBand && (
                        <span className="rounded-full border border-border-subtle bg-canvas px-3 py-0.5 text-[13px] font-bold text-ink">
                          {distBand}
                        </span>
                      )}
                    </div>
                    <p className="type-body text-ink">
                      {doc.speciality}
                      {doc.clinic_name ? ` · ${doc.clinic_name}` : ''} · {doc.city}
                      {doc.gender !== 'not_specified' ? ` · ${GENDER_LABELS[doc.gender]}` : ''}
                    </p>
                    <p className="type-caption text-muted">
                      Languages: {doc.languages.join(', ')} · Mode:{' '}
                      {MODE_LABELS[doc.consultation_mode] || doc.consultation_mode}
                    </p>
                    {trimmedBio && (
                      <div className="pt-1 space-y-1">
                        <p
                          className={[
                            'max-w-[62ch] type-caption text-muted',
                            isBioExpanded ? '' : 'line-clamp-3',
                          ].join(' ')}
                        >
                          {trimmedBio}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedBios((prev) => ({
                              ...prev,
                              [cardKey]: !prev[cardKey],
                            }))
                          }
                          aria-expanded={isBioExpanded}
                          className="inline-flex min-h-[44px] items-center rounded-[10px] px-1 type-caption font-bold text-accent-text underline underline-offset-4 hover:text-ink"
                        >
                          {isBioExpanded ? 'Show less' : 'Read more'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenProfile(doc)}
                      className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                    >
                      View profile
                    </button>

                    {doc.is_demo && !user && (
                      <button
                        type="button"
                        onClick={() => handleOpenBooking(doc)}
                        className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                      >
                        Book
                      </button>
                    )}

                    {user && (
                      <>
                        {doc.doctor_user_id && doc.accepting_new_bookings !== false && (
                          <button
                            type="button"
                            onClick={() => handleOpenBooking(doc)}
                            className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                          >
                            Book
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setBookingDoctor(null);
                            setSelectedDoctorForShare(doc);
                          }}
                          className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-ink hover:bg-subtle"
                        >
                          Share records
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

      <section className="glass-card flex flex-wrap items-center justify-between gap-4 p-6">
        <div className="space-y-1">
          <h2 className="type-heading text-ink">Looking for a booked visit?</h2>
          <p className="type-caption text-muted">
            View upcoming and past visits, join online calls, export calendar files, or withdraw
            shared records.
          </p>
        </div>
        <Link
          to="/app/appointments"
          className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
        >
          Open My appointments
        </Link>
      </section>
    </div>
  );
}
