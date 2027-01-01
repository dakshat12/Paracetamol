import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { clearHealthStorageOnSignOut } from '../lib/remindersAndOffline';
import { clearOfflineReportQueue } from '../lib/offlineReportQueue';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';

export type PublicUserRole = 'patient' | 'caregiver' | 'doctor';
export type UserRole = PublicUserRole | 'admin';
export type ConsultationMode = 'in_person' | 'online' | 'both';
export type DoctorGenderOption = 'female' | 'male' | 'non_binary' | 'not_specified';

export interface DoctorSignUpDetails {
  speciality: string;
  registrationNumber: string;
  city: string;
  languages: string;
  consultationMode: ConsultationMode;
  gender: DoctorGenderOption;
  clinicAddress: string;
  latitude: number | null;
  longitude: number | null;
}

export interface UserProfileRecord {
  id: string;
  role: UserRole;
  full_name: string;
}

export interface UserConsentRecord {
  user_id: string;
  consent_version: string;
  accepted_storage_and_sharing: boolean;
  accepted_ai_processing: boolean;
  consented_at: string;
}

interface AuthActionResult {
  ok: boolean;
  error?: string;
  needsEmailConfirm?: boolean;
  role?: UserRole;
}

export const isGoogleAuthEnabled =
  import.meta.env.VITE_ENABLE_GOOGLE_AUTH === 'true';

interface AuthContextValue {
  isConfigured: boolean;
  isLoading: boolean;
  isDoctorDemo: boolean;
  enterDoctorDemo: () => void;
  exitDoctorDemo: () => void;
  session: Session | null;
  user: User | null;
  profile: UserProfileRecord | null;
  role: UserRole | null;
  consent: UserConsentRecord | null;
  isConsentLoading: boolean;
  consentLoadError: string | null;
  isPatientProfileLoading: boolean;
  isProfileComplete: boolean;
  markProfileComplete: (fullName?: string) => void;
  isPasswordRecovery: boolean;
  clearPasswordRecovery: () => void;
  retryConsentCheck: () => Promise<void>;
  sessionNotice: string | null;
  dismissSessionNotice: () => void;
  handleSessionExpired: () => Promise<void>;
  saveConsent: () => Promise<{ ok: boolean; error?: string }>;
  signUp: (params: {
    email: string;
    password: string;
    fullName: string;
    role: PublicUserRole;
    isMinor?: boolean;
    doctorDetails?: DoctorSignUpDetails;
  }) => Promise<AuthActionResult>;
  signIn: (params: { email: string; password: string }) => Promise<AuthActionResult>;
  signInWithGoogle: () => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function homePathForRole(role: UserRole | null | undefined): string {
  if (role === 'admin') return '/admin';
  if (role === 'doctor') return '/doctor';
  return '/app/today';
}

function toPlainAuthError(message: string | undefined): string {
  if (!message) return 'Something went wrong. Please try again.';
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return 'That email and password did not match. Check both and try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please open the confirmation link in your email before signing in.';
  }
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (lower.includes('password should be at least') || lower.includes('weak password')) {
    return 'Please choose a password with at least 8 characters.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many attempts right now. Wait a minute and try again.';
  }
  if (lower.includes('network') || lower.includes('fetch')) {
    return 'Could not reach the sign-in service. Check your internet connection and try again.';
  }
  return toPlainServiceError({ message }, 'auth');
}

function normalizePublicRole(value: unknown): PublicUserRole {
  if (value === 'caregiver' || value === 'doctor') return value;
  return 'patient';
}

function normalizeDbRole(value: unknown): UserRole {
  if (value === 'admin' || value === 'caregiver' || value === 'doctor') return value;
  return 'patient';
}

