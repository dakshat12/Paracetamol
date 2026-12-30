import {
  MEDICAL_REPORTS_BUCKET,
  insertMedicalReportRow,
  runAndPersistReportAnalysis,
  uploadMedicalReportFileOnly,
  type AllowedReportMime,
  type ApiResult,
  type MedicalReportRow,
  type ReportType,
} from './medicalReportsApi';
import { supabase } from './supabase';

export const OFFLINE_REPORT_QUEUE_DB = 'paracetamol-offline-reports-v1';
export const OFFLINE_REPORT_QUEUE_STORE = 'queued_uploads';
const OFFLINE_REPORT_QUEUE_DB_VERSION = 1;

export type QueuedUploadStatus = 'queued' | 'uploading' | 'failed';

export interface QueuedReportUpload {
  clientId: string;
  userId: string;
  familyMemberId: string | null;
  title: string;
  reportType: ReportType;
  reportDate: string; // YYYY-MM-DD
  fileBlob: Blob;
  fileMime: AllowedReportMime;
  fileExtension: 'pdf' | 'jpg' | 'png';
  fileSize: number;
  aiConsentAccepted: boolean;
  status: QueuedUploadStatus;
  uploadedFilePath: string | null;
  insertedReportId: string | null;
  lastError: string | null;
  retryCount: number;
  createdAt: string;
}

export interface OfflineQueueStore {
  getAll(): Promise<QueuedReportUpload[]>;
  get(clientId: string): Promise<QueuedReportUpload | null>;
  put(item: QueuedReportUpload): Promise<void>;
  delete(clientId: string): Promise<void>;
  clear(): Promise<void>;
}

function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openQueueDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB is unavailable.'));
      return;
    }
    const request = indexedDB.open(OFFLINE_REPORT_QUEUE_DB, OFFLINE_REPORT_QUEUE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OFFLINE_REPORT_QUEUE_STORE)) {
        db.createObjectStore(OFFLINE_REPORT_QUEUE_STORE, { keyPath: 'clientId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open IndexedDB.'));
  });
}

async function runIdbTransaction<T>(
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openQueueDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(OFFLINE_REPORT_QUEUE_STORE, mode);
      const store = tx.objectStore(OFFLINE_REPORT_QUEUE_STORE);
      const req = executor(store);
      let resultValue: T;
      req.onsuccess = () => {
        resultValue = req.result;
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
      tx.oncomplete = () => resolve(resultValue);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    });
  } finally {
    db.close();
  }
}

export const indexedDbQueueStore: OfflineQueueStore = {
  async getAll(): Promise<QueuedReportUpload[]> {
    if (!isIndexedDbAvailable()) return [];
    const items = await runIdbTransaction<QueuedReportUpload[]>('readonly', (store) =>
      store.getAll(),
    );
    return Array.isArray(items) ? items : [];
  },
  async get(clientId: string): Promise<QueuedReportUpload | null> {
    if (!isIndexedDbAvailable()) return null;
    const item = await runIdbTransaction<QueuedReportUpload | undefined>('readonly', (store) =>
      store.get(clientId),
    );
    return item ?? null;
  },
  async put(item: QueuedReportUpload): Promise<void> {
    if (!isIndexedDbAvailable()) {
      throw new Error('Offline storage is not available in this browser.');
    }
    await runIdbTransaction('readwrite', (store) => store.put(item));
  },
  async delete(clientId: string): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await runIdbTransaction('readwrite', (store) => store.delete(clientId));
  },
  async clear(): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await runIdbTransaction('readwrite', (store) => store.clear());
  },
};

export function createInMemoryQueueStore(): OfflineQueueStore {
  const map = new Map<string, QueuedReportUpload>();
  return {
    async getAll() {
      return Array.from(map.values()).map((item) => ({ ...item }));
    },
    async get(clientId: string) {
      const found = map.get(clientId);
      return found ? { ...found } : null;
    },
    async put(item: QueuedReportUpload) {
      map.set(item.clientId, { ...item });
    },
    async delete(clientId: string) {
      map.delete(clientId);
    },
    async clear() {
      map.clear();
    },
  };
}

