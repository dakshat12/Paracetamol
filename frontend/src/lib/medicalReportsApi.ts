import { supabase } from './supabase';
import { API_BASE_URL } from './apiConfig';
import { isSessionExpiredError, toPlainServiceError, withTimeout } from './plainErrors';

export const MEDICAL_REPORTS_BUCKET = 'medical-reports';
export const REPORT_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const SIGNED_URL_TTL_SECONDS = 120; // Short-lived 2-minute signed URL

export type AllowedReportMime = 'application/pdf' | 'image/jpeg' | 'image/png';

export const REPORT_ALLOWED_MIME_TYPES: readonly AllowedReportMime[] = [
  'application/pdf',
  'image/jpeg',
  'image/png',
];

export type ReportType =
  | 'blood_test'
  | 'imaging'
  | 'discharge_summary'
  | 'prescription'
  | 'other';

export const REPORT_TYPES: readonly ReportType[] = [
  'blood_test',
  'imaging',
  'discharge_summary',
  'prescription',
  'other',
];

export type AnalysisStatus = 'pending' | 'processing' | 'done' | 'failed';
export type FindingFlag = 'normal' | 'low' | 'high' | 'critical' | 'unknown';
export type ConditionSource = 'report' | 'manual' | 'doctor';
export type ConditionStatus = 'suggested' | 'confirmed' | 'resolved' | 'dismissed';

export interface MedicalReportRow {
  id: string;
  user_id: string;
  family_member_id: string | null;
  title: string;
  report_type: ReportType;
  report_date: string; // YYYY-MM-DD
  file_path: string;
  file_mime: AllowedReportMime;
  file_size: number;
  analysis_status: AnalysisStatus;
  analysis_error: string | null;
  summary: string | null;
  raw_extraction: Record<string, unknown> | null;
  created_at: string;
}

export interface ReportFindingRow {
  id: string;
  report_id: string;
  name: string;
  value: string;
  unit: string;
  reference_range: string;
  flag: FindingFlag;
  created_at: string;
}

export interface HealthConditionRow {
  id: string;
  user_id: string;
  family_member_id: string | null;
  name: string;
  source: ConditionSource;
  report_id: string | null;
  status: ConditionStatus;
  is_critical: boolean;
  confirmed_at: string | null;
  created_at: string;
}

export interface AccessiblePersonOption {
  id: string | null; // null = self
  label: string;
  isSelf: boolean;
  age?: number;
}

export type FileValidationErrorCode = 'empty' | 'too_large' | 'invalid_type';

export type FileValidationResult =
  | {
      ok: true;
      mime: AllowedReportMime;
      extension: 'pdf' | 'jpg' | 'png';
    }
  | {
      ok: false;
      code: FileValidationErrorCode;
    };

/**
 * Inspect the file's real header magic bytes (not just file.type or extension).
 * Accepts only PDF (%PDF-), JPEG (FF D8 FF), and PNG (89 50 4E 47 0D 0A 1A 0A).
 */
export function detectReportMimeFromBytes(
  bytes: Uint8Array,
): { mime: AllowedReportMime; extension: 'pdf' | 'jpg' | 'png' } | null {
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  ) {
    return { mime: 'application/pdf', extension: 'pdf' };
  }

  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { mime: 'image/jpeg', extension: 'jpg' };
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', extension: 'png' };
  }

  return null;
}

