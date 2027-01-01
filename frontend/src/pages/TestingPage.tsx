import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Check, HelpCircle, RefreshCw, X } from 'lucide-react';
import { API_BASE_URL } from '../lib/apiConfig';
import type { SafetyStatus } from '../lib/safetyApi';

interface EvaluationCase {
  id: string;
  medicines: string[];
  allergies: string[];
  expected_status: SafetyStatus;
  actual_status: SafetyStatus;
  passed: boolean;
  note: string;
  response_ms: number;
}

interface EvaluationReport {
  total_cases: number;
  passed_cases: number;
  failed_cases: number;
  red_precision: number;
  red_recall: number;
  false_greens: number;
  unknown_grey_passed: number;
  unknown_grey_total: number;
  avg_response_ms: number;
  cases: EvaluationCase[];
}

function StatusChip({ status }: { status: SafetyStatus }) {
  const styles =
    status === 'red'
      ? 'bg-danger-bg text-danger-fg border-danger-fg/30'
      : status === 'yellow'
        ? 'bg-caution-bg text-caution-fg border-caution-fg/30'
        : status === 'green'
          ? 'bg-safe-bg text-safe-fg border-safe-fg/30'
          : 'bg-unknown-bg text-unknown-fg border-unknown-fg/25';

  return (
    <span className={`inline-flex rounded-full border px-2.5 py-0.5 type-caption font-bold uppercase ${styles}`}>
      {status}
    </span>
  );
}