export interface EnqueueOfflineReportParams {
  userId: string;
  familyMemberId: string | null;
  title: string;
  reportType: ReportType;
  reportDate: string;
  file: Blob;
  verifiedMime: AllowedReportMime;
  extension: 'pdf' | 'jpg' | 'png';
  aiConsentAccepted: boolean;
  clientId?: string;
}

export async function enqueueOfflineReport(
  params: EnqueueOfflineReportParams,
  store: OfflineQueueStore = indexedDbQueueStore,
): Promise<QueuedReportUpload> {
  const record: QueuedReportUpload = {
    clientId: params.clientId || generateClientUuid(),
    userId: params.userId,
    familyMemberId: params.familyMemberId,
    title: params.title.trim(),
    reportType: params.reportType,
    reportDate: params.reportDate,
    fileBlob: params.file,
    fileMime: params.verifiedMime,
    fileExtension: params.extension,
    fileSize: params.file.size,
    aiConsentAccepted: Boolean(params.aiConsentAccepted),
    status: 'queued',
    uploadedFilePath: null,
    insertedReportId: null,
    lastError: null,
    retryCount: 0,
    createdAt: new Date().toISOString(),
  };

  await store.put(record);
  return record;
}

export async function listQueuedOfflineReports(
  userId: string,
  store: OfflineQueueStore = indexedDbQueueStore,
): Promise<QueuedReportUpload[]> {
  try {
    const all = await store.getAll();
    return all
      .filter((item) => item.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function cancelQueuedOfflineReport(
  clientId: string,
  store: OfflineQueueStore = indexedDbQueueStore,
): Promise<void> {
  try {
    const existing = await store.get(clientId);
    await store.delete(clientId);
    // Best-effort cleanup if storage upload had completed before DB insert failed
    if (
      existing?.uploadedFilePath &&
      !existing.insertedReportId &&
      supabase &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      try {
        await supabase.storage
          .from(MEDICAL_REPORTS_BUCKET)
          .remove([existing.uploadedFilePath]);
      } catch {
        // Ignore cleanup failure
      }
    }
  } catch {
    // Ignore storage deletion failure
  }
}

export async function clearOfflineReportQueue(
  store: OfflineQueueStore = indexedDbQueueStore,
): Promise<void> {
  try {
    await store.clear();
  } catch {
    // Ignore errors when clearing IndexedDB on sign-out
  }
}

export interface QueueProcessorDeps {
  uploadFile: (item: QueuedReportUpload) => Promise<ApiResult<string>>;
  insertRow: (
    item: QueuedReportUpload,
    filePath: string,
  ) => Promise<ApiResult<MedicalReportRow>>;
  runAnalysis?: (
    report: MedicalReportRow,
    file: File,
  ) => Promise<ApiResult<MedicalReportRow>>;
}

export interface ProcessQueueResult {
  uploadedReports: MedicalReportRow[];
  failedCount: number;
  sessionExpired: boolean;
}

function defaultDeps(accessToken: string | null): QueueProcessorDeps {
  return {
    uploadFile: (item) =>
      uploadMedicalReportFileOnly({
        userId: item.userId,
        clientId: item.clientId,
        file: item.fileBlob,
        verifiedMime: item.fileMime,
        extension: item.fileExtension,
        upsert: true,
      }),
    insertRow: (item, filePath) =>
      insertMedicalReportRow({
        clientId: item.clientId,
        userId: item.userId,
        familyMemberId: item.familyMemberId,
        title: item.title,
        reportType: item.reportType,
        reportDate: item.reportDate,
        filePath,
        verifiedMime: item.fileMime,
        fileSize: item.fileSize,
      }),
    runAnalysis: accessToken
      ? (report, file) =>
          runAndPersistReportAnalysis({
            report,
            userId: report.user_id,
            accessToken,
            file,
          })
      : undefined,
  };
}

function blobToSafeUploadFile(item: QueuedReportUpload): File {
  // Never reuse or log the user's original filename
  const safeName = `report.${item.fileExtension}`;
  if (typeof File !== 'undefined') {
    return new File([item.fileBlob], safeName, { type: item.fileMime });
  }
  return item.fileBlob as unknown as File;
}

/**
 * Processes queued offline report uploads for the signed-in user:
 * 1. Upload file to private Storage (skipped if already uploaded on a prior attempt).
 * 2. Insert `medical_reports` row with client-generated `clientId` (idempotent on retries).
 * 3. Remove from IndexedDB queue once safely stored in Supabase.
 * 4. Run AI analysis ONLY if `item.aiConsentAccepted` is true.
 */
export async function processOfflineReportQueue(params: {
  userId: string;
  accessToken: string | null;
  onlyClientId?: string;
  store?: OfflineQueueStore;
  deps?: QueueProcessorDeps;
  onQueueChanged?: (remaining: QueuedReportUpload[]) => void;
  onReportCreated?: (report: MedicalReportRow) => void;
  onReportUpdated?: (report: MedicalReportRow) => void;
}): Promise<ProcessQueueResult> {
  const store = params.store ?? indexedDbQueueStore;
  const deps = params.deps ?? defaultDeps(params.accessToken);

  const items = await listQueuedOfflineReports(params.userId, store);
  const targets = params.onlyClientId
    ? items.filter((item) => item.clientId === params.onlyClientId)
    : items.filter((item) => item.status === 'queued' || item.status === 'failed');

  const uploadedReports: MedicalReportRow[] = [];
  let failedCount = 0;
  let sessionExpired = false;

  for (const item of targets) {
    // Re-check item still exists (user may have cancelled it while previous item uploaded)
    const fresh = await store.get(item.clientId);
    if (!fresh) continue;

    let current: QueuedReportUpload = {
      ...fresh,
      status: 'uploading',
      lastError: null,
    };
    await store.put(current);
    params.onQueueChanged?.(await listQueuedOfflineReports(params.userId, store));

    // Stage 1: Upload to private Storage (skip if already completed in an earlier attempt)
    let filePath = current.uploadedFilePath;
    if (!filePath) {
      const uploadRes = await deps.uploadFile(current);
      if (uploadRes.sessionExpired) sessionExpired = true;
      if (!uploadRes.ok || !uploadRes.data) {
        failedCount += 1;
        current = {
          ...current,
          status: 'failed',
          retryCount: current.retryCount + 1,
          lastError: uploadRes.error || 'Upload paused. Tap Retry when online.',
        };
        await store.put(current);
        params.onQueueChanged?.(await listQueuedOfflineReports(params.userId, store));
        if (sessionExpired) break;
        continue;
      }
      filePath = uploadRes.data;
      current = { ...current, uploadedFilePath: filePath };
      await store.put(current);
    }

    // Stage 2: Insert medical_reports row using clientId for idempotency
    const insertRes = await deps.insertRow(current, filePath);
    if (insertRes.sessionExpired) sessionExpired = true;
    if (!insertRes.ok || !insertRes.data) {
      failedCount += 1;
      current = {
        ...current,
        status: 'failed',
        retryCount: current.retryCount + 1,
        lastError: insertRes.error || 'Could not save report record. Tap Retry.',
      };
      await store.put(current);
      params.onQueueChanged?.(await listQueuedOfflineReports(params.userId, store));
      if (sessionExpired) break;
      continue;
    }

    const createdReport = insertRes.data;
    uploadedReports.push(createdReport);

    // Stage 3: Remove from IndexedDB queue before optional analysis so retries never duplicate the upload
    await store.delete(current.clientId);
    params.onQueueChanged?.(await listQueuedOfflineReports(params.userId, store));
    params.onReportCreated?.(createdReport);

    // Stage 4: Run analysis ONLY if the user consented
    if (current.aiConsentAccepted && deps.runAnalysis) {
      const analysisRes = await deps.runAnalysis(
        createdReport,
        blobToSafeUploadFile(current),
      );
      if (analysisRes.sessionExpired) sessionExpired = true;
      if (analysisRes.data) {
        params.onReportUpdated?.(analysisRes.data);
      }
    }
  }

  return { uploadedReports, failedCount, sessionExpired };
}