export async function validateReportFile(file: File): Promise<FileValidationResult> {
  if (!file || file.size <= 0) {
    return { ok: false, code: 'empty' };
  }
  if (file.size > REPORT_MAX_FILE_BYTES) {
    return { ok: false, code: 'too_large' };
  }

  try {
    const headerBuffer = await file.slice(0, 8).arrayBuffer();
    const detected = detectReportMimeFromBytes(new Uint8Array(headerBuffer));
    if (!detected) {
      return { ok: false, code: 'invalid_type' };
    }
    return { ok: true, mime: detected.mime, extension: detected.extension };
  } catch {
    return { ok: false, code: 'invalid_type' };
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function generateSafeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  sessionExpired?: boolean;
}

export async function listAccessibleReportPeople(
  userId: string,
  selfLabel: string,
): Promise<ApiResult<AccessiblePersonOption[]>> {
  const selfOption: AccessiblePersonOption = {
    id: null,
    label: selfLabel,
    isSelf: true,
  };

  if (!supabase) {
    return { ok: true, data: [selfOption] };
  }

  try {
    const { data, error } = await withTimeout(
      supabase
        .from('child_profiles')
        .select('id, full_name, age')
        .eq('parent_user_id', userId)
        .order('created_at', { ascending: true }),
      10000,
    );

    if (error) {
      return {
        ok: false,
        data: [selfOption],
        error: toPlainServiceError(error, 'database'),
        sessionExpired: isSessionExpiredError(error),
      };
    }

    const childOptions: AccessiblePersonOption[] = (data ?? []).map((row) => ({
      id: String(row.id),
      label: String(row.full_name || 'Child'),
      isSelf: false,
      age: typeof row.age === 'number' ? row.age : undefined,
    }));

    return { ok: true, data: [selfOption, ...childOptions] };
  } catch (err) {
    return {
      ok: false,
      data: [selfOption],
      error: toPlainServiceError(err, 'database'),
    };
  }
}

export async function listMedicalReports(
  userId: string,
): Promise<ApiResult<MedicalReportRow[]>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  try {
    const { data, error } = await withTimeout(
      supabase
        .from('medical_reports')
        .select(
          'id, user_id, family_member_id, title, report_type, report_date, file_path, file_mime, file_size, analysis_status, analysis_error, summary, raw_extraction, created_at',
        )
        .eq('user_id', userId)
        .order('report_date', { ascending: false })
        .order('created_at', { ascending: false }),
      12000,
    );

    if (error) {
      return {
        ok: false,
        error: toPlainServiceError(error, 'database'),
        sessionExpired: isSessionExpiredError(error),
      };
    }

    return { ok: true, data: (data ?? []) as MedicalReportRow[] };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

export interface UploadMedicalReportParams {
  clientId?: string;
  userId: string;
  familyMemberId: string | null;
  title: string;
  reportType: ReportType;
  reportDate: string; // YYYY-MM-DD
  file: File;
  verifiedMime: AllowedReportMime;
  extension: 'pdf' | 'jpg' | 'png';
}

export async function uploadMedicalReportFileOnly(params: {
  userId: string;
  clientId: string;
  file: Blob;
  verifiedMime: AllowedReportMime;
  extension: 'pdf' | 'jpg' | 'png';
  upsert?: boolean;
}): Promise<ApiResult<string>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  const filePath = `${params.userId}/${params.clientId}.${params.extension}`;

  try {
    const { error: uploadError } = await withTimeout(
      supabase.storage.from(MEDICAL_REPORTS_BUCKET).upload(filePath, params.file, {
        contentType: params.verifiedMime,
        upsert: Boolean(params.upsert),
      }),
      30000,
    );

    if (uploadError) {
      return {
        ok: false,
        error: toPlainServiceError(uploadError, 'database'),
        sessionExpired: isSessionExpiredError(uploadError),
      };
    }

    return { ok: true, data: filePath };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

export async function insertMedicalReportRow(params: {
  clientId: string;
  userId: string;
  familyMemberId: string | null;
  title: string;
  reportType: ReportType;
  reportDate: string;
  filePath: string;
  verifiedMime: AllowedReportMime;
  fileSize: number;
}): Promise<ApiResult<MedicalReportRow>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  const client = supabase;
  const trimmedTitle = params.title.trim();

  try {
    const { data, error: insertError } = await withTimeout(
      client
        .from('medical_reports')
        .insert({
          id: params.clientId,
          user_id: params.userId,
          family_member_id: params.familyMemberId,
          title: trimmedTitle,
          report_type: params.reportType,
          report_date: params.reportDate,
          file_path: params.filePath,
          file_mime: params.verifiedMime,
          file_size: params.fileSize,
          analysis_status: 'pending',
        })
        .select(
          'id, user_id, family_member_id, title, report_type, report_date, file_path, file_mime, file_size, analysis_status, analysis_error, summary, raw_extraction, created_at',
        )
        .single(),
      12000,
    );

    if (insertError) {
      const code = String((insertError as { code?: string }).code ?? '');
      const msg = String(insertError.message ?? '').toLowerCase();
      // Idempotency: if a retry hits a duplicate primary key for the same clientId, load the existing row.
      if (code === '23505' || msg.includes('duplicate key')) {
        const { data: existing, error: fetchErr } = await withTimeout(
          client
            .from('medical_reports')
            .select(
              'id, user_id, family_member_id, title, report_type, report_date, file_path, file_mime, file_size, analysis_status, analysis_error, summary, raw_extraction, created_at',
            )
            .eq('id', params.clientId)
            .eq('user_id', params.userId)
            .maybeSingle(),
          10000,
        );
        if (!fetchErr && existing) {
          return { ok: true, data: existing as MedicalReportRow };
        }
      }

      return {
        ok: false,
        error: toPlainServiceError(insertError, 'database'),
        sessionExpired: isSessionExpiredError(insertError),
      };
    }

    if (!data) {
      return { ok: false, error: 'Insert failed' };
    }

    return { ok: true, data: data as MedicalReportRow };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

/**
 * Uploads the file to private storage under `{userId}/{uuid}.{ext}` and inserts
 * the `medical_reports` row with `analysis_status = 'pending'`.
 * If the database insert fails after storage upload succeeds, removes the orphaned file.
 */
export async function uploadMedicalReport(
  params: UploadMedicalReportParams,
): Promise<ApiResult<MedicalReportRow>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  const client = supabase;
  const reportId = params.clientId || generateSafeUuid();

  const uploadRes = await uploadMedicalReportFileOnly({
    userId: params.userId,
    clientId: reportId,
    file: params.file,
    verifiedMime: params.verifiedMime,
    extension: params.extension,
    upsert: Boolean(params.clientId),
  });

  if (!uploadRes.ok || !uploadRes.data) {
    return {
      ok: false,
      error: uploadRes.error,
      sessionExpired: uploadRes.sessionExpired,
    };
  }

  const filePath = uploadRes.data;
  const insertRes = await insertMedicalReportRow({
    clientId: reportId,
    userId: params.userId,
    familyMemberId: params.familyMemberId,
    title: params.title,
    reportType: params.reportType,
    reportDate: params.reportDate,
    filePath,
    verifiedMime: params.verifiedMime,
    fileSize: params.file.size,
  });

  if (!insertRes.ok || !insertRes.data) {
    // Best-effort cleanup of orphaned storage object for non-queued direct uploads
    if (!params.clientId) {
      try {
        await client.storage.from(MEDICAL_REPORTS_BUCKET).remove([filePath]);
      } catch {
        // Ignore secondary cleanup error
      }
    }
    return insertRes;
  }

  return insertRes;
}

/**
 * Generates a short-lived signed URL on demand (never stored).
 */
export async function createReportSignedUrl(
  filePath: string,
  downloadName?: string,
): Promise<ApiResult<string>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  try {
    const { data, error } = await withTimeout(
      supabase.storage
        .from(MEDICAL_REPORTS_BUCKET)
        .createSignedUrl(
          filePath,
          SIGNED_URL_TTL_SECONDS,
          downloadName ? { download: downloadName } : undefined,
        ),
      10000,
    );

    if (error || !data?.signedUrl) {
      return {
        ok: false,
        error: toPlainServiceError(error ?? new Error('Could not open file'), 'database'),
        sessionExpired: error ? isSessionExpiredError(error) : false,
      };
    }

    return { ok: true, data: data.signedUrl };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

export async function countConfirmedConditionsForReport(
  userId: string,
  reportId: string,
): Promise<number> {
  if (!supabase) return 0;
  try {
    const { count, error } = await withTimeout(
      supabase
        .from('health_conditions')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('report_id', reportId)
        .eq('source', 'report')
        .eq('status', 'confirmed'),
      8000,
    );
    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

export interface DeleteMedicalReportParams {
  userId: string;
  reportId: string;
  filePath: string;
  keepConfirmedConditions: boolean;
}

/**
 * Deletes a report safely:
 * 1. Handles report-linked health_conditions (either keeps confirmed ones by converting
 *    source to 'manual' and clearing report_id, or deletes all report-sourced conditions).
 * 2. Removes the private file from Storage.
 * 3. Deletes the `medical_reports` row (`report_findings` cascade via FK).
 */
export async function deleteMedicalReport(
  params: DeleteMedicalReportParams,
): Promise<ApiResult<null>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  const client = supabase;

  try {
    if (params.keepConfirmedConditions) {
      const { error: keepErr } = await withTimeout(
        client
          .from('health_conditions')
          .update({ source: 'manual', report_id: null })
          .eq('user_id', params.userId)
          .eq('report_id', params.reportId)
          .eq('source', 'report')
          .eq('status', 'confirmed'),
        10000,
      );
      if (keepErr) {
        return {
          ok: false,
          error: toPlainServiceError(keepErr, 'database'),
          sessionExpired: isSessionExpiredError(keepErr),
        };
      }

      const { error: dropUnconfirmedErr } = await withTimeout(
        client
          .from('health_conditions')
          .delete()
          .eq('user_id', params.userId)
          .eq('report_id', params.reportId)
          .eq('source', 'report')
          .neq('status', 'confirmed'),
        10000,
      );
      if (dropUnconfirmedErr) {
        return {
          ok: false,
          error: toPlainServiceError(dropUnconfirmedErr, 'database'),
          sessionExpired: isSessionExpiredError(dropUnconfirmedErr),
        };
      }
    } else {
      const { error: condErr } = await withTimeout(
        client
          .from('health_conditions')
          .delete()
          .eq('user_id', params.userId)
          .eq('report_id', params.reportId)
          .eq('source', 'report'),
        10000,
      );
      if (condErr) {
        return {
          ok: false,
          error: toPlainServiceError(condErr, 'database'),
          sessionExpired: isSessionExpiredError(condErr),
        };
      }
    }

    // Remove file from private bucket first
    const { error: storageErr } = await withTimeout(
      client.storage.from(MEDICAL_REPORTS_BUCKET).remove([params.filePath]),
      12000,
    );
    if (storageErr && !String(storageErr.message || '').toLowerCase().includes('not found')) {
      return {
        ok: false,
        error: toPlainServiceError(storageErr, 'database'),
        sessionExpired: isSessionExpiredError(storageErr),
      };
    }

    // Delete report row (report_findings cascade automatically)
    const { error: deleteErr } = await withTimeout(
      client
        .from('medical_reports')
        .delete()
        .eq('id', params.reportId)
        .eq('user_id', params.userId),
      12000,
    );

    if (deleteErr) {
      return {
        ok: false,
        error: toPlainServiceError(deleteErr, 'database'),
        sessionExpired: isSessionExpiredError(deleteErr),
      };
    }

    return { ok: true, data: null };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

// =====================================================================
// Phase 3: Report Analysis + Findings & Suggested Conditions
// =====================================================================

export const PROCESSING_STUCK_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes
export const SAFE_ANALYSIS_ERROR_MESSAGE =
  'We could not complete analysis right now. Please try again.';

export interface ExtractedFindingPayload {
  name: string;
  value: string;
  unit: string;
  reference_range: string;
  flag: FindingFlag;
}

export interface ExtractedConditionPayload {
  name: string;
  confidence: number;
  evidence: string;
}

export interface AnalyzeReportApiResponse {
  ok: boolean;
  error: string | null;
  unreadable: boolean;
  summary: string;
  findings: ExtractedFindingPayload[];
  suspected_conditions: ExtractedConditionPayload[];
}

export function isReportStuckInProcessing(
  report: MedicalReportRow,
  activeAnalyzingIds: ReadonlySet<string>,
  nowMs: number = Date.now(),
): boolean {
  if (report.analysis_status !== 'processing') return false;
  if (activeAnalyzingIds.has(report.id)) return false;
  const createdMs = Date.parse(report.created_at);
  if (Number.isNaN(createdMs)) return true;
  return nowMs - createdMs >= PROCESSING_STUCK_TIMEOUT_MS;
}

export function extractConditionEvidenceMap(
  rawExtraction: Record<string, unknown> | null,
): Map<string, { evidence: string; confidence: number }> {
  const map = new Map<string, { evidence: string; confidence: number }>();
  if (!rawExtraction || !Array.isArray(rawExtraction.suspected_conditions)) {
    return map;
  }
  for (const item of rawExtraction.suspected_conditions) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim().toLowerCase() : '';
    if (!name) continue;
    const evidence = typeof rec.evidence === 'string' ? rec.evidence.trim() : '';
    const confidence =
      typeof rec.confidence === 'number' && !Number.isNaN(rec.confidence)
        ? Math.min(1, Math.max(0, rec.confidence))
        : 0;
    map.set(name, { evidence, confidence });
  }
  return map;
}

export async function analyzeReportViaBackend(
  file: File,
  accessToken: string,
): Promise<ApiResult<AnalyzeReportApiResponse>> {
  const formData = new FormData();
  formData.append('file', file);

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 50000);

  try {
    const response = await fetch(`${API_BASE_URL}/analyze-medical-report`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      body: formData,
      signal: controller.signal,
    });

    if (response.status === 401) {
      return {
        ok: false,
        error: 'Your sign-in session expired. Please sign in again.',
        sessionExpired: true,
      };
    }

    if (response.status === 429) {
      return {
        ok: false,
        error: 'Too many report analyses right now. Please wait a minute and try again.',
      };
    }

    if (!response.ok) {
      return { ok: false, error: SAFE_ANALYSIS_ERROR_MESSAGE };
    }

    const payload = (await response.json()) as AnalyzeReportApiResponse;
    if (!payload || typeof payload.ok !== 'boolean') {
      return { ok: false, error: SAFE_ANALYSIS_ERROR_MESSAGE };
    }
    if (!payload.ok) {
      return {
        ok: false,
        error: payload.error || SAFE_ANALYSIS_ERROR_MESSAGE,
      };
    }

    return { ok: true, data: payload };
  } catch {
    return { ok: false, error: SAFE_ANALYSIS_ERROR_MESSAGE };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function markReportFailed(
  userId: string,
  reportId: string,
  safeError: string,
): Promise<MedicalReportRow | null> {
  if (!supabase) return null;
  try {
    const { data } = await withTimeout(
      supabase
        .from('medical_reports')
        .update({
          analysis_status: 'failed',
          analysis_error: safeError,
        })
        .eq('id', reportId)
        .eq('user_id', userId)
        .select(
          'id, user_id, family_member_id, title, report_type, report_date, file_path, file_mime, file_size, analysis_status, analysis_error, summary, raw_extraction, created_at',
        )
        .single(),
      10000,
    );
    return (data as MedicalReportRow | null) ?? null;
  } catch {
    return null;
  }
}

export interface RunAnalysisParams {
  report: MedicalReportRow;
  userId: string;
  accessToken: string;
  file?: File;
}

/**
 * Sets analysis_status = 'processing', calls /analyze-medical-report with the user's Bearer JWT,
 * persists findings + non-duplicate suggested conditions (is_critical always false) + summary,
 * and marks the report 'done' (or 'failed' on any backend or DB persistence error).
 */
export async function runAndPersistReportAnalysis(
  params: RunAnalysisParams,
): Promise<ApiResult<MedicalReportRow>> {
  if (!supabase) {
    return { ok: false, error: 'Database is not configured.' };
  }

  const client = supabase;
  const { report, userId, accessToken } = params;

  // 1. Mark processing
  const { error: procErr } = await withTimeout(
    client
      .from('medical_reports')
      .update({ analysis_status: 'processing', analysis_error: null })
      .eq('id', report.id)
      .eq('user_id', userId),
    10000,
  );
  if (procErr) {
    return {
      ok: false,
      error: toPlainServiceError(procErr, 'database'),
      sessionExpired: isSessionExpiredError(procErr),
    };
  }

  // 2. Get file bytes (from uploaded File or private Storage download for Retry)
  let uploadFile: File | null = params.file ?? null;
  if (!uploadFile) {
    try {
      const { data: blob, error: dlErr } = await withTimeout(
        client.storage.from(MEDICAL_REPORTS_BUCKET).download(report.file_path),
        20000,
      );
      if (dlErr || !blob) {
        const failedRow = await markReportFailed(userId, report.id, SAFE_ANALYSIS_ERROR_MESSAGE);
        return {
          ok: false,
          data: failedRow ?? undefined,
          error: SAFE_ANALYSIS_ERROR_MESSAGE,
          sessionExpired: dlErr ? isSessionExpiredError(dlErr) : false,
        };
      }
      const ext =
        report.file_mime === 'application/pdf'
          ? 'pdf'
          : report.file_mime === 'image/png'
            ? 'png'
            : 'jpg';
      uploadFile = new File([blob], `report.${ext}`, { type: report.file_mime });
    } catch {
      const failedRow = await markReportFailed(userId, report.id, SAFE_ANALYSIS_ERROR_MESSAGE);
      return {
        ok: false,
        data: failedRow ?? undefined,
        error: SAFE_ANALYSIS_ERROR_MESSAGE,
      };
    }
  }

  // 3. Call backend analyzer
  const analysisRes = await analyzeReportViaBackend(uploadFile, accessToken);
  if (!analysisRes.ok || !analysisRes.data) {
    const safeMsg = analysisRes.error || SAFE_ANALYSIS_ERROR_MESSAGE;
    const failedRow = await markReportFailed(userId, report.id, safeMsg);
    return {
      ok: false,
      data: failedRow ?? undefined,
      error: safeMsg,
      sessionExpired: analysisRes.sessionExpired,
    };
  }

  const extracted = analysisRes.data;

  // 4. Persist findings, suggested conditions (deduplicated), and report summary/raw_extraction
  try {
    // Replace any prior findings for this report (idempotent on Retry)
    const { error: delFindErr } = await withTimeout(
      client.from('report_findings').delete().eq('report_id', report.id),
      10000,
    );
    if (delFindErr) throw delFindErr;

    if (extracted.findings.length > 0) {
      const findingsToInsert = extracted.findings.map((f) => ({
        report_id: report.id,
        name: f.name,
        value: f.value,
        unit: f.unit,
        reference_range: f.reference_range,
        flag: f.flag,
      }));
      const { error: insFindErr } = await withTimeout(
        client.from('report_findings').insert(findingsToInsert),
        12000,
      );
      if (insFindErr) throw insFindErr;
    }

    // Deduplicate suggested conditions against existing confirmed or suggested for the same person
    if (extracted.suspected_conditions.length > 0) {
      let existingQuery = client
        .from('health_conditions')
        .select('name')
        .eq('user_id', userId)
        .in('status', ['confirmed', 'suggested']);

      if (report.family_member_id === null) {
        existingQuery = existingQuery.is('family_member_id', null);
      } else {
        existingQuery = existingQuery.eq('family_member_id', report.family_member_id);
      }

      const { data: existingRows, error: existingErr } = await withTimeout(existingQuery, 10000);
      if (existingErr) throw existingErr;

      const existingNormalized = new Set<string>(
        (existingRows ?? [])
          .map((row) => String(row.name || '').trim().toLowerCase())
          .filter(Boolean),
      );

      const newConditions = extracted.suspected_conditions
        .filter((c) => {
          const norm = c.name.trim().toLowerCase();
          if (!norm || existingNormalized.has(norm)) return false;
          existingNormalized.add(norm);
          return true;
        })
        .map((c) => ({
          user_id: userId,
          family_member_id: report.family_member_id,
          name: c.name.trim(),
          source: 'report' as const,
          report_id: report.id,
          status: 'suggested' as const,
          is_critical: false, // Safety rule: only the user sets is_critical, never the AI
          confirmed_at: null,
        }));

      if (newConditions.length > 0) {
        const { error: insCondErr } = await withTimeout(
          client.from('health_conditions').insert(newConditions),
          12000,
        );
        if (insCondErr) throw insCondErr;
      }
    }

    const rawExtractionJson: Record<string, unknown> = {
      summary: extracted.summary,
      findings: extracted.findings,
      suspected_conditions: extracted.suspected_conditions,
    };

    const { data: updatedReport, error: updateErr } = await withTimeout(
      client
        .from('medical_reports')
        .update({
          analysis_status: 'done',
          analysis_error: null,
          summary: extracted.summary || null,
          raw_extraction: rawExtractionJson,
        })
        .eq('id', report.id)
        .eq('user_id', userId)
        .select(
          'id, user_id, family_member_id, title, report_type, report_date, file_path, file_mime, file_size, analysis_status, analysis_error, summary, raw_extraction, created_at',
        )
        .single(),
      12000,
    );

    if (updateErr || !updatedReport) throw updateErr ?? new Error('Update failed');

    return { ok: true, data: updatedReport as MedicalReportRow };
  } catch (err) {
    const failedRow = await markReportFailed(userId, report.id, SAFE_ANALYSIS_ERROR_MESSAGE);
    return {
      ok: false,
      data: failedRow ?? undefined,
      error: SAFE_ANALYSIS_ERROR_MESSAGE,
      sessionExpired: isSessionExpiredError(err),
    };
  }
}

export async function listReportFindings(
  reportId: string,
): Promise<ApiResult<ReportFindingRow[]>> {
  if (!supabase) return { ok: false, error: 'Database is not configured.' };
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('report_findings')
        .select('id, report_id, name, value, unit, reference_range, flag, created_at')
        .eq('report_id', reportId)
        .order('created_at', { ascending: true }),
      10000,
    );
    if (error) {
      return {
        ok: false,
        error: toPlainServiceError(error, 'database'),
        sessionExpired: isSessionExpiredError(error),
      };
    }
    return { ok: true, data: (data ?? []) as ReportFindingRow[] };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

export async function listReportConditions(
  userId: string,
  reportId: string,
): Promise<ApiResult<HealthConditionRow[]>> {
  if (!supabase) return { ok: false, error: 'Database is not configured.' };
  try {
    const { data, error } = await withTimeout(
      supabase
        .from('health_conditions')
        .select(
          'id, user_id, family_member_id, name, source, report_id, status, is_critical, confirmed_at, created_at',
        )
        .eq('user_id', userId)
        .eq('report_id', reportId)
        .order('created_at', { ascending: true }),
      10000,
    );
    if (error) {
      return {
        ok: false,
        error: toPlainServiceError(error, 'database'),
        sessionExpired: isSessionExpiredError(error),
      };
    }
    return { ok: true, data: (data ?? []) as HealthConditionRow[] };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

export interface UpdateConditionParams {
  userId: string;
  conditionId: string;
  name?: string;
  status?: ConditionStatus;
  isCritical?: boolean;
  confirmedAt?: string | null;
}

export async function updateHealthCondition(
  params: UpdateConditionParams,
): Promise<ApiResult<HealthConditionRow>> {
  if (!supabase) return { ok: false, error: 'Database is not configured.' };

  const patch: Record<string, unknown> = {};
  if (typeof params.name === 'string') patch.name = params.name.trim();
  if (params.status !== undefined) patch.status = params.status;
  if (typeof params.isCritical === 'boolean') patch.is_critical = params.isCritical;
  if (params.confirmedAt !== undefined) patch.confirmed_at = params.confirmedAt;

  try {
    const { data, error } = await withTimeout(
      supabase
        .from('health_conditions')
        .update(patch)
        .eq('id', params.conditionId)
        .eq('user_id', params.userId)
        .select(
          'id, user_id, family_member_id, name, source, report_id, status, is_critical, confirmed_at, created_at',
        )
        .single(),
      10000,
    );
    if (error || !data) {
      return {
        ok: false,
        error: toPlainServiceError(error ?? new Error('Update failed'), 'database'),
        sessionExpired: error ? isSessionExpiredError(error) : false,
      };
    }
    return { ok: true, data: data as HealthConditionRow };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}

export interface AddManualConditionParams {
  userId: string;
  familyMemberId: string | null;
  reportId: string | null;
  name: string;
  isCritical: boolean;
}

export async function addManualHealthCondition(
  params: AddManualConditionParams,
): Promise<ApiResult<HealthConditionRow> & { duplicate?: boolean }> {
  if (!supabase) return { ok: false, error: 'Database is not configured.' };
  const trimmed = params.name.trim();
  if (!trimmed) return { ok: false, error: 'Condition name is required.' };

  try {
    let dupQuery = supabase
      .from('health_conditions')
      .select('id, name')
      .eq('user_id', params.userId)
      .in('status', ['confirmed', 'suggested']);

    if (params.familyMemberId === null) {
      dupQuery = dupQuery.is('family_member_id', null);
    } else {
      dupQuery = dupQuery.eq('family_member_id', params.familyMemberId);
    }

    const { data: existing } = await withTimeout(dupQuery, 8000);
    const norm = trimmed.toLowerCase();
    if (
      (existing ?? []).some(
        (row) => String(row.name || '').trim().toLowerCase() === norm,
      )
    ) {
      return { ok: false, duplicate: true };
    }

    const { data, error } = await withTimeout(
      supabase
        .from('health_conditions')
        .insert({
          user_id: params.userId,
          family_member_id: params.familyMemberId,
          name: trimmed,
          source: 'manual',
          report_id: params.reportId,
          status: 'confirmed',
          is_critical: params.isCritical,
          confirmed_at: new Date().toISOString(),
        })
        .select(
          'id, user_id, family_member_id, name, source, report_id, status, is_critical, confirmed_at, created_at',
        )
        .single(),
      10000,
    );

    if (error || !data) {
      return {
        ok: false,
        error: toPlainServiceError(error ?? new Error('Insert failed'), 'database'),
        sessionExpired: error ? isSessionExpiredError(error) : false,
      };
    }

    return { ok: true, data: data as HealthConditionRow };
  } catch (err) {
    return { ok: false, error: toPlainServiceError(err, 'database') };
  }
}
