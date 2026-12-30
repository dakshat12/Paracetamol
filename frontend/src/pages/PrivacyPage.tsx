import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, Eye, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDoseLogs } from '../context/DoseLogContext';
import { supabase } from '../lib/supabase';
import { clearOfflineSnapshot } from '../lib/remindersAndOffline';
import { clearOfflineReportQueue } from '../lib/offlineReportQueue';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';

interface DoctorAccessLogRow {
  log_id: string;
  doctor_name: string;
  doctor_speciality: string;
  doctor_city: string;
  viewed_at: string;
}

export function PrivacyPage() {
  const navigate = useNavigate();
  const { user, consent, signOut, handleSessionExpired } = useAuth();
  const { clearLocalDoseLogs } = useDoseLogs();

  const [accessLogs, setAccessLogs] = useState<DoctorAccessLogRow[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAccessLogs = useCallback(async () => {
    if (!supabase || !user) {
      setAccessLogs([]);
      return;
    }
    setLoadingLogs(true);
    setErrorMsg(null);

    try {
      const { data, error } = await withTimeout(
        supabase.rpc('get_my_doctor_access_log'),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        setAccessLogs([]);
      } else {
        setAccessLogs((data ?? []) as DoctorAccessLogRow[]);
      }
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
      setAccessLogs([]);
    } finally {
      setLoadingLogs(false);
    }
  }, [user, handleSessionExpired]);

  useEffect(() => {
    void loadAccessLogs();
  }, [loadAccessLogs]);

  const handleExportMyData = async () => {
    if (!supabase || !user) return;
    setExporting(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const { data, error } = await withTimeout(supabase.rpc('export_my_data'), 15000);

      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const dateStamp = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `paracetamol-my-data-${dateStamp}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setStatusMsg('Your JSON data export has been downloaded.');
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteMyData = async (event: FormEvent) => {
    event.preventDefault();
    if (!supabase || !user) return;
    if (deleteConfirmText.trim() !== 'DELETE') {
      setErrorMsg('Type DELETE in uppercase to confirm.');
      return;
    }

    setDeleting(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const { error } = await withTimeout(
        supabase.rpc('delete_my_data', {
          p_confirmation: 'DELETE',
        }),
        15000,
      );

      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setDeleting(false);
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      clearOfflineSnapshot();
      await clearOfflineReportQueue();
      clearLocalDoseLogs();
      setDeleteConfirmText('');
      try {
        await signOut();
      } finally {
        setDeleting(false);
        navigate('/', { replace: true });
      }
    } catch (err) {
      setDeleting(false);
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-display text-ink">Privacy and data control</h1>
          <p className="mt-2 max-w-[60ch] type-body text-muted">
            Review your consent record, see which doctors viewed your shared data, export your
            rows as JSON, or delete your app data.
          </p>
        </div>

        {user && (
          <button
            type="button"
            onClick={() => void loadAccessLogs()}
            disabled={loadingLogs}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
          >
            <RefreshCw
              className={`h-4 w-4 ${loadingLogs ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {!user ? (
        <section className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-4">
          <h2 className="type-heading text-ink">You are using Guest Demo</h2>
          <p className="max-w-[60ch] type-body text-muted">
            Guest Demo keeps sample Pune family data only in your browser. Nothing is stored in our
            database until you create an account and give first sign-in consent.
          </p>
          <Link
            to="/auth"
            className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            Sign in or create an account
          </Link>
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

          {/* 1. Consent summary */}
          <section
            aria-labelledby="consent-record-heading"
            className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-3"
          >
            <div className="flex items-center gap-2 type-caption font-bold text-safe-fg">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              <span>Consent recorded</span>
            </div>
            <h2 id="consent-record-heading" className="type-heading text-ink">
              Your data and AI consent
            </h2>
            {consent ? (
              <p className="max-w-[62ch] type-body text-ink">
                You agreed to consent version <strong>{consent.consent_version}</strong> on{' '}
                <strong>{new Date(consent.consented_at).toLocaleString()}</strong> (storage &amp;
                sharing rules, and AI processing for prescription scans and front-page chat).
              </p>
            ) : (
              <p className="type-body text-muted">No consent timestamp recorded yet.</p>
            )}
          </section>

          {/* 2. Doctor access log */}
          <section
            aria-labelledby="doctor-access-log-heading"
            className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-4"
          >
            <div>
              <div className="flex items-center gap-2 type-caption font-bold text-primary">
                <Eye className="h-4 w-4" aria-hidden="true" />
                <span>Doctor access log</span>
              </div>
              <h2 id="doctor-access-log-heading" className="mt-1 type-heading text-ink">
                Who viewed my shared data
              </h2>
              <p className="mt-1 max-w-[62ch] type-caption text-muted">
                Note: the Paracetamol app writes these log entries when a doctor opens your shared
                summary. Only views on your own account appear here.
              </p>
            </div>

            {accessLogs.length === 0 ? (
              <p className="rounded-[18px] border border-border-subtle bg-canvas p-4 type-body text-muted">
                No doctor has viewed your shared data yet.
              </p>
            ) : (
              <ul className="space-y-3">
                {accessLogs.map((entry) => (
                  <li
                    key={entry.log_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-canvas p-4"
                  >
                    <div>
                      <p className="type-body font-bold text-ink">{entry.doctor_name}</p>
                      {(entry.doctor_speciality || entry.doctor_city) && (
                        <p className="type-caption text-muted">
                          {[entry.doctor_speciality, entry.doctor_city].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <p className="type-caption font-bold text-ink">
                      Viewed {new Date(entry.viewed_at).toLocaleString()}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 3. Export my data */}
          <section
            aria-labelledby="export-data-heading"
            className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-4"
          >
            <h2 id="export-data-heading" className="type-heading text-ink">
              Export my data
            </h2>
            <p className="max-w-[62ch] type-body text-muted">
              Download a JSON file containing only your own rows: profile, consent record, health
              profile, saved medicines, dose logs and dose history, vitals logs, medicine inventory,
              insurance policies (last 4 characters only) and claims, family alerts, child profiles,
              child routine stickers, family links, sharing requests, appointments, and doctor view
              logs.
            </p>
            <button
              type="button"
              onClick={() => void handleExportMyData()}
              disabled={exporting}
              className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
            >
              <Download className="h-5 w-5" aria-hidden="true" />
              <span>{exporting ? 'Preparing JSON export...' : 'Export my data (JSON)'}</span>
            </button>
          </section>

          {/* 4. Delete my data */}
          <section
            aria-labelledby="delete-data-heading"
            className="rounded-[28px] border border-danger-fg/35 bg-danger-bg p-6 sm:p-8 space-y-5"
          >
            <div className="space-y-2">
              <h2 id="delete-data-heading" className="type-heading text-danger-fg">
                Delete my data
              </h2>
              <p className="max-w-[62ch] type-body text-ink">
                This permanently deletes all of your rows from every Paracetamol table (health
                profile details, medicines, dose logs and dose history, vitals logs, medicine
                inventory, insurance policies and claims, family alerts, child profiles and
                stickers, family invites and links, appointments, sharing requests, view logs, and
                consent record) and clears any local offline snapshot and cached history before
                signing you out.
              </p>
              <p className="max-w-[62ch] rounded-[16px] border border-danger-fg/25 bg-card p-4 type-caption font-bold text-ink">
                Important note about your login email: removing the email/password login account
                itself from Supabase Auth requires a server-side secret key (service key), which
                this browser app does not hold. This button deletes all of your app data and signs
                you out; to permanently delete the login email from Supabase Auth, contact the
                project administrator.
              </p>
            </div>

            <form onSubmit={handleDeleteMyData} className="space-y-4">
              <div>
                <label
                  htmlFor="delete-confirm-input"
                  className="block type-caption font-bold text-ink"
                >
                  Type DELETE to confirm
                </label>
                <input
                  id="delete-confirm-input"
                  type="text"
                  autoComplete="off"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="DELETE"
                  className="mt-1.5 min-h-[52px] w-full max-w-xs rounded-[16px] border border-danger-fg/40 bg-card px-4 type-body font-bold text-ink"
                />
              </div>

              <button
                type="submit"
                disabled={deleting || deleteConfirmText.trim() !== 'DELETE'}
                className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-danger-fg px-6 type-body font-bold text-card hover:opacity-90 disabled:opacity-45"
              >
                <Trash2 className="h-5 w-5" aria-hidden="true" />
                <span>{deleting ? 'Deleting your data...' : 'Delete all my data'}</span>
              </button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
