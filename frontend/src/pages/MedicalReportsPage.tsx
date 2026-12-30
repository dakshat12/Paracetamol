import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  FileImage,
  FileText,
  Filter,
  FolderHeart,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import { ReportAnalysisReviewPanel } from '../components/reports/ReportAnalysisReviewPanel';
import { getTranslation } from '../i18n';
import { toLocalDateKey } from '../lib/historyStats';
import {
  REPORT_TYPES,
  countConfirmedConditionsForReport,
  createReportSignedUrl,
  deleteMedicalReport,
  formatFileSize,
  isReportStuckInProcessing,
  listAccessibleReportPeople,
  listMedicalReports,
  runAndPersistReportAnalysis,
  uploadMedicalReport,
  validateReportFile,
  type AccessiblePersonOption,
  type AllowedReportMime,
  type AnalysisStatus,
  type FileValidationErrorCode,
  type MedicalReportRow,
  type ReportType,
} from '../lib/medicalReportsApi';
import { notifyHealthConditionsChanged } from '../lib/confirmedHealthProfile';
import {
  cancelQueuedOfflineReport,
  enqueueOfflineReport,
  listQueuedOfflineReports,
  processOfflineReportQueue,
  type QueuedReportUpload,
} from '../lib/offlineReportQueue';

interface ValidatedSelection {
  file: File;
  mime: AllowedReportMime;
  extension: 'pdf' | 'jpg' | 'png';
}

function formatReadableDate(dateKey: string): string {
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

function statusBadgeClasses(status: AnalysisStatus): string {
  if (status === 'done') return 'bg-safe-bg text-safe-fg border-safe-fg/25';
  if (status === 'failed') return 'bg-danger-bg text-danger-fg border-danger-fg/25';
  if (status === 'processing') return 'bg-caution-bg text-caution-fg border-caution-fg/25';
  return 'bg-unknown-bg text-unknown-fg border-unknown-fg/25';
}

function sanitizeDownloadName(title: string, mime: AllowedReportMime): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'medical-report';
  const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
  return `${slug}.${ext}`;
}

