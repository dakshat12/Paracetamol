import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useAppSettings } from '../../context/AppSettingsContext';
import { getTranslation } from '../../i18n';
import {
  addManualHealthCondition,
  extractConditionEvidenceMap,
  listReportConditions,
  listReportFindings,
  updateHealthCondition,
  type FindingFlag,
  type HealthConditionRow,
  type MedicalReportRow,
  type ReportFindingRow,
} from '../../lib/medicalReportsApi';
import { notifyHealthConditionsChanged } from '../../lib/confirmedHealthProfile';

interface ReportAnalysisReviewPanelProps {
  report: MedicalReportRow;
  userId: string;
  onSessionExpired: () => void;
}

interface SuggestedDraft {
  name: string;
  isCritical: boolean;
}

function flagBadgeClasses(flag: FindingFlag): string {
  if (flag === 'critical') return 'bg-danger-bg text-danger-fg border-danger-fg/35';
  if (flag === 'high' || flag === 'low') {
    return 'bg-caution-bg text-caution-fg border-caution-fg/35';
  }
  if (flag === 'normal') return 'bg-safe-bg text-safe-fg border-safe-fg/30';
  return 'bg-unknown-bg text-unknown-fg border-unknown-fg/25';
}

export function ReportAnalysisReviewPanel({
  report,
  userId,
  onSessionExpired,
}: ReportAnalysisReviewPanelProps) {
  const { language, announce } = useAppSettings();
  const t = getTranslation(language);
  const ta = t.medicalReports.analysis;

  const [findings, setFindings] = useState<ReportFindingRow[]>([]);
  const [conditions, setConditions] = useState<HealthConditionRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, SuggestedDraft>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Manual condition form
  const [manualName, setManualName] = useState('');
  const [manualCritical, setManualCritical] = useState(false);
  const [addingManual, setAddingManual] = useState(false);

  const evidenceMap = useMemo(
    () => extractConditionEvidenceMap(report.raw_extraction),
    [report.raw_extraction],
  );

  const loadDetails = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);

    const [findRes, condRes] = await Promise.all([
      listReportFindings(report.id),
      listReportConditions(userId, report.id),
    ]);

    if (findRes.sessionExpired || condRes.sessionExpired) {
      onSessionExpired();
    }

    if (!findRes.ok || !condRes.ok) {
      setErrorMsg(findRes.error || condRes.error || t.medicalReports.failedAnalysisNote);
    } else {
      setFindings(findRes.data ?? []);
      const loadedConditions = condRes.data ?? [];
      setConditions(loadedConditions);
      const nextDrafts: Record<string, SuggestedDraft> = {};
      for (const c of loadedConditions) {
        if (c.status === 'suggested') {
          nextDrafts[c.id] = { name: c.name, isCritical: false };
        }
      }
      setDrafts(nextDrafts);
    }

    setLoading(false);
  }, [report.id, userId, onSessionExpired, t.medicalReports.failedAnalysisNote]);

  useEffect(() => {
    void loadDetails();
  }, [loadDetails]);

  const suggestedConditions = useMemo(
    () => conditions.filter((c) => c.status === 'suggested'),
    [conditions],
  );

  const confirmedConditions = useMemo(
    () => conditions.filter((c) => c.status === 'confirmed'),
    [conditions],
  );

  const updateDraft = (id: string, patch: Partial<SuggestedDraft>) => {
    setDrafts((prev) => {
      const cur = prev[id] ?? { name: '', isCritical: false };
      return { ...prev, [id]: { ...cur, ...patch } };
    });
  };

  const handleConfirmSuggested = async (cond: HealthConditionRow) => {
    const draft = drafts[cond.id] ?? { name: cond.name, isCritical: false };
    const cleanName = draft.name.trim();
    if (!cleanName) {
      setErrorMsg(ta.conditionNameRequired);
      return;
    }

    setBusyId(cond.id);
    setErrorMsg(null);
    setNoticeMsg(null);

    const res = await updateHealthCondition({
      userId,
      conditionId: cond.id,
      name: cleanName,
      status: 'confirmed',
      isCritical: draft.isCritical,
      confirmedAt: new Date().toISOString(),
    });
    setBusyId(null);

    if (res.sessionExpired) onSessionExpired();
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || t.medicalReports.failedAnalysisNote);
      return;
    }

    setConditions((prev) => prev.map((c) => (c.id === cond.id ? res.data! : c)));
    notifyHealthConditionsChanged();
    setNoticeMsg(ta.confirmedSuccess);
    announce(ta.confirmedSuccess);
  };

  const handleDismissSuggested = async (cond: HealthConditionRow) => {
    setBusyId(cond.id);
    setErrorMsg(null);
    setNoticeMsg(null);

    const res = await updateHealthCondition({
      userId,
      conditionId: cond.id,
      status: 'dismissed',
      isCritical: false,
      confirmedAt: null,
    });
    setBusyId(null);

    if (res.sessionExpired) onSessionExpired();
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || t.medicalReports.failedAnalysisNote);
      return;
    }

    setConditions((prev) => prev.map((c) => (c.id === cond.id ? res.data! : c)));
    setNoticeMsg(ta.dismissedSuccess);
    announce(ta.dismissedSuccess);
  };

  const handleToggleConfirmedCritical = async (cond: HealthConditionRow) => {
    setBusyId(cond.id);
    setErrorMsg(null);
    setNoticeMsg(null);

    const res = await updateHealthCondition({
      userId,
      conditionId: cond.id,
      isCritical: !cond.is_critical,
    });
    setBusyId(null);

    if (res.sessionExpired) onSessionExpired();
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || t.medicalReports.failedAnalysisNote);
      return;
    }

    setConditions((prev) => prev.map((c) => (c.id === cond.id ? res.data! : c)));
    notifyHealthConditionsChanged();
    setNoticeMsg(ta.savedSuccess);
    announce(ta.savedSuccess);
  };

  const handleAddManual = async (event: FormEvent) => {
    event.preventDefault();
    const clean = manualName.trim();
    if (!clean) {
      setErrorMsg(ta.conditionNameRequired);
      return;
    }

    setAddingManual(true);
    setErrorMsg(null);
    setNoticeMsg(null);

    const res = await addManualHealthCondition({
      userId,
      familyMemberId: report.family_member_id,
      reportId: report.id,
      name: clean,
      isCritical: manualCritical,
    });
    setAddingManual(false);

    if (res.sessionExpired) onSessionExpired();
    if (res.duplicate) {
      setErrorMsg(ta.duplicateConditionError);
      return;
    }
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || t.medicalReports.failedAnalysisNote);
      return;
    }

    setConditions((prev) => [...prev, res.data!]);
    notifyHealthConditionsChanged();
    setManualName('');
    setManualCritical(false);
    setNoticeMsg(ta.addedSuccess);
    announce(ta.addedSuccess);
  };

  return (
    <div className="space-y-5 border-t border-border-subtle pt-5">
      {/* Safety-critical medical disclaimer */}
      <div
        role="note"
        className="flex items-start gap-3 rounded-[16px] border border-caution-fg/35 bg-caution-bg p-4"
      >
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-caution-fg" aria-hidden="true" />
        <p className="type-caption font-bold text-caution-fg">{ta.disclaimer}</p>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[14px] border border-danger-fg/30 bg-danger-bg px-4 py-3 type-caption font-bold text-danger-fg"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-[14px] border border-safe-fg/30 bg-safe-bg px-4 py-3 type-caption font-bold text-safe-fg"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{noticeMsg}</span>
        </div>
      )}

      {loading ? (
        <div role="status" className="flex items-center gap-2.5 type-caption text-muted">
          <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
          <span>{ta.loadingDetails}</span>
        </div>
      ) : (
        <>
          {/* Extracted findings */}
          <div className="space-y-2.5">
            <h4 className="type-body font-bold text-ink">{ta.findingsHeading}</h4>
            {findings.length === 0 ? (
              <p className="type-caption text-muted">{ta.noFindings}</p>
            ) : (
              <div className="overflow-x-auto rounded-[16px] border border-border-subtle bg-canvas">
                <table className="w-full text-left type-caption">
                  <thead>
                    <tr className="border-b border-border-subtle text-muted">
                      <th scope="col" className="px-3.5 py-2.5 font-bold">
                        {ta.colTest}
                      </th>
                      <th scope="col" className="px-3.5 py-2.5 font-bold">
                        {ta.colValue}
                      </th>
                      <th scope="col" className="px-3.5 py-2.5 font-bold">
                        {ta.colRange}
                      </th>
                      <th scope="col" className="px-3.5 py-2.5 font-bold">
                        {ta.colFlag}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {findings.map((finding) => (
                      <tr key={finding.id} className="border-b border-border-subtle/60 last:border-0">
                        <th scope="row" className="px-3.5 py-2.5 font-bold text-ink">
                          {finding.name}
                        </th>
                        <td className="px-3.5 py-2.5 text-ink">
                          {[finding.value, finding.unit].filter(Boolean).join(' ') || '—'}
                        </td>
                        <td className="px-3.5 py-2.5 text-muted">
                          {finding.reference_range || '—'}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span
                            className={[
                              'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[12px] font-bold',
                              flagBadgeClasses(finding.flag),
                            ].join(' ')}
                          >
                            {ta.flags[finding.flag]}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Suggested conditions requiring user confirmation */}
          <div className="space-y-3">
            <div>
              <h4 className="type-body font-bold text-ink">{ta.suggestedHeading}</h4>
              <p className="mt-0.5 type-caption text-muted">{ta.suggestedHint}</p>
            </div>

            {suggestedConditions.length === 0 ? (
              <p className="rounded-[14px] border border-border-subtle bg-canvas px-4 py-3 type-caption text-muted">
                {ta.noSuggested}
              </p>
            ) : (
              <ul className="space-y-3">
                {suggestedConditions.map((cond) => {
                  const draft = drafts[cond.id] ?? { name: cond.name, isCritical: false };
                  const ev = evidenceMap.get(cond.name.trim().toLowerCase());
                  const isBusy = busyId === cond.id;

                  return (
                    <li
                      key={cond.id}
                      className="space-y-3 rounded-[18px] border border-caution-fg/30 bg-canvas p-4"
                    >
                      <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
                        <div>
                          <label
                            htmlFor={`cond-name-${cond.id}`}
                            className="block type-caption font-bold text-ink"
                          >
                            {ta.editNameLabel}
                          </label>
                          <input
                            id={`cond-name-${cond.id}`}
                            type="text"
                            maxLength={200}
                            value={draft.name}
                            onChange={(e) => updateDraft(cond.id, { name: e.target.value })}
                            className="mt-1 min-h-[48px] w-full rounded-[12px] border border-border-subtle bg-card px-3 type-body text-ink"
                          />
                        </div>

                        <label className="inline-flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-[12px] border border-border-subtle bg-card px-3.5">
                          <input
                            type="checkbox"
                            checked={draft.isCritical}
                            onChange={(e) =>
                              updateDraft(cond.id, { isCritical: e.target.checked })
                            }
                            className="h-4 w-4 accent-danger-fg"
                          />
                          <span className="type-caption font-bold text-ink">
                            {ta.markCriticalLabel}
                          </span>
                        </label>
                      </div>

                      {ev?.evidence && (
                        <p className="type-caption text-muted">
                          <strong className="text-ink">{ta.evidenceLabel}:</strong> {ev.evidence}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleConfirmSuggested(cond)}
                          className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover disabled:opacity-55"
                        >
                          {isBusy ? (
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Check className="h-4 w-4" aria-hidden="true" />
                          )}
                          <span>{ta.confirmButton}</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDismissSuggested(cond)}
                          className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-55"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                          <span>{ta.dismissButton}</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Confirmed conditions linked to this report */}
          {confirmedConditions.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="type-body font-bold text-ink">{ta.confirmedHeading}</h4>
              <ul className="space-y-2">
                {confirmedConditions.map((cond) => {
                  const isBusy = busyId === cond.id;
                  return (
                    <li
                      key={cond.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-border-subtle bg-canvas px-4 py-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="type-body font-bold text-ink">{cond.name}</span>
                        {cond.is_critical && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2.5 py-0.5 text-[12px] font-bold text-danger-fg">
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{ta.criticalBadge}</span>
                          </span>
                        )}
                        {cond.source === 'manual' && (
                          <span className="inline-flex items-center rounded-full bg-subtle px-2.5 py-0.5 text-[12px] font-bold text-accent-text">
                            {ta.manualBadge}
                          </span>
                        )}
                      </div>

                      <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 type-caption font-bold text-ink">
                        <input
                          type="checkbox"
                          disabled={isBusy}
                          checked={cond.is_critical}
                          onChange={() => void handleToggleConfirmedCritical(cond)}
                          className="h-4 w-4 accent-danger-fg"
                        />
                        <span>{ta.markCriticalLabel}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Manual add condition form */}
          <form
            onSubmit={handleAddManual}
            className="space-y-3 rounded-[18px] border border-border-subtle bg-canvas p-4"
            noValidate
          >
            <h4 className="type-caption font-bold text-ink">{ta.addManualHeading}</h4>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex-1">
                <label htmlFor={`manual-cond-${report.id}`} className="sr-only">
                  {ta.editNameLabel}
                </label>
                <input
                  id={`manual-cond-${report.id}`}
                  type="text"
                  maxLength={200}
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder={ta.addManualPlaceholder}
                  className="min-h-[48px] w-full rounded-[12px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                />
              </div>

              <label className="inline-flex min-h-[48px] cursor-pointer items-center gap-2 rounded-[12px] border border-border-subtle bg-card px-3.5 type-caption font-bold text-ink">
                <input
                  type="checkbox"
                  checked={manualCritical}
                  onChange={(e) => setManualCritical(e.target.checked)}
                  className="h-4 w-4 accent-danger-fg"
                />
                <span>{ta.markCriticalLabel}</span>
              </label>

              <button
                type="submit"
                disabled={addingManual}
                className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover disabled:opacity-55"
              >
                {addingManual ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Plus className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{ta.addManualButton}</span>
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
