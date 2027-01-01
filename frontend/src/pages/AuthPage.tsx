import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Check, Clock, Eye, EyeOff, Pill, Stethoscope, User, Users } from 'lucide-react';
import { UtilityBar } from '../components/layout/UtilityBar';
import { UtilitySheets } from '../components/layout/UtilitySheets';
import { SessionStatusBanner } from '../components/layout/SessionStatusBanner';
import { PageListenBar } from '../components/layout/PageListenBar';
import { SiteFooter } from '../components/layout/SiteFooter';
import { ClinicLocationPicker } from '../components/auth/ClinicLocationPicker';
import {
  homePathForRole,
  isGoogleAuthEnabled,
  useAuth,
  type ConsultationMode,
  type DoctorGenderOption,
  type PublicUserRole,
} from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { supabase } from '../lib/supabase';
import {
  PASSWORD_CHANGED_NOTICE,
  requestPasswordReset,
  RESET_COOLDOWN_SECONDS,
  RESET_GENERIC_MESSAGE,
  validateResetEmail,
} from '../lib/passwordReset';

const ROLE_CHOICES: {
  value: PublicUserRole;
  title: string;
  summary: string;
  Icon: typeof User;
}[] = [
  {
    value: 'patient',
    title: 'Patient',
    summary: 'Manage your own medicines, daily doses, and safety checks.',
    Icon: User,
  },
  {
    value: 'caregiver',
    title: 'Caregiver',
    summary: 'Follow doses and alerts that a family member shares with you.',
    Icon: Users,
  },
  {
    value: 'doctor',
    title: 'Doctor',
    summary: 'Separate workspace. New doctors stay pending until admin approval.',
    Icon: Stethoscope,
  },
];

interface FieldErrors {
  fullName?: string;
  email?: string;
  password?: string;
  speciality?: string;
  registrationNumber?: string;
  city?: string;
  languages?: string;
}

function BrandMark() {
  return (
    <Link
      to="/"
      className="inline-flex min-h-[48px] items-center gap-2.5 rounded-[12px] px-1 font-display text-[1.375rem] font-semibold tracking-[-0.02em] text-ink no-underline"
    >
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-primary type-caption font-bold text-on-primary"
        aria-hidden="true"
      >
        P
      </span>
      <span>Paracetamol</span>
    </Link>
  );
}

interface AuthLocationState {
  passwordChanged?: boolean;
  openForgot?: boolean;
  openDoctorSignUp?: boolean;
}

const RETURNING_USER_STORAGE_KEY = 'paracetamol.hasSignedUp.v1';

