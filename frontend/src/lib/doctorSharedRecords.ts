import { supabase } from './supabase';
import { isSessionExpiredError, toPlainServiceError, withTimeout } from './plainErrors';
import type {
  AllowedReportMime,
  ConditionSource,
  ReportType,
} from './medicalReportsApi';

export interface DoctorShareRequestGate {
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  expires_at: string;
  share_profile: boolean;
}

export interface DoctorSharedReport {
  id: string;
  title: string;
  reportType: ReportType;
  reportDate: string; // YYYY-MM-DD
  filePath: string;
  fileMime: AllowedReportMime;
  fileSize: number;
  summary: string | null;
  isDemo?: boolean;
}

export interface DoctorSharedCondition {
  id: string;
  name: string;
  status: 'confirmed' | 'resolved';
  isCritical: boolean;
  source: ConditionSource;
  reportId: string | null;
  reportTitle: string | null;
  reportDate: string | null;
  confirmedAt: string | null;
}

export interface RawDoctorConditionRow {
  id: string;
  name: string;
  status: string;
  is_critical: boolean;
  source: ConditionSource;
  report_id: string | null;
  confirmed_at: string | null;
  created_at?: string | null;
}

/**
 * Mirrors migration 019 RLS:
 * Confirmed/resolved health_conditions and shared medical_reports are only
 * accessible to a doctor when status === 'accepted', not expired, and share_profile === true.
 */
export function canDoctorViewSharedReportsAndConditions(
  req: DoctorShareRequestGate,
  nowMs: number = Date.now(),
): boolean {
  if (req.status !== 'accepted') return false;
  if (!req.share_profile) return false;
  const expiresMs = Date.parse(req.expires_at);
  if (Number.isNaN(expiresMs) || expiresMs <= nowMs) return false;
  return true;
}

/**
 * Pure mapper: keeps ONLY 'confirmed' and 'resolved' conditions (never 'suggested' or 'dismissed'),
 * attaches source report title and date, and sorts confirmed+critical first.
 */
export function mapDoctorSharedConditions(
  rows: readonly RawDoctorConditionRow[],
  reports: readonly Pick<DoctorSharedReport, 'id' | 'title' | 'reportDate'>[],
): DoctorSharedCondition[] {
  const reportById = new Map<string, { title: string; reportDate: string }>();
  for (const rep of reports) {
    reportById.set(rep.id, { title: rep.title, reportDate: rep.reportDate });
  }

  const mapped: DoctorSharedCondition[] = [];
  for (const row of rows) {
    if (row.status !== 'confirmed' && row.status !== 'resolved') continue;
    const cleanName = String(row.name || '').trim();
    if (!cleanName) continue;
    const linked = row.report_id ? reportById.get(row.report_id) : undefined;
    const fallbackDate = row.confirmed_at
      ? String(row.confirmed_at).slice(0, 10)
      : row.created_at
        ? String(row.created_at).slice(0, 10)
        : null;

    mapped.push({
      id: row.id,
      name: cleanName,
      status: row.status,
      isCritical: Boolean(row.is_critical),
      source: row.source,
      reportId: row.report_id,
      reportTitle: linked?.title ?? null,
      reportDate: linked?.reportDate ?? fallbackDate,
      confirmedAt: row.confirmed_at,
    });
  }

  return mapped.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
    if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export interface FetchDoctorSharedRecordsResult {
  allowed: boolean;
  conditions: DoctorSharedCondition[];
  reports: DoctorSharedReport[];
  error?: string;
  sessionExpired?: boolean;
}

export async function fetchDoctorSharedRecords(
  patientUserId: string,
  req: DoctorShareRequestGate,
): Promise<FetchDoctorSharedRecordsResult> {
  if (!canDoctorViewSharedReportsAndConditions(req)) {
    return { allowed: false, conditions: [], reports: [] };
  }

  if (!supabase) {
    return {
      allowed: true,
      conditions: [],
      reports: [],
      error: 'Database is not configured.',
    };
  }

  try {
    const [condRes, repRes] = await withTimeout(
      Promise.all([
        supabase
          .from('health_conditions')
          .select('id, name, status, is_critical, source, report_id, confirmed_at, created_at')
          .eq('user_id', patientUserId)
          .is('family_member_id', null)
          .in('status', ['confirmed', 'resolved'])
          .order('created_at', { ascending: false }),
        supabase
          .from('medical_reports')
          .select('id, title, report_type, report_date, file_path, file_mime, file_size, summary')
          .eq('user_id', patientUserId)
          .is('family_member_id', null)
          .order('report_date', { ascending: false })
          .limit(50),
      ]),
      12000,
    );

    const anyErr = condRes.error || repRes.error;
    if (anyErr) {
      return {
        allowed: true,
        conditions: [],
        reports: [],
        error: toPlainServiceError(anyErr, 'database'),
        sessionExpired: isSessionExpiredError(anyErr),
      };
    }

    const reports: DoctorSharedReport[] = (repRes.data ?? []).map((row) => ({
      id: String(row.id),
      title: String(row.title || 'Medical report'),
      reportType: row.report_type as ReportType,
      reportDate: String(row.report_date || ''),
      filePath: String(row.file_path || ''),
      fileMime: row.file_mime as AllowedReportMime,
      fileSize: Number(row.file_size || 0),
      summary: typeof row.summary === 'string' ? row.summary : null,
    }));

    const conditions = mapDoctorSharedConditions(
      (condRes.data ?? []) as RawDoctorConditionRow[],
      reports,
    );

    return {
      allowed: true,
      conditions,
      reports,
    };
  } catch (err) {
    return {
      allowed: true,
      conditions: [],
      reports: [],
      error: toPlainServiceError(err, 'database'),
    };
  }
}