export function TestingPage() {
  const location = useLocation();
  const [report, setReport] = useState<EvaluationReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorReason, setErrorReason] = useState<'unreachable' | 'slow' | null>(null);

  useEffect(() => {
    if (location.hash === '#limitations') {
      const target = document.getElementById('limitations');
      if (target) {
        target.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    }
  }, [location.hash]);

  const loadEvaluation = useCallback(async () => {
    setIsLoading(true);
    setErrorReason(null);
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8000);

    try {
      const res = await fetch(`${API_BASE_URL}/evaluation`, {
        signal: controller.signal,
      });
      if (!res.ok) {
        setReport(null);
        setErrorReason('unreachable');
      } else {
        const data = (await res.json()) as EvaluationReport;
        setReport(data);
      }
    } catch {
      setReport(null);
      setErrorReason(timedOut ? 'slow' : 'unreachable');
    } finally {
      window.clearTimeout(timeoutId);
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvaluation();
  }, [loadEvaluation]);

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-display text-ink">How we tested</h1>
          <p className="mt-2 max-w-[62ch] type-body text-muted">
            Real test results from running <code className="font-bold">backend/tests/cases.csv</code>{' '}
            directly against the deterministic safety rules engine. No invented numbers.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadEvaluation()}
          disabled={isLoading}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{isLoading ? 'Running tests...' : 'Run tests again'}</span>
        </button>
      </div>

      {/* Live results or unreachable grey notice */}
      {isLoading && !report ? (
        <section className="rounded-[28px] border border-unknown-fg/25 bg-unknown-bg p-6 text-unknown-fg">
          <p className="type-body font-bold">Running evaluation cases against the safety engine...</p>
        </section>
      ) : errorReason || !report ? (
        <section
          role="alert"
          className="flex items-start gap-3 rounded-[28px] border border-unknown-fg/30 bg-unknown-bg p-6 text-unknown-fg"
        >
          <HelpCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <h2 className="type-heading text-current">
              {errorReason === 'slow'
                ? 'The connection is slow right now'
                : 'We could not load live test results'}
            </h2>
            <p className="max-w-[60ch] type-body text-ink">
              {errorReason === 'slow'
                ? 'The safety server took too long to respond. Wait a moment and tap "Run tests again".'
                : 'The safety service could not be reached right now. Check your internet connection or try again in a moment.'}
            </p>
          </div>
        </section>
      ) : (
        <>
          {/* Summary metrics */}
          <section aria-labelledby="metrics-heading" className="space-y-4">
            <h2 id="metrics-heading" className="type-heading text-ink">
              Measured summary ({report.passed_cases} of {report.total_cases} passed)
            </h2>

            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-[28px] border border-border-subtle bg-card p-5">
                <dt className="type-caption font-bold text-muted">Total cases</dt>
                <dd className="mt-1 type-display text-ink">{report.total_cases}</dd>
              </div>

              <div className="rounded-[28px] border border-border-subtle bg-card p-5">
                <dt className="type-caption font-bold text-muted">Red alert precision</dt>
                <dd className="mt-1 type-display text-ink">
                  {(report.red_precision * 100).toFixed(1)}%
                </dd>
              </div>

              <div className="rounded-[28px] border border-border-subtle bg-card p-5">
                <dt className="type-caption font-bold text-muted">Red alert recall</dt>
                <dd className="mt-1 type-display text-ink">
                  {(report.red_recall * 100).toFixed(1)}%
                </dd>
              </div>

              <div
                className={`rounded-[28px] border p-5 ${
                  report.false_greens === 0
                    ? 'border-safe-fg/30 bg-safe-bg text-safe-fg'
                    : 'border-danger-fg/35 bg-danger-bg text-danger-fg'
                }`}
              >
                <dt className="type-caption font-bold">False greens (target 0)</dt>
                <dd className="mt-1 type-display text-current">{report.false_greens}</dd>
              </div>

              <div className="rounded-[28px] border border-unknown-fg/25 bg-unknown-bg p-5 text-unknown-fg">
                <dt className="type-caption font-bold">Unknown handled as grey</dt>
                <dd className="mt-1 type-display text-current">
                  {report.unknown_grey_passed} / {report.unknown_grey_total}
                </dd>
              </div>

              <div className="rounded-[28px] border border-border-subtle bg-card p-5">
                <dt className="type-caption font-bold text-muted">Average response time</dt>
                <dd className="mt-1 type-display text-ink">
                  {report.avg_response_ms.toFixed(2)} ms
                </dd>
              </div>
            </dl>
          </section>

          {/* Per-case table */}
          <section aria-labelledby="cases-table-heading" className="space-y-4">
            <h2 id="cases-table-heading" className="type-heading text-ink">
              Every test case
            </h2>

            <div className="overflow-x-auto rounded-[28px] border border-border-subtle bg-card">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-border-subtle bg-subtle type-caption font-bold text-ink">
                    <th scope="col" className="px-4 py-3.5">ID</th>
                    <th scope="col" className="px-4 py-3.5">Medicines</th>
                    <th scope="col" className="px-4 py-3.5">Allergies</th>
                    <th scope="col" className="px-4 py-3.5">Expected</th>
                    <th scope="col" className="px-4 py-3.5">Actual</th>
                    <th scope="col" className="px-4 py-3.5">Result</th>
                    <th scope="col" className="px-4 py-3.5">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle type-caption">
                  {report.cases.map((item) => (
                    <tr key={item.id} className="align-top">
                      <td className="px-4 py-3.5 font-bold text-ink whitespace-nowrap">
                        {item.id}
                      </td>
                      <td className="px-4 py-3.5 text-ink">
                        {item.medicines.length > 0 ? item.medicines.join(', ') : '(empty)'}
                      </td>
                      <td className="px-4 py-3.5 text-muted">
                        {item.allergies.length > 0 ? item.allergies.join(', ') : 'None'}
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusChip status={item.expected_status} />
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusChip status={item.actual_status} />
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        {item.passed ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-safe-bg px-2.5 py-0.5 font-bold text-safe-fg">
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Pass</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2.5 py-0.5 font-bold text-danger-fg">
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Fail</span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-muted">{item.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* Assumptions and limitations */}
      <section
        id="limitations"
        aria-labelledby="limitations-heading"
        className="scroll-mt-24 rounded-[28px] border border-border-subtle bg-subtle p-6 sm:p-8 space-y-6"
      >
        <div className="space-y-2">
          <h2 id="limitations-heading" className="type-heading text-ink">
            Assumptions and limitations
          </h2>
          <p className="max-w-[64ch] type-body text-ink">
            Information only. Not medical advice. Paracetamol is a tool to help families,
            doctors, and pharmacists stay organized; it is never a substitute for professional
            medical care. Never start, stop, or change a prescribed medicine without speaking to
            your doctor.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <article className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-2">
            <h3 className="type-caption font-bold text-primary">What is built</h3>
            <ul className="space-y-2 type-caption text-ink">
              <li>
                • Fixed-rule medicine safety checks (<code className="font-bold">POST /check</code>)
                for clashes, duplicate ingredients, allergy groups, example contraindications,
                food/alcohol cautions, and generic-alternative notes. Unknown medicines and
                unreachable checks stay grey, never green.
              </li>
              <li>
                • Daily dose schedule with morning-to-night view, Undo, missed-dose caregiver view,
                printable one-page doctor summary, 7-day adherence report, CSV export, and{' '}
                <code className="font-bold">.ics</code> calendar export.
              </li>
              <li>
                • Email/password accounts (patient, caregiver, doctor, and manually assigned admin),
                first sign-in consent, family invite codes, selective sharing, JSON data export,
                data deletion, and doctor appointment booking with weekly hours.
              </li>
              <li>
                • Prescription photo, PDF, and pasted-text extraction with mandatory field-by-field
                confirmation before saving, front-page health information chat with fixed
                warning-sign rules, browser reminders while the app is open, and a local offline
                snapshot of today&apos;s schedule and emergency card.
              </li>
              <li>
                • Vitals log with trend charts (no interpretation), medicine inventory with refill
                thresholds and plain outbound pharmacy links, insurance policy (last 4 characters
                only) and claim tracker with official scheme links, high-contrast mode, family
                sharing flags for vitals and
                alerts, and a 6-guide health education hub in English, Hindi, and Marathi.
              </li>
            </ul>
          </article>

          <article className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-2">
            <h3 className="type-caption font-bold text-primary">What is demo data</h3>
            <ul className="space-y-2 type-caption text-ink">
              <li>
                • Guest Demo uses a fictional Pune family (Sunita/Aaji, Rohan, and Aarav) with
                sample medicines, sample allergies, and seeded 7-day dose logs stored only in your
                browser.
              </li>
              <li>
                • Sample prescription images used during testing are made-up examples, never real
                patient prescriptions.
              </li>
              <li>
                • The Emergency health card in Guest Demo is marked{' '}
                <strong className="font-bold">Demo data</strong> on screen and on printouts so it
                is never mistaken for a real clinical record.
              </li>
            </ul>
          </article>

          <article className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-2">
            <h3 className="type-caption font-bold text-primary">What is unverified</h3>
            <ul className="space-y-2 type-caption text-ink">
              <li>
                • Every row in our current CSV safety tables (brands, interactions, allergy groups,
                contraindications, food/alcohol cautions, and generic notes) is marked{' '}
                <code className="font-bold">verified = false</code> with empty source links until a
                qualified reviewer checks and cites each rule.
              </li>
              <li>
                • Hindi, Marathi, and other regional safety warning translations are marked{' '}
                <strong className="font-bold">Draft translation, not yet reviewed</strong>, and all
                6 guides in the Health education hub are flagged{' '}
                <strong className="font-bold">Needs review</strong>.
              </li>
              <li>
                • AI-generated prescription reads, &ldquo;About this medicine&rdquo; cards, and
                front-page chat answers can misread text or miss details. They never decide safety
                warnings and always require human checking.
              </li>
              <li>
                • Doctor accounts approved by an admin reflect manual registration review by the
                app operator, not an automated government registry check.
              </li>
            </ul>
          </article>

          <article className="rounded-[20px] border border-border-subtle bg-card p-5 space-y-2">
            <h3 className="type-caption font-bold text-primary">What is planned (not built yet)</h3>
            <ul className="space-y-2 type-caption text-ink">
              <li>
                • Clinically reviewed, cited Indian brand and drug interaction tables replacing the
                current seed rows.
              </li>
              <li>
                • Digital medical records storage (uploading past lab reports and prescriptions)
                and lab report explainer.
              </li>
              <li>
                • Background push notifications when the browser is completely closed or on iPhone
                background mode (currently browser reminders only fire while the app is open; use{' '}
                <code className="font-bold">.ics</code> calendar alarms for phone alerts).
              </li>
              <li>
                • Automated deletion of the Supabase Auth login email itself (currently &ldquo;Delete
                my data&rdquo; removes all app table rows and signs you out; deleting the login
                entry requires the project administrator).
              </li>
            </ul>
          </article>
        </div>
      </section>
    </div>
  );
}