function hasSignedUpBefore(): boolean {
  try {
    return localStorage.getItem(RETURNING_USER_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberReturningUser(): void {
  try {
    localStorage.setItem(RETURNING_USER_STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota errors
  }
}

export function AuthPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = (location.state as AuthLocationState | null) ?? null;
  const { isConfigured, user, role, isPasswordRecovery, signIn, signInWithGoogle, signUp } =
    useAuth();
  const { language, openDemoChooser, announcement } = useAppSettings();

  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot'>(() =>
    locationState?.openForgot
      ? 'forgot'
      : locationState?.openDoctorSignUp
        ? 'signup'
        : hasSignedUpBefore()
          ? 'signin'
          : 'signup',
  );
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [selectedRole, setSelectedRole] = useState<PublicUserRole>(() =>
    locationState?.openDoctorSignUp ? 'doctor' : 'patient',
  );
  const [isMinorSignup, setIsMinorSignup] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);

  // Doctor sign-up fields
  const [speciality, setSpeciality] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [city, setCity] = useState('');
  const [languages, setLanguages] = useState('English, Marathi, Hindi');
  const [consultationMode, setConsultationMode] = useState<ConsultationMode>('both');
  const [doctorGender, setDoctorGender] = useState<DoctorGenderOption>('not_specified');
  const [clinicAddress, setClinicAddress] = useState('');
  const [clinicLat, setClinicLat] = useState<number | null>(null);
  const [clinicLng, setClinicLng] = useState<number | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [infoMsg, setInfoMsg] = useState<string | null>(() =>
    locationState?.passwordChanged ? PASSWORD_CHANGED_NOTICE : null,
  );

  const isDraftLang = language === 'hi' || language === 'mr';

  useEffect(() => {
    if (user && role && !isPasswordRecovery) {
      navigate(homePathForRole(role), { replace: true });
    }
  }, [user, role, isPasswordRecovery, navigate]);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetCooldown]);

  const clearFieldError = (key: keyof FieldErrors) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const switchMode = (nextMode: 'signin' | 'signup' | 'forgot') => {
    setMode(nextMode);
    setErrorMsg(null);
    setFieldErrors({});
    setInfoMsg(null);
  };

  const handleForgotSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const emailErr = validateResetEmail(email);
    if (emailErr) {
      setFieldErrors({ email: emailErr });
      setErrorMsg('Please fix the highlighted fields before continuing.');
      return;
    }

    if (resetCooldown > 0) return;

    setFieldErrors({});
    setSubmitting(true);

    if (!supabase) {
      setSubmitting(false);
      setInfoMsg(RESET_GENERIC_MESSAGE);
      setResetCooldown(RESET_COOLDOWN_SECONDS);
      return;
    }

    const redirectTo = `${window.location.origin}/auth/reset`;
    const result = await requestPasswordReset(supabase, email.trim(), redirectTo);
    setSubmitting(false);

    if (result.status === 'rate_limited') {
      setErrorMsg(result.message);
      setResetCooldown(RESET_COOLDOWN_SECONDS);
      return;
    }

    setInfoMsg(result.message);
    setResetCooldown(RESET_COOLDOWN_SECONDS);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const nextErrors: FieldErrors = {};
    const trimmedEmail = email.trim();
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (mode === 'signup' && !fullName.trim()) {
      nextErrors.fullName = 'Enter your full name to continue.';
    }

    if (!trimmedEmail) {
      nextErrors.email = 'Enter your email address.';
    } else if (!emailPattern.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address, like name@example.com.';
    }

    if (!password) {
      nextErrors.password = 'Enter your password.';
    } else if (password.length < 8) {
      nextErrors.password = 'Choose a password with at least 8 characters.';
    }

    if (mode === 'signup' && selectedRole === 'doctor') {
      if (!speciality.trim()) {
        nextErrors.speciality = 'Enter your speciality.';
      }
      if (!registrationNumber.trim()) {
        nextErrors.registrationNumber = 'Enter your medical registration number.';
      }
      if (!city.trim()) {
        nextErrors.city = 'Enter your clinic city.';
      }
      if (!languages.trim()) {
        nextErrors.languages = 'Enter at least one language you speak.';
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setErrorMsg('Please fix the highlighted fields before continuing.');
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    if (mode === 'signup') {
      const res = await signUp({
        email: trimmedEmail,
        password,
        fullName,
        role: selectedRole,
        isMinor: selectedRole === 'patient' ? isMinorSignup : false,
        doctorDetails:
          selectedRole === 'doctor'
            ? {
                speciality,
                registrationNumber,
                city,
                languages,
                consultationMode,
                gender: doctorGender,
                clinicAddress,
                latitude: clinicLat,
                longitude: clinicLng,
              }
            : undefined,
      });
      setSubmitting(false);

      if (!res.ok) {
        setErrorMsg(res.error || 'Could not create your account.');
        return;
      }

      rememberReturningUser();
      if (selectedRole === 'patient') {
        try {
          localStorage.setItem('paracetamol.pendingIsMinor.v1', isMinorSignup ? 'true' : 'false');
        } catch {
          // Ignore storage quota errors
        }
      }

      if (res.needsEmailConfirm) {
        setInfoMsg(
          'Account created. Open the confirmation link in your email, then come back here to sign in.',
        );
        setMode('signin');
        return;
      }

      navigate(homePathForRole(res.role), { replace: true });
      return;
    }

    const res = await signIn({ email: trimmedEmail, password });
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Could not sign in.');
      return;
    }

    rememberReturningUser();
    navigate(homePathForRole(res.role), { replace: true });
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setGoogleSubmitting(true);
    const res = await signInWithGoogle();
    setGoogleSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'Could not sign in with Google.');
    }
  };

  return (
    <div className="app-depth-shell min-h-dvh text-ink">
      <div className="app-depth-blobs print:hidden" aria-hidden="true">
        <div className="app-depth-blob-teal" />
        <div className="app-depth-blob-seagreen" />
        <div className="app-depth-blob-blue" />
      </div>

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-primary focus:px-5 focus:py-3 type-caption font-bold text-on-primary"
      >
        Skip to main content
      </a>

      <div className="relative z-10">
        <UtilityBar showBrand />
      </div>

      <main
        id="main-content"
        tabIndex={-1}
        className="relative z-10 mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:py-10 space-y-5"
      >
        <PageListenBar compact />
        <SessionStatusBanner />

        <div className="grid gap-6 lg:grid-cols-12 lg:items-stretch">
          {/* Right panel: short strip above form on phone, full rounded glass panel on desktop */}
          <aside
            aria-label="About Paracetamol"
            className="relative order-1 overflow-hidden rounded-[28px] bg-gradient-to-br from-[#0B4F5C] via-[#0E7C86] to-[#D9EEF0] p-4 sm:p-5 lg:order-2 lg:col-span-5 lg:flex lg:flex-col lg:justify-between lg:rounded-[32px] lg:p-7"
          >
            {/* Soft decorative gradient blobs inside right panel */}
            <div
              className="pointer-events-none absolute -right-12 -top-12 h-56 w-56 rounded-full bg-[#8CE6D5]/35 blur-3xl"
              aria-hidden="true"
            />
            <div
              className="pointer-events-none absolute -bottom-16 -left-12 h-64 w-64 rounded-full bg-[#3B82C4]/30 blur-3xl"
              aria-hidden="true"
            />

            <div className="glass-card relative z-10 flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5 lg:flex-col lg:items-start lg:gap-4 lg:p-6">
              <BrandMark />
              <p className="max-w-[28ch] font-display text-[1.25rem] font-normal leading-snug tracking-[-0.015em] text-ink lg:text-[1.65rem] lg:leading-tight">
                What do I take now? Answered in seconds.
              </p>
              <span className="inline-flex items-center rounded-full bg-subtle px-3 py-1 text-[12px] font-bold text-accent-text lg:hidden">
                Example
              </span>
            </div>

            {/* Crisp Today preview card labelled Example (desktop split view) */}
            <div className="relative z-10 mt-6 hidden lg:block">
              <div
                aria-label="Example preview of Today screen"
                className="rounded-[28px] border border-border-subtle bg-card p-5 text-left shadow-[0_18px_44px_rgba(11,79,92,0.18)]"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-3">
                  <div>
                    <p className="text-[12px] font-bold uppercase tracking-[0.08em] text-accent-text">
                      Today preview
                    </p>
                    <p className="mt-0.5 font-display text-[1.2rem] font-normal text-ink">
                      Sunita (Aaji)
                    </p>
                  </div>
                  <span className="inline-flex items-center rounded-full bg-subtle px-3 py-1 text-[12px] font-bold text-accent-text">
                    Example
                  </span>
                </div>

                <div className="mt-4 space-y-3 rounded-[20px] border border-border-subtle bg-subtle p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-accent-text">
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Next at 1:30 PM</span>
                    </span>
                    <span className="h-2.5 w-2.5 rounded-full bg-soft-blue" aria-hidden="true" />
                  </div>

                  <div className="flex items-center gap-3">
                    <span
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-card text-accent-text"
                      aria-hidden="true"
                    >
                      <Pill className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <p className="type-body font-bold text-ink">Dolo 650</p>
                      <p className="text-[13px] text-muted">After lunch, if knee aches</p>
                    </div>
                  </div>
                </div>

                <ul className="mt-4 space-y-2">
                  <li className="flex items-center justify-between rounded-[14px] border border-border-subtle bg-card px-3 py-2.5">
                    <div>
                      <p className="text-[14px] font-bold text-ink">Amlodipine 5 mg</p>
                      <p className="text-[12px] text-muted">8:00 AM · After breakfast</p>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-safe-bg px-2.5 py-1 text-[11.5px] font-bold text-safe-fg">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      <span>Taken</span>
                    </span>
                  </li>
                  <li className="flex items-center justify-between rounded-[14px] border border-border-subtle bg-card px-3 py-2.5">
                    <div>
                      <p className="text-[14px] font-bold text-ink">Warfarin 2 mg</p>
                      <p className="text-[12px] text-muted">9:00 PM · Same time nightly</p>
                    </div>
                    <span className="rounded-full bg-subtle px-2.5 py-1 text-[11.5px] font-bold text-muted">
                      Later
                    </span>
                  </li>
                </ul>
              </div>
            </div>
          </aside>

          {/* Left column: auth form */}
          <section className="glass-card order-2 space-y-6 p-6 sm:p-8 lg:order-1 lg:col-span-7">
            <div className="space-y-3">
              <BrandMark />
              <div className="space-y-1.5">
                <h1 className="font-display text-[clamp(2.25rem,5vw,3.15rem)] font-light leading-[0.98] tracking-[-0.025em] text-ink">
                  {mode === 'signin' ? (
                    <>
                      Welcome <em className="italic text-accent-text">back</em>
                    </>
                  ) : mode === 'forgot' ? (
                    <>
                      Reset your <em className="italic text-accent-text">password</em>
                    </>
                  ) : (
                    <>
                      Create your <em className="italic text-accent-text">account</em>
                    </>
                  )}
                </h1>
                <p className="max-w-[54ch] type-body text-muted">
                  {mode === 'signin'
                    ? 'Sign in with your email and password to access your workspace.'
                    : mode === 'forgot'
                      ? 'Enter your account email and we will send a password reset link.'
                      : 'Choose your role and create an account. You can also try the guest demo without signing up.'}
                </p>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Log in or create account"
              className="grid grid-cols-2 gap-2 rounded-full border border-border-subtle bg-subtle p-1.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signin'}
                onClick={() => switchMode('signin')}
                className={[
                  'min-h-[48px] rounded-full type-caption font-bold transition-colors',
                  mode === 'signin' ? 'bg-primary text-on-primary' : 'text-ink hover:bg-card',
                ].join(' ')}
              >
                Log in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                onClick={() => switchMode('signup')}
                className={[
                  'min-h-[48px] rounded-full type-caption font-bold transition-colors',
                  mode === 'signup' ? 'bg-primary text-on-primary' : 'text-ink hover:bg-card',
                ].join(' ')}
              >
                Create account
              </button>
            </div>

            {!isConfigured && (
              <div
                role="note"
                className="rounded-[20px] border border-caution-fg/30 bg-caution-bg p-4 type-caption font-bold text-caution-fg"
              >
                Supabase environment variables are not set in frontend/.env.local yet. You can still
                use the Guest Demo below.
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

            {infoMsg && (
              <div
                role="status"
                className="rounded-[20px] border border-safe-fg/30 bg-safe-bg p-4 type-caption font-bold text-safe-fg"
              >
                {infoMsg}
              </div>
            )}

            {mode === 'forgot' ? (
              <form onSubmit={handleForgotSubmit} noValidate className="space-y-4">
                {isDraftLang && (
                  <p className="type-caption font-bold text-muted">
                    Draft translation, not yet reviewed
                  </p>
                )}

                <div>
                  <label htmlFor="forgot-email" className="block type-caption font-bold text-ink">
                    Email address
                  </label>
                  <input
                    id="forgot-email"
                    type="email"
                    required
                    autoComplete="email"
                    aria-invalid={Boolean(fieldErrors.email)}
                    aria-describedby={fieldErrors.email ? 'forgot-email-error' : undefined}
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      clearFieldError('email');
                    }}
                    placeholder="name@example.com"
                    className={[
                      'mt-1.5 min-h-[52px] w-full rounded-[16px] border bg-card px-4 type-body text-ink',
                      fieldErrors.email ? 'border-danger-fg' : 'border-border-subtle',
                    ].join(' ')}
                  />
                  {fieldErrors.email && (
                    <p
                      id="forgot-email-error"
                      role="alert"
                      className="mt-1.5 type-caption font-bold text-danger-fg"
                    >
                      {fieldErrors.email}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting || resetCooldown > 0}
                  className="inline-flex min-h-[56px] w-full items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
                >
                  {submitting
                    ? 'Please wait...'
                    : resetCooldown > 0
                      ? `Send reset link (${resetCooldown}s)`
                      : 'Send reset link'}
                </button>

                <div>
                  <button
                    type="button"
                    onClick={() => switchMode('signin')}
                    className="inline-flex min-h-[44px] items-center rounded-[10px] px-1 type-caption font-bold text-accent-text underline underline-offset-4 hover:text-ink"
                  >
                    Back to log in
                  </button>
                </div>
              </form>
            ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              {mode === 'signup' && (
                <div>
                  <label htmlFor="auth-fullname" className="block type-caption font-bold text-ink">
                    Full name
                  </label>
                  <input
                    id="auth-fullname"
                    type="text"
                    required
                    aria-invalid={Boolean(fieldErrors.fullName)}
                    aria-describedby={fieldErrors.fullName ? 'auth-fullname-error' : undefined}
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      clearFieldError('fullName');
                    }}
                    placeholder="Dr. Meera Kulkarni or Sunita Deshmukh"
                    className={[
                      'mt-1.5 min-h-[52px] w-full rounded-[16px] border bg-card px-4 type-body text-ink',
                      fieldErrors.fullName ? 'border-danger-fg' : 'border-border-subtle',
                    ].join(' ')}
                  />
                  {fieldErrors.fullName && (
                    <p
                      id="auth-fullname-error"
                      role="alert"
                      className="mt-1.5 type-caption font-bold text-danger-fg"
                    >
                      {fieldErrors.fullName}
                    </p>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block type-caption font-bold text-ink">
                  Email address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? 'auth-email-error' : undefined}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    clearFieldError('email');
                  }}
                  placeholder="name@example.com"
                  className={[
                    'mt-1.5 min-h-[52px] w-full rounded-[16px] border bg-card px-4 type-body text-ink',
                    fieldErrors.email ? 'border-danger-fg' : 'border-border-subtle',
                  ].join(' ')}
                />
                {fieldErrors.email && (
                  <p
                    id="auth-email-error"
                    role="alert"
                    className="mt-1.5 type-caption font-bold text-danger-fg"
                  >
                    {fieldErrors.email}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="auth-password" className="block type-caption font-bold text-ink">
                  Password
                </label>
                <div className="mt-1.5 flex flex-wrap items-stretch gap-2">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={fieldErrors.password ? 'auth-password-error' : undefined}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      clearFieldError('password');
                    }}
                    placeholder="At least 8 characters"
                    className={[
                      'min-h-[52px] min-w-[200px] flex-1 rounded-[16px] border bg-card px-4 type-body text-ink',
                      fieldErrors.password ? 'border-danger-fg' : 'border-border-subtle',
                    ].join(' ')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-pressed={showPassword}
                    aria-controls="auth-password"
                    className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-[16px] border border-border-subtle bg-subtle px-4 type-caption font-bold text-ink hover:bg-card"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                    )}
                    <span>{showPassword ? 'Hide password' : 'Show password'}</span>
                  </button>
                </div>
                {fieldErrors.password && (
                  <p
                    id="auth-password-error"
                    role="alert"
                    className="mt-1.5 type-caption font-bold text-danger-fg"
                  >
                    {fieldErrors.password}
                  </p>
                )}
                {mode === 'signin' && (
                  <div className="mt-1.5">
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="inline-flex min-h-[44px] items-center rounded-[10px] px-1 type-caption font-bold text-accent-text underline underline-offset-4 hover:text-ink"
                    >
                      Forgot password?
                    </button>
                  </div>
                )}
              </div>

              {mode === 'signup' && (
                <fieldset className="space-y-3 pt-1">
                  <legend className="type-caption font-bold text-ink">
                    Choose your role (cannot be changed later)
                  </legend>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {ROLE_CHOICES.map(({ value, title, summary, Icon }) => {
                      const active = selectedRole === value;
                      return (
                        <label
                          key={value}
                          className={[
                            'flex min-h-[120px] cursor-pointer flex-col justify-between gap-2.5 rounded-[22px] border p-4 transition-colors',
                            active
                              ? 'border-2 border-primary bg-subtle'
                              : 'border-border-subtle bg-card hover:bg-subtle/60',
                          ].join(' ')}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={[
                                'flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px]',
                                active
                                  ? 'bg-primary text-on-primary'
                                  : 'bg-subtle text-accent-text',
                              ].join(' ')}
                              aria-hidden="true"
                            >
                              <Icon className="h-4 w-4" />
                            </span>
                            <input
                              type="radio"
                              name="role"
                              value={value}
                              checked={active}
                              onChange={() => setSelectedRole(value)}
                              className="h-4 w-4 accent-[#0E7C86]"
                            />
                          </div>
                          <div>
                            <span className="block type-body font-bold text-ink">{title}</span>
                            <span className="mt-0.5 block text-[13px] leading-snug text-muted">
                              {summary}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}

              {mode === 'signup' && selectedRole === 'patient' && (
                <fieldset className="space-y-3 rounded-[22px] border border-border-subtle bg-subtle p-4 sm:p-5">
                  <legend className="type-caption font-bold text-ink">
                    Is this account for someone under 18?
                  </legend>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      aria-pressed={!isMinorSignup}
                      onClick={() => setIsMinorSignup(false)}
                      className={[
                        'min-h-[52px] rounded-[16px] border px-4 type-body font-bold transition-colors',
                        !isMinorSignup
                          ? 'border-2 border-primary bg-primary text-on-primary'
                          : 'border-border-subtle bg-card text-ink hover:bg-canvas',
                      ].join(' ')}
                    >
                      No
                    </button>
                    <button
                      type="button"
                      aria-pressed={isMinorSignup}
                      onClick={() => setIsMinorSignup(true)}
                      className={[
                        'min-h-[52px] rounded-[16px] border px-4 type-body font-bold transition-colors',
                        isMinorSignup
                          ? 'border-2 border-primary bg-primary text-on-primary'
                          : 'border-border-subtle bg-card text-ink hover:bg-canvas',
                      ].join(' ')}
                    >
                      Yes
                    </button>
                  </div>
                  {isMinorSignup && (
                    <p className="type-caption text-muted">
                      We will keep profile setup simple and ask for an age under 18.
                    </p>
                  )}
                </fieldset>
              )}

              {mode === 'signup' && selectedRole === 'doctor' && (
                <div className="space-y-4 rounded-[22px] border border-border-subtle bg-subtle p-4 sm:p-5">
                  <p className="type-caption font-bold text-primary">
                    Doctor profile details (hidden from patients until admin approval)
                  </p>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="doc-speciality" className="block type-caption font-bold text-ink">
                        Speciality (required)
                      </label>
                      <input
                        id="doc-speciality"
                        type="text"
                        required
                        aria-invalid={Boolean(fieldErrors.speciality)}
                        aria-describedby={fieldErrors.speciality ? 'doc-speciality-error' : undefined}
                        value={speciality}
                        onChange={(e) => {
                          setSpeciality(e.target.value);
                          clearFieldError('speciality');
                        }}
                        placeholder="e.g. Cardiologist, General Physician"
                        className={[
                          'mt-1 min-h-[48px] w-full rounded-[16px] border bg-card px-3.5 type-body text-ink',
                          fieldErrors.speciality ? 'border-danger-fg' : 'border-border-subtle',
                        ].join(' ')}
                      />
                      {fieldErrors.speciality && (
                        <p
                          id="doc-speciality-error"
                          role="alert"
                          className="mt-1 type-caption font-bold text-danger-fg"
                        >
                          {fieldErrors.speciality}
                        </p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="doc-reg" className="block type-caption font-bold text-ink">
                        Registration number (required)
                      </label>
                      <input
                        id="doc-reg"
                        type="text"
                        required
                        aria-invalid={Boolean(fieldErrors.registrationNumber)}
                        aria-describedby={
                          fieldErrors.registrationNumber ? 'doc-reg-error' : undefined
                        }
                        value={registrationNumber}
                        onChange={(e) => {
                          setRegistrationNumber(e.target.value);
                          clearFieldError('registrationNumber');
                        }}
                        placeholder="MMC-2024-00001"
                        className={[
                          'mt-1 min-h-[48px] w-full rounded-[16px] border bg-card px-3.5 type-body text-ink',
                          fieldErrors.registrationNumber
                            ? 'border-danger-fg'
                            : 'border-border-subtle',
                        ].join(' ')}
                      />
                      {fieldErrors.registrationNumber && (
                        <p
                          id="doc-reg-error"
                          role="alert"
                          className="mt-1 type-caption font-bold text-danger-fg"
                        >
                          {fieldErrors.registrationNumber}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="doc-city" className="block type-caption font-bold text-ink">
                        City (required)
                      </label>
                      <input
                        id="doc-city"
                        type="text"
                        required
                        aria-invalid={Boolean(fieldErrors.city)}
                        aria-describedby={fieldErrors.city ? 'doc-city-error' : undefined}
                        value={city}
                        onChange={(e) => {
                          setCity(e.target.value);
                          clearFieldError('city');
                        }}
                        placeholder="Enter your city"
                        className={[
                          'mt-1 min-h-[48px] w-full rounded-[16px] border bg-card px-3.5 type-body text-ink',
                          fieldErrors.city ? 'border-danger-fg' : 'border-border-subtle',
                        ].join(' ')}
                      />
                      {fieldErrors.city && (
                        <p
                          id="doc-city-error"
                          role="alert"
                          className="mt-1 type-caption font-bold text-danger-fg"
                        >
                          {fieldErrors.city}
                        </p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="doc-mode" className="block type-caption font-bold text-ink">
                        Consultation mode
                      </label>
                      <select
                        id="doc-mode"
                        value={consultationMode}
                        onChange={(e) => setConsultationMode(e.target.value as ConsultationMode)}
                        className="mt-1 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                      >
                        <option value="in_person">In-person</option>
                        <option value="online">Online</option>
                        <option value="both">In-person and online</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="doc-gender" className="block type-caption font-bold text-ink">
                        Gender (optional, for patient filter)
                      </label>
                      <select
                        id="doc-gender"
                        value={doctorGender}
                        onChange={(e) => setDoctorGender(e.target.value as DoctorGenderOption)}
                        className="mt-1 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                      >
                        <option value="not_specified">Prefer not to say</option>
                        <option value="female">Female</option>
                        <option value="male">Male</option>
                        <option value="non_binary">Non-binary</option>
                      </select>
                    </div>

                    <div>
                      <label htmlFor="doc-langs" className="block type-caption font-bold text-ink">
                        Languages spoken (comma separated)
                      </label>
                      <input
                        id="doc-langs"
                        type="text"
                        required
                        aria-invalid={Boolean(fieldErrors.languages)}
                        aria-describedby={fieldErrors.languages ? 'doc-langs-error' : undefined}
                        value={languages}
                        onChange={(e) => {
                          setLanguages(e.target.value);
                          clearFieldError('languages');
                        }}
                        placeholder="English, Marathi, Hindi"
                        className={[
                          'mt-1 min-h-[48px] w-full rounded-[16px] border bg-card px-3.5 type-body text-ink',
                          fieldErrors.languages ? 'border-danger-fg' : 'border-border-subtle',
                        ].join(' ')}
                      />
                      {fieldErrors.languages && (
                        <p
                          id="doc-langs-error"
                          role="alert"
                          className="mt-1 type-caption font-bold text-danger-fg"
                        >
                          {fieldErrors.languages}
                        </p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="doc-address" className="block type-caption font-bold text-ink">
                      Clinic address
                    </label>
                    <input
                      id="doc-address"
                      type="text"
                      value={clinicAddress}
                      onChange={(e) => setClinicAddress(e.target.value)}
                      placeholder="FC Road, Shivajinagar, Pune"
                      className="mt-1 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                    />
                  </div>

                  <div className="space-y-2.5">
                    <p className="rounded-[14px] border border-caution-fg/25 bg-caution-bg px-3.5 py-2.5 type-caption font-bold text-caution-fg">
                      Use your clinic&apos;s location, not your home address. Approved profiles are
                      listed publicly, with the city and the distance band.
                    </p>

                    <ClinicLocationPicker
                      latitude={clinicLat}
                      longitude={clinicLng}
                      onChange={(lat, lng) => {
                        setClinicLat(lat);
                        setClinicLng(lng);
                      }}
                    />
                  </div>

                  <p className="rounded-[14px] border border-border-subtle bg-card px-3.5 py-2.5 type-caption text-ink">
                    Once approved by an admin, your name, speciality, city, languages, consultation
                    mode, and distance band are shown in public doctor search. Your registration
                    number, clinic address, and coordinates are not returned to patients or public
                    search (only you and admins can view them).
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex min-h-[56px] w-full items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
              >
                {submitting
                  ? 'Please wait...'
                  : mode === 'signin'
                    ? 'Log in with email'
                    : 'Create my account'}
              </button>
            </form>
            )}

            {isGoogleAuthEnabled && (
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={googleSubmitting}
                className="inline-flex min-h-[52px] w-full items-center justify-center rounded-full border border-border-subtle bg-card px-6 type-body font-bold text-ink hover:bg-subtle disabled:opacity-50"
              >
                {googleSubmitting ? 'Opening Google...' : 'Continue with Google'}
              </button>
            )}

            <div className="space-y-3 border-t border-border-subtle pt-5">
              <p className="type-caption text-muted">
                Want to explore without creating an account?
              </p>
              <button
                type="button"
                onClick={openDemoChooser}
                className="inline-flex min-h-[52px] w-full items-center justify-center rounded-full border border-border-subtle bg-card px-6 type-body font-bold text-ink hover:bg-subtle"
              >
                Continue with Guest Demo
              </button>
            </div>
          </section>
        </div>
      </main>

      <SiteFooter />
      <UtilitySheets />
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