const DEMO_DOCTOR_PROFILE: UserProfileRecord = {
  id: 'demo-doctor-1',
  role: 'doctor',
  full_name: 'Dr. Meera Kulkarni',
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfileRecord | null>(null);
  const [isDoctorDemo, setIsDoctorDemo] = useState<boolean>(false);
  const [consent, setConsent] = useState<UserConsentRecord | null>(null);
  const [isConsentLoading, setIsConsentLoading] = useState<boolean>(false);
  const [consentLoadError, setConsentLoadError] = useState<string | null>(null);
  const [isPatientProfileLoading, setIsPatientProfileLoading] = useState<boolean>(false);
  const [isProfileComplete, setIsProfileComplete] = useState<boolean>(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(isSupabaseConfigured);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const voluntarySignOutRef = useRef(false);
  const hadSessionRef = useRef(false);
  const loadedUserIdRef = useRef<string | null>(null);
  const inFlightUserIdRef = useRef<string | null>(null);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);

  const dismissSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  const fetchConsent = useCallback(
    async (
      userId: string,
    ): Promise<{ record: UserConsentRecord | null; error: string | null }> => {
      if (!supabase) return { record: null, error: null };
      try {
        const { data, error } = await withTimeout(
          supabase
            .from('user_consents')
            .select(
              'user_id, consent_version, accepted_storage_and_sharing, accepted_ai_processing, consented_at',
            )
            .eq('user_id', userId)
            .maybeSingle(),
          10000,
        );

        if (error) {
          const plain = toPlainServiceError(error, 'database');
          if (isSessionExpiredError(error)) {
            setSessionNotice('Your sign-in session expired. Please sign in again.');
          }
          return { record: null, error: plain };
        }
        if (!data) return { record: null, error: null };

        const row = data as UserConsentRecord;
        if (!row.accepted_storage_and_sharing || !row.accepted_ai_processing) {
          return { record: null, error: null };
        }
        return { record: row, error: null };
      } catch (err) {
        const plain = toPlainServiceError(err, 'database');
        setSessionNotice(plain);
        return { record: null, error: plain };
      }
    },
    [],
  );

  const fetchProfile = useCallback(async (user: User): Promise<UserProfileRecord> => {
    const fallback: UserProfileRecord = {
      id: user.id,
      role: normalizePublicRole(user.user_metadata?.role),
      full_name:
        (typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()) ||
        user.email?.split('@')[0] ||
        'User',
    };

    if (!supabase) return fallback;

    try {
      const { data, error } = await withTimeout(
        supabase.from('profiles').select('id, role, full_name').eq('id', user.id).maybeSingle(),
        10000,
      );

      if (error || !data) {
        if (error && isSessionExpiredError(error)) {
          setSessionNotice('Your sign-in session expired. Please sign in again.');
        }
        return fallback;
      }

      // Preserve a blank full_name (e.g. after "Delete my data" keeps a blank profile row)
      // so deleted metadata is never resurrected on the next sign-in.
      return {
        id: data.id as string,
        role: normalizeDbRole(data.role),
        full_name: typeof data.full_name === 'string' ? data.full_name.trim() : '',
      };
    } catch (err) {
      setSessionNotice(toPlainServiceError(err, 'database'));
      return fallback;
    }
  }, []);

  const markProfileComplete = useCallback((updatedFullName?: string) => {
    setIsProfileComplete(true);
    setIsPatientProfileLoading(false);
    if (typeof updatedFullName === 'string' && updatedFullName.trim()) {
      setProfile((prev) => (prev ? { ...prev, full_name: updatedFullName.trim() } : prev));
    }
  }, []);

  const loadUserBootstrap = useCallback(
    async (targetUser: User): Promise<{
      profile: UserProfileRecord;
      consent: UserConsentRecord | null;
      consentError: string | null;
      isComplete: boolean;
    }> => {
      const [loadedProfile, consentRes, patientAgeRes] = await Promise.all([
        fetchProfile(targetUser),
        fetchConsent(targetUser.id),
        supabase
          ? withTimeout(
              supabase
                .from('patient_profiles')
                .select('age')
                .eq('user_id', targetUser.id)
                .maybeSingle(),
              10000,
            ).catch(() => ({ data: null, error: { message: 'timeout' } }))
          : Promise.resolve({ data: null, error: null }),
      ]);

      let isComplete = true;
      if (loadedProfile.role === 'patient' && supabase) {
        if (!loadedProfile.full_name.trim()) {
          isComplete = false;
        } else if (!patientAgeRes.error) {
          const age = patientAgeRes.data?.age;
          isComplete = Boolean(typeof age === 'number' && Number.isFinite(age) && age >= 0);
        }
      }

      return {
        profile: loadedProfile,
        consent: consentRes.record,
        consentError: consentRes.error,
        isComplete,
      };
    },
    [fetchProfile, fetchConsent],
  );

  useEffect(() => {
    if (!supabase) {
      setIsLoading(false);
      return;
    }

    let mounted = true;

    const hydrateForUser = async (targetUser: User) => {
      if (loadedUserIdRef.current === targetUser.id || inFlightUserIdRef.current === targetUser.id) {
        return;
      }
      inFlightUserIdRef.current = targetUser.id;
      setIsConsentLoading(true);
      setIsPatientProfileLoading(true);
      try {
        const res = await loadUserBootstrap(targetUser);
        if (!mounted) return;
        loadedUserIdRef.current = targetUser.id;
        setProfile(res.profile);
        setConsent(res.consent);
        setConsentLoadError(res.consentError);
        setIsProfileComplete(res.isComplete);
        setIsConsentLoading(false);
        setIsPatientProfileLoading(false);
      } finally {
        if (inFlightUserIdRef.current === targetUser.id) {
          inFlightUserIdRef.current = null;
        }
      }
    };

    void withTimeout(supabase.auth.getSession(), 10000)
      .then(async ({ data, error }) => {
        if (!mounted) return;
        if (error) {
          setSessionNotice(toPlainServiceError(error, 'auth'));
          loadedUserIdRef.current = null;
          setSession(null);
          setProfile(null);
          setConsent(null);
          setIsConsentLoading(false);
          setIsPatientProfileLoading(false);
          setIsProfileComplete(true);
          setIsLoading(false);
          return;
        }
        setSession(data.session ?? null);
        hadSessionRef.current = Boolean(data.session?.user);
        if (data.session?.user) {
          await hydrateForUser(data.session.user);
        } else {
          loadedUserIdRef.current = null;
          setProfile(null);
          setConsent(null);
          setConsentLoadError(null);
          setIsConsentLoading(false);
          setIsPatientProfileLoading(false);
          setIsProfileComplete(true);
        }
        if (mounted) setIsLoading(false);
      })
      .catch((err) => {
        if (!mounted) return;
        setSessionNotice(toPlainServiceError(err, 'database'));
        loadedUserIdRef.current = null;
        setSession(null);
        setProfile(null);
        setConsent(null);
        setIsConsentLoading(false);
        setIsPatientProfileLoading(false);
        setIsProfileComplete(true);
        setIsLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false);
      }
      setSession(nextSession ?? null);
      if (nextSession?.user) {
        hadSessionRef.current = true;
        voluntarySignOutRef.current = false;
        // Never unmount the app or re-fetch profile/consent on TOKEN_REFRESHED
        // or tab-refocus SIGNED_IN for the already-loaded user.
        if (loadedUserIdRef.current === nextSession.user.id) {
          return;
        }
        void hydrateForUser(nextSession.user);
      } else {
        if (
          event === 'SIGNED_OUT' &&
          hadSessionRef.current &&
          !voluntarySignOutRef.current
        ) {
          setSessionNotice('Your sign-in session expired. Please sign in again to continue.');
        }
        hadSessionRef.current = false;
        voluntarySignOutRef.current = false;
        loadedUserIdRef.current = null;
        inFlightUserIdRef.current = null;
        setProfile(null);
        setConsent(null);
        setConsentLoadError(null);
        setIsConsentLoading(false);
        setIsPatientProfileLoading(false);
        setIsProfileComplete(true);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [loadUserBootstrap]);

  const retryConsentCheck = useCallback(async () => {
    const activeUser = session?.user;
    if (!activeUser) return;
    setIsConsentLoading(true);
    setConsentLoadError(null);
    const [loadedProfile, consentRes] = await Promise.all([
      fetchProfile(activeUser),
      fetchConsent(activeUser.id),
    ]);
    setProfile(loadedProfile);
    setConsent(consentRes.record);
    setConsentLoadError(consentRes.error);
    setIsConsentLoading(false);
  }, [session, fetchProfile, fetchConsent]);

  const saveConsent = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const activeUser = session?.user;
    if (!supabase || !activeUser) {
      return { ok: false, error: 'You must be signed in to save consent.' };
    }

    const nowIso = new Date().toISOString();
    try {
      const { data, error } = await withTimeout(
        supabase
          .from('user_consents')
          .upsert(
            {
              user_id: activeUser.id,
              consent_version: 'v1',
              accepted_storage_and_sharing: true,
              accepted_ai_processing: true,
              consented_at: nowIso,
            },
            { onConflict: 'user_id' },
          )
          .select(
            'user_id, consent_version, accepted_storage_and_sharing, accepted_ai_processing, consented_at',
          )
          .single(),
        12000,
      );

      if (error) {
        return { ok: false, error: toPlainServiceError(error, 'database') };
      }

      setConsent(data as UserConsentRecord);
      setConsentLoadError(null);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: toPlainServiceError(err, 'database') };
    }
  }, [session]);

  const signUp = useCallback(
    async ({
      email,
      password,
      fullName,
      role,
      isMinor = false,
      doctorDetails,
    }: {
      email: string;
      password: string;
      fullName: string;
      role: PublicUserRole;
      isMinor?: boolean;
      doctorDetails?: DoctorSignUpDetails;
    }): Promise<AuthActionResult> => {
      if (!supabase) {
        return {
          ok: false,
          error:
            'Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.local.',
        };
      }

      const safeRole: PublicUserRole = normalizePublicRole(role);
      const metadata: Record<string, string> = {
        full_name: fullName.trim(),
        role: safeRole,
        is_minor: safeRole === 'patient' && isMinor ? 'true' : 'false',
      };

      if (safeRole === 'doctor') {
        const cleanSpec = doctorDetails?.speciality?.trim() || '';
        const cleanReg = doctorDetails?.registrationNumber?.trim() || '';
        const cleanCity = doctorDetails?.city?.trim() || '';
        if (!cleanSpec || !cleanCity || !cleanReg) {
          return {
            ok: false,
            error:
              'Please enter your speciality, city, and registration number to create a doctor account.',
          };
        }

        metadata.speciality = cleanSpec;
        metadata.registration_number = cleanReg;
        metadata.city = cleanCity;
        metadata.languages = doctorDetails?.languages?.trim() || 'English';
        metadata.consultation_mode = doctorDetails?.consultationMode || 'both';
        metadata.gender = doctorDetails?.gender || 'not_specified';
        metadata.clinic_address = doctorDetails?.clinicAddress?.trim() || '';
        if (
          doctorDetails &&
          doctorDetails.latitude !== null &&
          doctorDetails.longitude !== null
        ) {
          metadata.latitude = String(doctorDetails.latitude);
          metadata.longitude = String(doctorDetails.longitude);
        }
      }

      try {
        const { data, error } = await withTimeout(
          supabase.auth.signUp({
            email: email.trim(),
            password,
            options: { data: metadata },
          }),
          15000,
        );

        if (error) {
          return { ok: false, error: toPlainAuthError(error.message) };
        }

        setSessionNotice(null);
        if (data.session?.user) {
          const loaded = await fetchProfile(data.session.user);
          setProfile(loaded);
          return { ok: true, role: loaded.role };
        }

        return { ok: true, needsEmailConfirm: true, role: safeRole };
      } catch (err) {
        return { ok: false, error: toPlainServiceError(err, 'auth') };
      }
    },
    [fetchProfile],
  );

  const signIn = useCallback(
    async ({
      email,
      password,
    }: {
      email: string;
      password: string;
    }): Promise<AuthActionResult> => {
      if (!supabase) {
        return {
          ok: false,
          error:
            'Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.local.',
        };
      }

      try {
        const { data, error } = await withTimeout(
          supabase.auth.signInWithPassword({
            email: email.trim(),
            password,
          }),
          15000,
        );

        if (error) {
          return { ok: false, error: toPlainAuthError(error.message) };
        }

        setSessionNotice(null);
        if (data.user) {
          const loaded = await fetchProfile(data.user);
          setProfile(loaded);
          return { ok: true, role: loaded.role };
        }

        return { ok: true };
      } catch (err) {
        return { ok: false, error: toPlainServiceError(err, 'auth') };
      }
    },
    [fetchProfile],
  );

  const signInWithGoogle = useCallback(async (): Promise<AuthActionResult> => {
    if (!isGoogleAuthEnabled) {
      return {
        ok: false,
        error: 'Google sign-in is not turned on for this app.',
      };
    }
    if (!supabase) {
      return {
        ok: false,
        error:
          'Supabase is not configured yet. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to frontend/.env.local.',
      };
    }

    try {
      const { error } = await withTimeout(
        supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: `${window.location.origin}/auth`,
          },
        }),
        15000,
      );

      if (error) {
        return { ok: false, error: toPlainAuthError(error.message) };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: toPlainServiceError(err, 'auth') };
    }
  }, []);

  const enterDoctorDemo = useCallback(() => {
    setIsDoctorDemo(true);
  }, []);

  const exitDoctorDemo = useCallback(() => {
    setIsDoctorDemo(false);
  }, []);

  const signOut = useCallback(async () => {
    voluntarySignOutRef.current = true;
    setIsDoctorDemo(false);
    clearHealthStorageOnSignOut();
    await clearOfflineReportQueue();
    try {
      if (supabase) {
        await withTimeout(supabase.auth.signOut(), 8000);
      }
    } catch {
      // Clear local session state even if network is down
    } finally {
      loadedUserIdRef.current = null;
      inFlightUserIdRef.current = null;
      setSession(null);
      setProfile(null);
      setConsent(null);
      setIsConsentLoading(false);
    }
  }, []);

  const handleSessionExpired = useCallback(async () => {
    voluntarySignOutRef.current = true;
    clearHealthStorageOnSignOut();
    await clearOfflineReportQueue();
    try {
      if (supabase) {
        await withTimeout(supabase.auth.signOut(), 6000);
      }
    } catch {
      // Ignore network errors while clearing expired local session
    } finally {
      loadedUserIdRef.current = null;
      inFlightUserIdRef.current = null;
      setSession(null);
      setProfile(null);
      setConsent(null);
      setIsConsentLoading(false);
      setSessionNotice('Your sign-in session expired. Please sign in again to continue.');
    }
  }, []);

  const stableUserRef = useRef<User | null>(null);
  const nextRawUser = session?.user ?? null;
  if (
    !nextRawUser ||
    !stableUserRef.current ||
    stableUserRef.current.id !== nextRawUser.id ||
    stableUserRef.current.email !== nextRawUser.email
  ) {
    stableUserRef.current = nextRawUser;
  }
  const stableUser = stableUserRef.current;

  const effectiveProfile = stableUser
    ? profile
    : isDoctorDemo
      ? DEMO_DOCTOR_PROFILE
      : null;

  const value = useMemo<AuthContextValue>(
    () => ({
      isConfigured: isSupabaseConfigured,
      isLoading,
      isDoctorDemo: !stableUser && isDoctorDemo,
      enterDoctorDemo,
      exitDoctorDemo,
      session,
      user: stableUser,
      profile: effectiveProfile,
      role: effectiveProfile?.role ?? null,
      consent,
      isConsentLoading,
      consentLoadError,
      isPatientProfileLoading,
      isProfileComplete,
      markProfileComplete,
      isPasswordRecovery,
      clearPasswordRecovery,
      retryConsentCheck,
      sessionNotice,
      dismissSessionNotice,
      handleSessionExpired,
      saveConsent,
      signUp,
      signIn,
      signInWithGoogle,
      signOut,
    }),
    [
      isLoading,
      isDoctorDemo,
      enterDoctorDemo,
      exitDoctorDemo,
      session,
      stableUser,
      effectiveProfile,
      consent,
      isConsentLoading,
      consentLoadError,
      isPatientProfileLoading,
      isProfileComplete,
      markProfileComplete,
      isPasswordRecovery,
      clearPasswordRecovery,
      retryConsentCheck,
      sessionNotice,
      dismissSessionNotice,
      handleSessionExpired,
      saveConsent,
      signUp,
      signIn,
      signInWithGoogle,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
