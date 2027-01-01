import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { homePathForRole, useAuth } from '../../context/AuthContext';
import { FirstSignInConsentScreen } from './FirstSignInConsentScreen';
import { SiteFooter } from '../layout/SiteFooter';

function ServiceRetryFallback({
  message,
  onRetry,
  onSignOut,
}: {
  message: string;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div
          role="alert"
          className="w-full max-w-lg space-y-5 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8"
        >
          <p className="type-caption font-bold text-primary">Connection notice</p>
          <h1 className="type-display text-ink">Could not reach your account</h1>
          <p className="max-w-[56ch] type-body text-ink">{message}</p>
          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
            >
              Try again
            </button>
            <Link
              to="/app/card"
              className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-6 type-body font-bold text-ink no-underline hover:bg-subtle"
            >
              Emergency health card
            </Link>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-muted hover:text-ink"
            >
              Sign out
            </button>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

export function PatientOrCaregiverGuard() {
  const {
    isLoading,
    isConsentLoading,
    consentLoadError,
    isPatientProfileLoading,
    isProfileComplete,
    retryConsentCheck,
    signOut,
    user,
    role,
    consent,
  } = useAuth();
  const location = useLocation();

  // Emergency health card works without sign-in or consent gate for anyone
  if (location.pathname === '/app/card') {
    return <Outlet />;
  }

  if (
    isLoading ||
    (user && (isConsentLoading || (role === 'patient' && isPatientProfileLoading)))
  ) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-ink">
        <p className="type-body font-bold">Checking your session...</p>
      </div>
    );
  }

  if ((user && (role === 'doctor' || role === 'admin')) || role === 'doctor') {
    return <Navigate to={homePathForRole(role)} replace />;
  }

  if (user && !consent && consentLoadError) {
    return (
      <ServiceRetryFallback
        message={consentLoadError}
        onRetry={() => void retryConsentCheck()}
        onSignOut={() => void signOut()}
      />
    );
  }

  // Require first sign-in consent for signed-in patients/caregivers (guests stay on Guest Demo)
  if (user && !consent) {
    return <FirstSignInConsentScreen />;
  }

  // Force incomplete signed-in patients to complete their profile before using /app/*
  if (user && role === 'patient' && !isProfileComplete) {
    if (location.pathname !== '/app/complete-profile') {
      return <Navigate to="/app/complete-profile" replace />;
    }
    return <Outlet />;
  }

  if (location.pathname === '/app/complete-profile') {
    return <Navigate to="/app/today" replace />;
  }

  // Guests (demo), patients, and caregivers are allowed in /app/*
  return <Outlet />;
}

export function DoctorGuard() {
  const {
    isLoading,
    isDoctorDemo,
    isConsentLoading,
    consentLoadError,
    retryConsentCheck,
    signOut,
    user,
    role,
    consent,
  } = useAuth();

  if (isDoctorDemo) {
    return <Outlet />;
  }

  if (isLoading || (user && isConsentLoading)) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-ink">
        <p className="type-body font-bold">Checking your session...</p>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  if (role !== 'doctor') {
    return <Navigate to={homePathForRole(role)} replace />;
  }

  if (!consent && consentLoadError) {
    return (
      <ServiceRetryFallback
        message={consentLoadError}
        onRetry={() => void retryConsentCheck()}
        onSignOut={() => void signOut()}
      />
    );
  }

  if (!consent) {
    return <FirstSignInConsentScreen />;
  }

  return <Outlet />;
}

export function AdminGuard() {
  const { isLoading, user, role } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-ink">
        <p className="type-body font-bold">Checking your session...</p>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  if (role !== 'admin') {
    return <Navigate to={homePathForRole(role)} replace />;
  }

  return <Outlet />;
}