export function MedicalReportsPage() {
  const { user, session, handleSessionExpired } = useAuth();
  const { language, announce } = useAppSettings();
  const t = getTranslation(language);
  const tr = t.medicalReports;
  const ta = tr.analysis;
  const tq = tr.offlineQueue;

  const todayDateKey = useMemo(() => toLocalDateKey(new Date()), []);

  // Data state
  const [reports, setReports] = useState<MedicalReportRow[]>([]);
  const [people, setPeople] = useState<AccessiblePersonOption[]>([
    { id: null, label: tr.selfOption, isSelf: true },
  ]);
  const [loading, setLoading] = useState<boolean>(Boolean(user));
  const [loadError, setLoadError] = useState<string | null>(null);

  // Upload form state
  const [title, setTitle] = useState('');
  const [reportType, setReportType] = useState<ReportType>('blood_test');
  const [reportDate, setReportDate] = useState(todayDateKey);
  const [selectedPersonId, setSelectedPersonId] = useState<string>(''); // '' = self
  const [validatedFile, setValidatedFile] = useState<ValidatedSelection | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [aiConsentAccepted, setAiConsentAccepted] = useState(false);
  const [analyzingIds, setAnalyzingIds] = useState<Set<string>>(() => new Set());
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const aiConsentRef = useRef<HTMLInputElement | null>(null);

  // Filter state
  const [filterType, setFilterType] = useState<string>('all');
  const [filterPerson, setFilterPerson] = useState<string>('all');
  const [filterFromDate, setFilterFromDate] = useState<string>('');
  const [filterToDate, setFilterToDate] = useState<string>('');

  // Action state
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Offline upload queue state (IndexedDB)
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [queuedReports, setQueuedReports] = useState<QueuedReportUpload[]>([]);
  const [isProcessingQueue, setIsProcessingQueue] = useState<boolean>(false);
  const processingQueueRef = useRef<boolean>(false);

  // Delete confirmation dialog state
  const [deleteTarget, setDeleteTarget] = useState<MedicalReportRow | null>(null);
  const [deleteConfirmedCount, setDeleteConfirmedCount] = useState<number>(0);
  const [keepConfirmedConditions, setKeepConfirmedConditions] = useState<boolean>(true);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);

  const mapValidationError = useCallback(
    (code: FileValidationErrorCode): string => {
      if (code === 'empty') return tr.validationFileEmpty;
      if (code === 'too_large') return tr.validationFileTooLarge;
      return tr.validationFileInvalidType;
    },
    [tr.validationFileEmpty, tr.validationFileTooLarge, tr.validationFileInvalidType],
  );

  const loadVaultData = useCallback(async () => {
    if (!user) {
      setReports([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);

    const [reportsRes, peopleRes] = await Promise.all([
      listMedicalReports(user.id),
      listAccessibleReportPeople(user.id, tr.selfOption),
    ]);

    if (reportsRes.sessionExpired || peopleRes.sessionExpired) {
      void handleSessionExpired();
    }

    if (peopleRes.data) {
      setPeople(peopleRes.data);
    }

    if (!reportsRes.ok) {
      setLoadError(reportsRes.error || tr.failedAnalysisNote);
      setReports([]);
    } else {
      setReports(reportsRes.data ?? []);
    }

    setLoading(false);
  }, [user, tr.selfOption, tr.failedAnalysisNote, handleSessionExpired]);

  useEffect(() => {
    void loadVaultData();
  }, [loadVaultData]);

  const loadQueuedUploads = useCallback(async () => {
    if (!user) {
      setQueuedReports([]);
      return;
    }
    const items = await listQueuedOfflineReports(user.id);
    setQueuedReports(items);
  }, [user]);

  const runQueueProcessing = useCallback(
    async (onlyClientId?: string) => {
      if (!user || processingQueueRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      processingQueueRef.current = true;
      setIsProcessingQueue(true);

      try {
        const res = await processOfflineReportQueue({
          userId: user.id,
          accessToken: session?.access_token ?? null,
          onlyClientId,
          onQueueChanged: (remaining) => setQueuedReports(remaining),
          onReportCreated: (created) => {
            setReports((prev) => {
              const withoutDup = prev.filter((item) => item.id !== created.id);
              return [created, ...withoutDup].sort((a, b) =>
                b.report_date.localeCompare(a.report_date),
              );
            });
          },
          onReportUpdated: (updated) => {
            setReports((prev) =>
              prev.map((item) => (item.id === updated.id ? updated : item)),
            );
            if (updated.analysis_status === 'done') {
              setExpandedReportId(updated.id);
            }
          },
        });

        if (res.sessionExpired) {
          void handleSessionExpired();
          return;
        }

        if (res.uploadedReports.length > 0) {
          const msg = tq.syncedNotice(res.uploadedReports.length);
          setActionNotice(msg);
          announce(msg);
        }
      } finally {
        processingQueueRef.current = false;
        setIsProcessingQueue(false);
      }
    },
    [user, session?.access_token, handleSessionExpired, tq, announce],
  );

  // Load IndexedDB queue on mount / user change, and process if already online
  useEffect(() => {
    if (!user) {
      setQueuedReports([]);
      return;
    }
    void (async () => {
      const items = await listQueuedOfflineReports(user.id);
      setQueuedReports(items);
      if (
        items.some((item) => item.status === 'queued') &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void runQueueProcessing();
      }
    })();
  }, [user, runQueueProcessing]);

  // Listen for browser online/offline transitions and flush queue on reconnect
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void runQueueProcessing();
    };
    const handleOffline = () => {
      setIsOnline(false);
      void loadQueuedUploads();
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [runQueueProcessing, loadQueuedUploads]);

  const handleCancelQueuedUpload = async (clientId: string) => {
    if (!user) return;
    await cancelQueuedOfflineReport(clientId);
    const remaining = await listQueuedOfflineReports(user.id);
    setQueuedReports(remaining);
    setActionNotice(tq.cancelledNotice);
    announce(tq.cancelledNotice);
  };

  // Keep self option label synced with active UI language
  useEffect(() => {
    setPeople((prev) =>
      prev.map((p) => (p.isSelf ? { ...p, label: tr.selfOption } : p)),
    );
  }, [tr.selfOption]);

  // Accessible Escape-key handling + focus management for delete dialog
  useEffect(() => {
    if (!deleteTarget) return;
    cancelDeleteBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isDeleting) {
        setDeleteTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, isDeleting]);

  const personLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of people) {
      if (p.id) map.set(p.id, p.label);
    }
    return map;
  }, [people]);

  const resolvePersonLabel = useCallback(
    (familyMemberId: string | null): string => {
      if (!familyMemberId) return tr.selfOption;
      return personLabelById.get(familyMemberId) ?? tr.selfOption;
    },
    [personLabelById, tr.selfOption],
  );

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    setUploadSuccess(null);

    const file = event.target.files?.[0] ?? null;
    if (!file) {
      setValidatedFile(null);
      return;
    }

    const validation = await validateReportFile(file);
    if (!validation.ok) {
      setValidatedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploadError(mapValidationError(validation.code));
      return;
    }

    setValidatedFile({
      file,
      mime: validation.mime,
      extension: validation.extension,
    });
  };

  const runAnalysisForReport = useCallback(
    async (report: MedicalReportRow, uploadedFile?: File) => {
      if (!user || !session?.access_token) return;

      setActionError(null);
      setAnalyzingIds((prev) => new Set(prev).add(report.id));
      setReports((prev) =>
        prev.map((r) =>
          r.id === report.id
            ? { ...r, analysis_status: 'processing', analysis_error: null }
            : r,
        ),
      );

      const res = await runAndPersistReportAnalysis({
        report,
        userId: user.id,
        accessToken: session.access_token,
        file: uploadedFile,
      });

      setAnalyzingIds((prev) => {
        const next = new Set(prev);
        next.delete(report.id);
        return next;
      });

      if (res.sessionExpired) {
        void handleSessionExpired();
      }

      if (res.data) {
        const updated = res.data;
        setReports((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
        if (updated.analysis_status === 'done') {
          setExpandedReportId(updated.id);
        }
      } else if (!res.ok) {
        setReports((prev) =>
          prev.map((r) =>
            r.id === report.id
              ? {
                  ...r,
                  analysis_status: 'failed',
                  analysis_error: res.error || tr.failedAnalysisNote,
                }
              : r,
          ),
        );
      }

      if (!res.ok && res.error) {
        setActionError(res.error);
      }
    },
    [user, session?.access_token, handleSessionExpired, tr.failedAnalysisNote],
  );

  const handleAnalyzeClick = (report: MedicalReportRow) => {
    if (!aiConsentAccepted) {
      setActionError(ta.aiConsentRequired);
      aiConsentRef.current?.focus();
      return;
    }
    void runAnalysisForReport(report);
  };

  const handleUploadSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!user || isUploading) return;

    setUploadError(null);
    setUploadSuccess(null);
    setActionError(null);

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setUploadError(tr.validationTitleRequired);
      return;
    }
    if (!reportDate) {
      setUploadError(tr.validationDateRequired);
      return;
    }
    if (!validatedFile) {
      setUploadError(tr.validationFileRequired);
      return;
    }

    // Re-verify magic bytes + size right before upload
    const recheck = await validateReportFile(validatedFile.file);
    if (!recheck.ok) {
      setValidatedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploadError(mapValidationError(recheck.code));
      return;
    }

    const fileForAnalysis = validatedFile.file;

    // Offline path: store in IndexedDB (never localStorage) and process on reconnect
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsUploading(true);
      try {
        await enqueueOfflineReport({
          userId: user.id,
          familyMemberId: selectedPersonId || null,
          title: trimmedTitle,
          reportType,
          reportDate,
          file: fileForAnalysis,
          verifiedMime: recheck.mime,
          extension: recheck.extension,
          aiConsentAccepted,
        });
        const nextQueue = await listQueuedOfflineReports(user.id);
        setQueuedReports(nextQueue);
        setTitle('');
        setReportType('blood_test');
        setReportDate(todayDateKey);
        setSelectedPersonId('');
        setValidatedFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
        setUploadSuccess(tq.queuedSuccess);
        announce(tq.queuedSuccess);
      } catch {
        setUploadError(tq.queueStorageError);
      } finally {
        setIsUploading(false);
      }
      return;
    }

    setIsUploading(true);
    const res = await uploadMedicalReport({
      userId: user.id,
      familyMemberId: selectedPersonId || null,
      title: trimmedTitle,
      reportType,
      reportDate,
      file: fileForAnalysis,
      verifiedMime: recheck.mime,
      extension: recheck.extension,
    });
    setIsUploading(false);

    if (res.sessionExpired) {
      void handleSessionExpired();
    }

    if (!res.ok || !res.data) {
      setUploadError(res.error || tr.failedAnalysisNote);
      return;
    }

    const createdReport = res.data;
    setReports((prev) =>
      [createdReport, ...prev].sort((a, b) =>
        b.report_date.localeCompare(a.report_date),
      ),
    );
    setTitle('');
    setReportType('blood_test');
    setReportDate(todayDateKey);
    setSelectedPersonId('');
    setValidatedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setUploadSuccess(tr.uploadSuccess);
    announce(tr.uploadSuccess);

    if (aiConsentAccepted && session?.access_token) {
      void runAnalysisForReport(createdReport, fileForAnalysis);
    }
  };

  const handleOpenReport = async (report: MedicalReportRow, download: boolean) => {
    setActionError(null);
    setOpeningId(`${report.id}:${download ? 'dl' : 'view'}`);

    const res = await createReportSignedUrl(
      report.file_path,
      download ? sanitizeDownloadName(report.title, report.file_mime) : undefined,
    );
    setOpeningId(null);

    if (res.sessionExpired) {
      void handleSessionExpired();
    }

    if (!res.ok || !res.data) {
      setActionError(res.error || tr.failedAnalysisNote);
      return;
    }

    if (download) {
      const link = document.createElement('a');
      link.href = res.data;
      link.rel = 'noopener noreferrer';
      link.download = sanitizeDownloadName(report.title, report.file_mime);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } else {
      window.open(res.data, '_blank', 'noopener,noreferrer');
    }
  };

  const handleRequestDelete = async (report: MedicalReportRow) => {
    if (!user) return;
    setActionError(null);
    setActionNotice(null);
    setKeepConfirmedConditions(true);
    setDeleteTarget(report);
    const confirmedCount = await countConfirmedConditionsForReport(user.id, report.id);
    setDeleteConfirmedCount(confirmedCount);
  };

  const handleConfirmDelete = async () => {
    if (!user || !deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setActionError(null);

    const res = await deleteMedicalReport({
      userId: user.id,
      reportId: deleteTarget.id,
      filePath: deleteTarget.file_path,
      keepConfirmedConditions,
    });
    setIsDeleting(false);

    if (res.sessionExpired) {
      void handleSessionExpired();
    }

    if (!res.ok) {
      setActionError(res.error || tr.failedAnalysisNote);
      return;
    }

    setReports((prev) => prev.filter((item) => item.id !== deleteTarget.id));
    notifyHealthConditionsChanged();
    setDeleteTarget(null);
    setActionNotice(tr.deleteDialog.deletedSuccess);
    announce(tr.deleteDialog.deletedSuccess);
  };

  const filteredReports = useMemo(() => {
    return reports.filter((item) => {
      if (filterType !== 'all' && item.report_type !== filterType) return false;
      if (filterPerson === 'self' && item.family_member_id !== null) return false;
      if (
        filterPerson !== 'all' &&
        filterPerson !== 'self' &&
        item.family_member_id !== filterPerson
      ) {
        return false;
      }
      if (filterFromDate && item.report_date < filterFromDate) return false;
      if (filterToDate && item.report_date > filterToDate) return false;
      return true;
    });
  }, [reports, filterType, filterPerson, filterFromDate, filterToDate]);

  const hasActiveFilters =
    filterType !== 'all' ||
    filterPerson !== 'all' ||
    Boolean(filterFromDate) ||
    Boolean(filterToDate);

  const clearFilters = () => {
    setFilterType('all');
    setFilterPerson('all');
    setFilterFromDate('');
    setFilterToDate('');
  };

  const headerSummary: HeaderSummaryItem[] = user
    ? [
        { label: `${reports.length} ${tr.listHeading.toLowerCase()}` },
        {
          label: `${people.length} ${tr.filterPersonLabel.toLowerCase()}`,
        },
      ]
    : [];

  return (
    <div className="space-y-8">
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="space-y-2">
          <h1 className="type-display text-ink">{tr.pageTitle}</h1>
          <p className="max-w-[60ch] type-body text-muted">{tr.pageSubtitle}</p>
        </div>
      </PageHeaderBand>

      {!user ? (
        <section
          aria-labelledby="vault-signin-heading"
          className="glass-card space-y-4 p-6 sm:p-8"
        >
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-[16px] bg-subtle text-primary">
            <Lock className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 id="vault-signin-heading" className="type-heading text-ink">
            {tr.signInRequiredTitle}
          </h2>
          <p className="max-w-[58ch] type-body text-muted">{tr.signInRequiredBody}</p>
          <Link
            to="/auth"
            className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
          >
            {tr.signInButton}
          </Link>
        </section>
      ) : (
        <>
          {/* Upload form */}
          <section
            aria-labelledby="upload-report-heading"
            className="glass-card space-y-5 p-6 sm:p-8"
          >
            <div className="flex items-center gap-2.5">
              <FolderHeart className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
              <h2 id="upload-report-heading" className="type-heading text-ink">
                {tr.uploadHeading}
              </h2>
            </div>

            <div
              role="note"
              className="flex items-start gap-3 rounded-[18px] border border-border-subtle bg-subtle p-4"
            >
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <p className="type-caption text-ink">{tr.consentNote}</p>
            </div>

            {!isOnline && (
              <div
                role="status"
                className="flex items-start gap-3 rounded-[18px] border border-caution-fg/35 bg-caution-bg p-4 text-caution-fg"
              >
                <WifiOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <p className="type-caption font-bold">{tq.offlineFormNotice}</p>
              </div>
            )}

            <form onSubmit={handleUploadSubmit} className="space-y-5" noValidate>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="report-title-input"
                    className="block type-caption font-bold text-ink"
                  >
                    {tr.titleLabel}
                  </label>
                  <input
                    id="report-title-input"
                    type="text"
                    required
                    maxLength={200}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={tr.titlePlaceholder}
                    className="mt-1.5 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-4 type-body text-ink focus:border-primary focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="report-type-select"
                    className="block type-caption font-bold text-ink"
                  >
                    {tr.reportTypeLabel}
                  </label>
                  <select
                    id="report-type-select"
                    value={reportType}
                    onChange={(e) => setReportType(e.target.value as ReportType)}
                    className="mt-1.5 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-4 type-body text-ink focus:border-primary focus:outline-none"
                  >
                    {REPORT_TYPES.map((rt) => (
                      <option key={rt} value={rt}>
                        {tr.types[rt]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="report-date-input"
                    className="block type-caption font-bold text-ink"
                  >
                    {tr.reportDateLabel}
                  </label>
                  <input
                    id="report-date-input"
                    type="date"
                    required
                    max={todayDateKey}
                    value={reportDate}
                    onChange={(e) => setReportDate(e.target.value)}
                    className="mt-1.5 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-4 type-body text-ink focus:border-primary focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="report-person-select"
                    className="block type-caption font-bold text-ink"
                  >
                    {tr.personLabel}
                  </label>
                  <select
                    id="report-person-select"
                    value={selectedPersonId}
                    onChange={(e) => setSelectedPersonId(e.target.value)}
                    className="mt-1.5 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-4 type-body text-ink focus:border-primary focus:outline-none"
                  >
                    {people.map((person) => (
                      <option key={person.id ?? 'self'} value={person.id ?? ''}>
                        {person.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <span className="block type-caption font-bold text-ink">{tr.fileLabel}</span>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <label
                      htmlFor="report-file-input"
                      className="inline-flex min-h-[48px] cursor-pointer items-center gap-2 rounded-[14px] border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle focus-within:ring-2 focus-within:ring-primary"
                    >
                      <Upload className="h-4 w-4 text-primary" aria-hidden="true" />
                      <span>
                        {validatedFile ? tr.fileChangeButton : tr.fileChooseButton}
                      </span>
                    </label>
                    <input
                      ref={fileInputRef}
                      id="report-file-input"
                      type="file"
                      accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
                      onChange={handleFileChange}
                      className="sr-only"
                    />
                    {validatedFile && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-safe-bg px-3 py-1.5 type-caption font-bold text-safe-fg">
                        {validatedFile.mime === 'application/pdf' ? (
                          <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <FileImage className="h-4 w-4 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {validatedFile.extension.toUpperCase()} ·{' '}
                          {formatFileSize(validatedFile.file.size)}
                        </span>
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 type-caption text-muted">{tr.fileHint}</p>
                </div>
              </div>

              <div className="space-y-3 rounded-[18px] border border-border-subtle bg-canvas p-4">
                <p className="type-caption text-muted">{ta.aiPrivacyNote}</p>
                <label className="inline-flex min-h-[44px] cursor-pointer items-start gap-2.5">
                  <input
                    ref={aiConsentRef}
                    type="checkbox"
                    checked={aiConsentAccepted}
                    onChange={(e) => {
                      setAiConsentAccepted(e.target.checked);
                      if (e.target.checked) setActionError(null);
                    }}
                    className="mt-1 h-4 w-4 accent-primary"
                  />
                  <span className="type-caption font-bold text-ink">{ta.aiConsentLabel}</span>
                </label>
              </div>

              {uploadError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-[16px] border border-danger-fg/30 bg-danger-bg px-4 py-3 type-caption font-bold text-danger-fg"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{uploadError}</span>
                </div>
              )}

              {uploadSuccess && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-[16px] border border-safe-fg/30 bg-safe-bg px-4 py-3 type-caption font-bold text-safe-fg"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{uploadSuccess}</span>
                </div>
              )}

              <div>
                <button
                  type="submit"
                  disabled={isUploading}
                  className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-55"
                >
                  {isUploading ? (
                    <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-5 w-5" aria-hidden="true" />
                  )}
                  <span>
                    {isUploading
                      ? tr.uploadingButton
                      : isOnline
                        ? tr.uploadButton
                        : tq.queueButton}
                  </span>
                </button>
              </div>
            </form>
          </section>

          {/* Queued offline uploads (IndexedDB) */}
          {queuedReports.length > 0 && (
            <section
              aria-labelledby="queued-uploads-heading"
              className="glass-card space-y-4 border-caution-fg/35 bg-caution-bg/35 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <WifiOff className="h-5 w-5 text-caution-fg" aria-hidden="true" />
                  <h2 id="queued-uploads-heading" className="type-heading text-ink">
                    {tq.heading} ({queuedReports.length})
                  </h2>
                </div>
                {isOnline && (
                  <button
                    type="button"
                    disabled={isProcessingQueue}
                    onClick={() => void runQueueProcessing()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover disabled:opacity-55"
                  >
                    {isProcessingQueue ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>{tq.uploadNowButton}</span>
                  </button>
                )}
              </div>

              <p className="type-caption text-muted">{tq.subtitle}</p>

              <ul className="space-y-3">
                {queuedReports.map((item) => {
                  const isUploadingItem = item.status === 'uploading';
                  const isFailedItem = item.status === 'failed';
                  return (
                    <li
                      key={item.clientId}
                      className="rounded-[18px] border border-border-subtle bg-card p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={[
                                'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[12px] font-bold',
                                isFailedItem
                                  ? 'border-danger-fg/30 bg-danger-bg text-danger-fg'
                                  : 'border-caution-fg/35 bg-caution-bg text-caution-fg',
                              ].join(' ')}
                            >
                              {isUploadingItem ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>
                                {isUploadingItem
                                  ? tq.statusUploading
                                  : isFailedItem
                                    ? tq.statusFailed
                                    : tq.statusQueued}
                              </span>
                            </span>
                            <span className="rounded-full bg-subtle px-2.5 py-0.5 text-[12px] font-bold text-accent-text">
                              {tr.types[item.reportType]}
                            </span>
                            <span className="rounded-full border border-border-subtle bg-canvas px-2.5 py-0.5 text-[12px] font-bold text-ink">
                              {resolvePersonLabel(item.familyMemberId)}
                            </span>
                          </div>
                          <p className="type-body font-bold text-ink break-words">{item.title}</p>
                          <p className="type-caption text-muted">
                            {formatReadableDate(item.reportDate)} ·{' '}
                            {item.fileExtension.toUpperCase()} · {formatFileSize(item.fileSize)} ·{' '}
                            {item.aiConsentAccepted
                              ? tq.willAnalyzeNote
                              : tq.noAnalysisNote}
                          </p>
                          {item.lastError && (
                            <p className="type-caption font-bold text-danger-fg">
                              {item.lastError}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {isOnline && isFailedItem && (
                            <button
                              type="button"
                              disabled={isProcessingQueue}
                              onClick={() => void runQueueProcessing(item.clientId)}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-3.5 type-caption font-bold text-on-primary hover:bg-primary-hover disabled:opacity-55"
                            >
                              <RefreshCw className="h-4 w-4" aria-hidden="true" />
                              <span>{tq.retryItemButton}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isUploadingItem}
                            onClick={() => void handleCancelQueuedUpload(item.clientId)}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg/60 px-3.5 type-caption font-bold text-danger-fg hover:bg-danger-bg disabled:opacity-55"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                            <span>{tq.cancelItemButton}</span>
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Filters */}
          <section
            aria-labelledby="filter-reports-heading"
            className="glass-card space-y-4 p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Filter className="h-5 w-5 text-primary" aria-hidden="true" />
                <h2 id="filter-reports-heading" className="type-heading text-ink">
                  {tr.filtersHeading}
                </h2>
              </div>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>{tr.clearFiltersButton}</span>
                </button>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label
                  htmlFor="filter-type-select"
                  className="block type-caption font-bold text-muted"
                >
                  {tr.filterTypeLabel}
                </label>
                <select
                  id="filter-type-select"
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-3 type-caption font-bold text-ink"
                >
                  <option value="all">{tr.filterAllTypes}</option>
                  {REPORT_TYPES.map((rt) => (
                    <option key={rt} value={rt}>
                      {tr.types[rt]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="filter-person-select"
                  className="block type-caption font-bold text-muted"
                >
                  {tr.filterPersonLabel}
                </label>
                <select
                  id="filter-person-select"
                  value={filterPerson}
                  onChange={(e) => setFilterPerson(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-3 type-caption font-bold text-ink"
                >
                  <option value="all">{tr.filterAllPeople}</option>
                  {people.map((person) => (
                    <option key={person.id ?? 'self'} value={person.id ?? 'self'}>
                      {person.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="filter-from-date"
                  className="block type-caption font-bold text-muted"
                >
                  {tr.filterFromDateLabel}
                </label>
                <input
                  id="filter-from-date"
                  type="date"
                  max={todayDateKey}
                  value={filterFromDate}
                  onChange={(e) => setFilterFromDate(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-3 type-caption font-bold text-ink"
                />
              </div>

              <div>
                <label
                  htmlFor="filter-to-date"
                  className="block type-caption font-bold text-muted"
                >
                  {tr.filterToDateLabel}
                </label>
                <input
                  id="filter-to-date"
                  type="date"
                  max={todayDateKey}
                  value={filterToDate}
                  onChange={(e) => setFilterToDate(e.target.value)}
                  className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-canvas px-3 type-caption font-bold text-ink"
                />
              </div>
            </div>
          </section>

          {/* Saved reports list */}
          <section aria-labelledby="saved-reports-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="saved-reports-heading" className="type-heading text-ink">
                {tr.listHeading} ({filteredReports.length})
              </h2>
              <button
                type="button"
                onClick={() => void loadVaultData()}
                disabled={loading}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-55"
              >
                <RefreshCw
                  className={`h-4 w-4 text-primary ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{tr.refreshButton}</span>
              </button>
            </div>

            {actionError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-[16px] border border-danger-fg/30 bg-danger-bg px-4 py-3 type-caption font-bold text-danger-fg"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionError}</span>
              </div>
            )}

            {actionNotice && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-[16px] border border-safe-fg/30 bg-safe-bg px-4 py-3 type-caption font-bold text-safe-fg"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionNotice}</span>
              </div>
            )}

            {loading ? (
              <div
                role="status"
                className="glass-card flex items-center gap-3 p-6 type-body text-muted"
              >
                <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
                <span>{tr.loadingMessage}</span>
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="glass-card space-y-3 border-danger-fg/30 bg-danger-bg/40 p-6"
              >
                <p className="type-body font-bold text-danger-fg">{loadError}</p>
                <button
                  type="button"
                  onClick={() => void loadVaultData()}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>{tr.refreshButton}</span>
                </button>
              </div>
            ) : reports.length === 0 ? (
              <div className="glass-card space-y-2 p-6 sm:p-8">
                <h3 className="type-heading text-ink">{tr.emptyTitle}</h3>
                <p className="max-w-[58ch] type-body text-muted">{tr.emptyBody}</p>
              </div>
            ) : filteredReports.length === 0 ? (
              <div className="glass-card space-y-3 p-6 sm:p-8">
                <h3 className="type-heading text-ink">{tr.emptyFilteredTitle}</h3>
                <p className="max-w-[58ch] type-body text-muted">{tr.emptyFilteredBody}</p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex min-h-[48px] items-center gap-2 rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-ink hover:bg-subtle"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>{tr.clearFiltersButton}</span>
                </button>
              </div>
            ) : (
              <ul className="space-y-4">
                {filteredReports.map((report) => {
                  const isPdf = report.file_mime === 'application/pdf';
                  const isViewing = openingId === `${report.id}:view`;
                  const isDownloading = openingId === `${report.id}:dl`;
                  const isAnalyzingNow = analyzingIds.has(report.id);
                  const isStuck = isReportStuckInProcessing(report, analyzingIds);
                  const canAnalyzeOrRetry =
                    !isAnalyzingNow &&
                    (report.analysis_status === 'pending' ||
                      report.analysis_status === 'failed' ||
                      isStuck);
                  const isExpanded = expandedReportId === report.id;

                  return (
                    <li
                      key={report.id}
                      className="glass-card space-y-4 p-5 sm:p-6"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-3 py-1 text-[12px] font-bold text-accent-text">
                              {isPdf ? (
                                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>{tr.types[report.report_type]}</span>
                            </span>

                            <span className="inline-flex items-center rounded-full border border-border-subtle bg-canvas px-3 py-1 text-[12px] font-bold text-ink">
                              {resolvePersonLabel(report.family_member_id)}
                            </span>

                            <span
                              className={[
                                'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[12px] font-bold',
                                statusBadgeClasses(report.analysis_status),
                              ].join(' ')}
                            >
                              {isAnalyzingNow ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>
                                {isAnalyzingNow
                                  ? ta.analyzingLabel
                                  : tr.statuses[report.analysis_status]}
                              </span>
                            </span>
                          </div>

                          <h3 className="type-heading text-ink break-words">{report.title}</h3>
                          <p className="type-caption text-muted">
                            {formatReadableDate(report.report_date)} ·{' '}
                            {isPdf ? 'PDF' : report.file_mime === 'image/png' ? 'PNG' : 'JPG'} ·{' '}
                            {formatFileSize(report.file_size)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {canAnalyzeOrRetry && (
                            <button
                              type="button"
                              onClick={() => handleAnalyzeClick(report)}
                              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                            >
                              <Sparkles className="h-4 w-4" aria-hidden="true" />
                              <span>
                                {report.analysis_status === 'pending'
                                  ? ta.analyzeButton
                                  : ta.retryButton}
                              </span>
                            </button>
                          )}

                          {report.analysis_status === 'done' && (
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedReportId((prev) =>
                                  prev === report.id ? null : report.id,
                                )
                              }
                              className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-primary/40 bg-subtle px-4 type-caption font-bold text-accent-text hover:bg-card"
                            >
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-4 w-4" aria-hidden="true" />
                              )}
                              <span>{isExpanded ? ta.hideReviewButton : ta.reviewButton}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isViewing || isDownloading}
                            onClick={() => void handleOpenReport(report, false)}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-55"
                          >
                            {isViewing ? (
                              <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
                            ) : (
                              <ExternalLink className="h-4 w-4 text-primary" aria-hidden="true" />
                            )}
                            <span>{isViewing ? tr.openingFile : tr.viewButton}</span>
                          </button>

                          <button
                            type="button"
                            disabled={isViewing || isDownloading}
                            onClick={() => void handleOpenReport(report, true)}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-55"
                          >
                            {isDownloading ? (
                              <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
                            ) : (
                              <Download className="h-4 w-4 text-primary" aria-hidden="true" />
                            )}
                            <span>{isDownloading ? tr.openingFile : tr.downloadButton}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleRequestDelete(report)}
                            className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-danger-fg/30 bg-danger-bg/60 px-4 type-caption font-bold text-danger-fg hover:bg-danger-bg"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                            <span>{tr.deleteButton}</span>
                          </button>
                        </div>
                      </div>

                      {isStuck && (
                        <p className="type-caption font-bold text-caution-fg">{ta.stuckNotice}</p>
                      )}

                      {report.summary ? (
                        <div className="rounded-[16px] border border-border-subtle bg-canvas p-4">
                          <p className="text-[12px] font-bold uppercase tracking-wide text-muted">
                            {tr.summaryLabel}
                          </p>
                          <p className="mt-1 type-body text-ink">{report.summary}</p>
                        </div>
                      ) : report.analysis_status === 'failed' ? (
                        <p className="type-caption font-bold text-danger-fg">
                          {report.analysis_error || tr.failedAnalysisNote}
                        </p>
                      ) : (
                        <p className="type-caption text-muted">{tr.pendingAnalysisNote}</p>
                      )}

                      {report.analysis_status === 'done' && isExpanded && user && (
                        <ReportAnalysisReviewPanel
                          report={report}
                          userId={user.id}
                          onSessionExpired={() => void handleSessionExpired()}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}

      {/* Accessible delete confirmation dialog */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-xs"
          role="presentation"
          onClick={() => {
            if (!isDeleting) setDeleteTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-report-dialog-title"
            aria-describedby="delete-report-dialog-desc"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg space-y-5 rounded-[28px] border border-border-subtle bg-card p-6 shadow-xl"
          >
            <div className="space-y-1.5">
              <h2 id="delete-report-dialog-title" className="type-heading text-ink">
                {tr.deleteDialog.title}
              </h2>
              <p id="delete-report-dialog-desc" className="type-body text-muted">
                {tr.deleteDialog.description}
              </p>
              <p className="type-caption font-bold text-ink">{deleteTarget.title}</p>
            </div>

            <fieldset className="space-y-3">
              <legend className="sr-only">{tr.deleteDialog.title}</legend>

              <label className="flex cursor-pointer items-start gap-3 rounded-[16px] border border-border-subtle bg-canvas p-3.5 hover:bg-subtle">
                <input
                  type="radio"
                  name="delete-conditions-choice"
                  checked={keepConfirmedConditions}
                  onChange={() => setKeepConfirmedConditions(true)}
                  className="mt-1 h-4 w-4 accent-primary"
                />
                <span className="space-y-0.5">
                  <span className="block type-caption font-bold text-ink">
                    {tr.deleteDialog.keepConditionsOption}
                    {deleteConfirmedCount > 0 ? ` (${deleteConfirmedCount})` : ''}
                  </span>
                  <span className="block type-caption text-muted">
                    {tr.deleteDialog.keepConditionsHint}
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-3 rounded-[16px] border border-border-subtle bg-canvas p-3.5 hover:bg-subtle">
                <input
                  type="radio"
                  name="delete-conditions-choice"
                  checked={!keepConfirmedConditions}
                  onChange={() => setKeepConfirmedConditions(false)}
                  className="mt-1 h-4 w-4 accent-primary"
                />
                <span className="space-y-0.5">
                  <span className="block type-caption font-bold text-ink">
                    {tr.deleteDialog.deleteConditionsOption}
                  </span>
                  <span className="block type-caption text-muted">
                    {tr.deleteDialog.deleteConditionsHint}
                  </span>
                </span>
              </label>
            </fieldset>

            <div className="flex flex-wrap justify-end gap-3 pt-1">
              <button
                ref={cancelDeleteBtnRef}
                type="button"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-55"
              >
                {tr.deleteDialog.cancelButton}
              </button>

              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-full bg-danger-fg px-5 type-caption font-bold text-on-primary hover:opacity-95 disabled:opacity-55"
              >
                {isDeleting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {isDeleting ? tr.deleteDialog.deletingButton : tr.deleteDialog.confirmButton}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
