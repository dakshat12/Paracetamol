import { supabase } from './supabase';
import { isSessionExpiredError, toPlainServiceError, withTimeout } from './plainErrors';
import type {
  ConditionSource,
  FindingFlag,
  ReportType,
} from './medicalReportsApi';

export const HEALTH_CONDITIONS_CHANGED_EVENT = 'paracetamol:health-conditions-changed';

export function notifyHealthConditionsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(HEALTH_CONDITIONS_CHANGED_EVENT));
  }
}

export interface ConfirmedConditionItem {
  id: string;
  name: string;
  isCritical: boolean;
  source: ConditionSource | 'profile';
  reportId: string | null;
  reportTitle: string | null;
  reportDate: string | null;
  confirmedAt: string | null;
}

export interface RawConfirmedConditionInput {
  id: string;
  name: string;
  status: string;
  is_critical: boolean;
  source: ConditionSource;
  report_id: string | null;
  confirmed_at: string | null;
}

export interface ReportMetaLookup {
  title: string;
  report_date: string;
}

/**
 * Pure merge helper: keeps ONLY `status === 'confirmed'` rows from `health_conditions`
 * (never `suggested`, `dismissed`, or `resolved`) and merges them with manual
 * `patient_profiles.conditions`, de-duplicated by case-insensitive name.
 * Critical conditions sort first.
 */
export function mergeConfirmedConditions(
  conditionRows: readonly RawConfirmedConditionInput[],
  manualProfileConditions: readonly string[],
  reportLookup: ReadonlyMap<string, ReportMetaLookup> = new Map(),
): { detailed: ConfirmedConditionItem[]; names: string[] } {
  const byKey = new Map<string, ConfirmedConditionItem>();

  for (const row of conditionRows) {
    if (row.status !== 'confirmed') continue;
    const cleanName = String(row.name || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const reportMeta = row.report_id ? reportLookup.get(row.report_id) : undefined;

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        id: row.id,
        name: cleanName,
        isCritical: Boolean(row.is_critical),
        source: row.source,
        reportId: row.report_id,
        reportTitle: reportMeta?.title ?? null,
        reportDate: reportMeta?.report_date ?? null,
        confirmedAt: row.confirmed_at,
      });
    } else if (row.is_critical && !existing.isCritical) {
      byKey.set(key, { ...existing, isCritical: true });
    }
  }

  for (const rawName of manualProfileConditions) {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    if (byKey.has(key)) continue;
    byKey.set(key, {
      id: `profile-${key}`,
      name: cleanName,
      isCritical: false,
      source: 'profile',
      reportId: null,
      reportTitle: null,
      reportDate: null,
      confirmedAt: null,
    });
  }

  const detailed = Array.from(byKey.values()).sort((a, b) => {
    if (a.isCritical !== b.isCritical) return a.isCritical ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    detailed,
    names: detailed.map((c) => c.name),
  };
}

export async function loadConfirmedConditionsForPerson(params: {
  targetUserId: string;
  familyMemberId: string | null;
}): Promise<{
  items: ConfirmedConditionItem[];
  sessionExpired?: boolean;
}> {
  if (!supabase) return { items: [] };

  try {
    let query = supabase
      .from('health_conditions')
      .select('id, name, status, is_critical, source, report_id, confirmed_at')
      .eq('user_id', params.targetUserId)
      .eq('status', 'confirmed');

    if (params.familyMemberId === null) {
      query = query.is('family_member_id', null);
    } else {
      query = query.eq('family_member_id', params.familyMemberId);
    }

    const { data, error } = await withTimeout(query, 10000);
    if (error) {
      return { items: [], sessionExpired: isSessionExpiredError(error) };
    }

    const rows = (data ?? []) as RawConfirmedConditionInput[];
    const reportIds = Array.from(
      new Set(rows.map((r) => r.report_id).filter((id): id is string => Boolean(id))),
    );

    const reportLookup = new Map<string, ReportMetaLookup>();
    if (reportIds.length > 0) {
      const { data: repRows } = await withTimeout(
        supabase
          .from('medical_reports')
          .select('id, title, report_date')
          .in('id', reportIds),
        10000,
      );
      for (const rep of repRows ?? []) {
        reportLookup.set(String(rep.id), {
          title: String(rep.title || ''),
          report_date: String(rep.report_date || ''),
        });
      }
    }

    const merged = mergeConfirmedConditions(rows, [], reportLookup);
    return { items: merged.detailed };
  } catch {
    return { items: [] };
  }
}

export interface TimelineFindingItem {
  id: string;
  name: string;
  value: string;
  unit: string;
  referenceRange: string;
  flag: FindingFlag;
}

export type HealthTimelineEvent =
  | {
      kind: 'report';
      id: string;
      dateKey: string;
      title: string;
      reportType: ReportType;
      summary: string | null;
      abnormalFindings: TimelineFindingItem[];
    }
  | {
      kind: 'condition';
      id: string;
      dateKey: string;
      name: string;
      status: 'confirmed' | 'resolved';
      isCritical: boolean;
      source: ConditionSource;
      reportTitle: string | null;
    };

export async function loadHealthTimelineForPerson(params: {
  targetUserId: string;
  familyMemberId: string | null;
  includeReports: boolean;
  includeConditions: boolean;
}): Promise<{
  events: HealthTimelineEvent[];
  error?: string;
  sessionExpired?: boolean;
}> {
  if (!supabase) return { events: [] };

  try {
    const reportsPromise = params.includeReports
      ? (() => {
          let q = supabase
            .from('medical_reports')
            .select('id, title, report_type, report_date, summary')
            .eq('user_id', params.targetUserId)
            .order('report_date', { ascending: false })
            .limit(50);
          q =
            params.familyMemberId === null
              ? q.is('family_member_id', null)
              : q.eq('family_member_id', params.familyMemberId);
          return q;
        })()
      : Promise.resolve({ data: [], error: null });

    const conditionsPromise = params.includeConditions
      ? (() => {
          let q = supabase
            .from('health_conditions')
            .select('id, name, status, is_critical, source, report_id, confirmed_at, created_at')
            .eq('user_id', params.targetUserId)
            .in('status', ['confirmed', 'resolved'])
            .order('created_at', { ascending: false })
            .limit(100);
          q =
            params.familyMemberId === null
              ? q.is('family_member_id', null)
              : q.eq('family_member_id', params.familyMemberId);
          return q;
        })()
      : Promise.resolve({ data: [], error: null });

    const [repRes, condRes] = await withTimeout(
      Promise.all([reportsPromise, conditionsPromise]),
      12000,
    );

    const anyErr = repRes.error || condRes.error;
    if (anyErr) {
      return {
        events: [],
        error: toPlainServiceError(anyErr, 'database'),
        sessionExpired: isSessionExpiredError(anyErr),
      };
    }

    const repRows = (repRes.data ?? []) as {
      id: string;
      title: string;
      report_type: ReportType;
      report_date: string;
      summary: string | null;
    }[];

    const reportIds = repRows.map((r) => r.id);
    const findingsByReport = new Map<string, TimelineFindingItem[]>();
    const reportTitleMap = new Map<string, { title: string; report_date: string }>();
    for (const rep of repRows) {
      reportTitleMap.set(rep.id, { title: rep.title, report_date: rep.report_date });
    }

    if (reportIds.length > 0) {
      const { data: findingRows } = await withTimeout(
        supabase
          .from('report_findings')
          .select('id, report_id, name, value, unit, reference_range, flag')
          .in('report_id', reportIds)
          .in('flag', ['low', 'high', 'critical']),
        10000,
      );

      for (const f of findingRows ?? []) {
        const rid = String(f.report_id);
        const list = findingsByReport.get(rid) ?? [];
        list.push({
          id: String(f.id),
          name: String(f.name || ''),
          value: String(f.value || ''),
          unit: String(f.unit || ''),
          referenceRange: String(f.reference_range || ''),
          flag: f.flag as FindingFlag,
        });
        findingsByReport.set(rid, list);
      }
    }

    const events: HealthTimelineEvent[] = [];

    for (const rep of repRows) {
      events.push({
        kind: 'report',
        id: `report-${rep.id}`,
        dateKey: rep.report_date,
        title: rep.title,
        reportType: rep.report_type,
        summary: rep.summary,
        abnormalFindings: findingsByReport.get(rep.id) ?? [],
      });
    }

    const condRows = (condRes.data ?? []) as {
      id: string;
      name: string;
      status: string;
      is_critical: boolean;
      source: ConditionSource;
      report_id: string | null;
      confirmed_at: string | null;
      created_at: string;
    }[];

    for (const cond of condRows) {
      if (cond.status !== 'confirmed' && cond.status !== 'resolved') continue;
      const linked = cond.report_id ? reportTitleMap.get(cond.report_id) : undefined;
      const dateSource = linked?.report_date || cond.confirmed_at || cond.created_at;
      const dateKey = String(dateSource || '').slice(0, 10);
      events.push({
        kind: 'condition',
        id: `condition-${cond.id}`,
        dateKey,
        name: cond.name,
        status: cond.status,
        isCritical: Boolean(cond.is_critical),
        source: cond.source,
        reportTitle: linked?.title ?? null,
      });
    }

    events.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    return { events };
  } catch (err) {
    return { events: [], error: toPlainServiceError(err, 'database') };
  }
}
