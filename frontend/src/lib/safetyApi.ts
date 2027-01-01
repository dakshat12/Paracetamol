import { API_BASE_URL, OCR_SERVICE_URL } from './apiConfig';

export type SafetyStatus = 'red' | 'yellow' | 'green' | 'grey';
export type ReasonSeverity = 'red' | 'yellow' | 'grey';
export type ReasonType =
  | 'interaction'
  | 'duplicate'
  | 'allergy'
  | 'contraindication'
  | 'food_alcohol'
  | 'unknown'
  | 'unconfirmed'
  | 'empty';

export interface SafetyReason {
  type: ReasonType;
  severity: ReasonSeverity;
  title: string;
  what: string;
  why: string;
  what_to_do: string;
  medicines: string[];
  source_link: string;
  verified: boolean;
  is_example?: boolean;
  severity_level?: string;
  data_source?: string;
  last_updated?: string;
}

export interface FoodAlcoholCaution {
  medicine: string;
  ingredient: string;
  trigger_type: 'food' | 'alcohol';
  trigger_label: string;
  severity: ReasonSeverity;
  message: string;
  what_to_do: string;
  is_example: boolean;
  source_link: string;
  verified: boolean;
}

export interface GenericAlternativeNote {
  medicine: string;
  generic_name: string;
  note: string;
  is_example: boolean;
  source_link: string;
  verified: boolean;
}

export interface PatientCheckContext {
  age?: number | null;
  kidney_notes?: string;
  liver_notes?: string;
  conditions?: string[];
  pregnant?: boolean | null;
  breastfeeding?: boolean | null;
  alcohol_use?: boolean | null;
}

export type MedicineCheckStatus = 'checked' | 'partly_checked' | 'not_checked';

export interface ResolvedMedicine {
  input_name: string;
  ingredient: string | null;
  known: boolean;
  confirmed: boolean;
  ingredients?: string[];
  check_status?: MedicineCheckStatus;
  status_message?: string;
  data_source?: string;
  last_updated?: string;
}

export interface SafetyCheckResponse {
  status: SafetyStatus;
  message: string;
  reasons: SafetyReason[];
  resolved_medicines: ResolvedMedicine[];
  food_alcohol_cautions: FoodAlcoholCaution[];
  generic_alternatives: GenericAlternativeNote[];
  checked_count?: number;
  partly_checked_count?: number;
  not_checked_count?: number;
  coverage_summary?: string;
  backendReachable: boolean;
}

/**
 * Extract clean allergen names (e.g. "Penicillin (causes rash)" -> "Penicillin")
 * so the deterministic rules engine can match allergy groups accurately.
 */
export function normalizeAllergiesForApi(allergies: string[]): string[] {
  return allergies
    .map((entry) => entry.split('(')[0].trim())
    .filter(Boolean);
}

function buildUnreachableFallback(
  medicines: string[],
  timedOut = false,
): SafetyCheckResponse {
  return {
    status: 'grey',
    message: timedOut
      ? 'We could not check this (slow connection)'
      : 'We could not check this',
    backendReachable: false,
    reasons: [
      {
        type: 'unknown',
        severity: 'grey',
        title: timedOut
          ? 'The safety check took too long on a slow connection'
          : 'We could not check this',
        what: timedOut
          ? 'The safety service did not reply in time because the network is slow.'
          : 'The safety check service could not be reached right now.',
        why: 'Without running the fixed safety rules, Paracetamol cannot tell whether these medicines clash or match an allergy.',
        what_to_do:
          'Check your internet connection, try again in a moment, or ask your pharmacist or doctor.',
        medicines,
        source_link: '',
        verified: false,
      },
    ],
    resolved_medicines: medicines.map((name) => ({
      input_name: name,
      ingredient: null,
      known: false,
      confirmed: true,
    })),
    food_alcohol_cautions: [],
    generic_alternatives: [],
  };
}

export type MedicineCheckInput =
  | string
  | {
      name: string;
      strength?: string;
      confirmed?: boolean;
      confidence?: number | null;
    };

export async function checkMedicinesSafety(
  medicines: MedicineCheckInput[],
  allergies: string[],
  signal?: AbortSignal,
  patientContext?: PatientCheckContext,
): Promise<SafetyCheckResponse> {
  const cleanedMedicines = medicines
    .map((entry) => {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        return trimmed || null;
      }
      const trimmedName = entry.name.trim();
      if (!trimmedName) return null;
      const item: Record<string, unknown> = {
        name: trimmedName,
        confirmed: entry.confirmed ?? true,
      };
      if (entry.strength?.trim()) {
        item.strength = entry.strength.trim();
      }
      if (typeof entry.confidence === 'number') {
        item.confidence = entry.confidence;
      }
      return item;
    })
    .filter((m): m is string | Record<string, unknown> => m !== null);
  const cleanedMedicineNames = cleanedMedicines.map((entry) =>
    typeof entry === 'string' ? entry : String(entry.name),
  );
  const cleanedAllergies = normalizeAllergiesForApi(allergies);

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 8000);

  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort);

  try {
    const bodyPayload: Record<string, unknown> = {
      medicines: cleanedMedicines,
      allergies: cleanedAllergies,
    };
    if (patientContext) {
      if (typeof patientContext.age === 'number') {
        bodyPayload.age = patientContext.age;
      }
      if (patientContext.kidney_notes) {
        bodyPayload.kidney_notes = patientContext.kidney_notes;
      }
      if (patientContext.liver_notes) {
        bodyPayload.liver_notes = patientContext.liver_notes;
      }
      if (Array.isArray(patientContext.conditions) && patientContext.conditions.length > 0) {
        bodyPayload.conditions = patientContext.conditions;
      }
      if (typeof patientContext.pregnant === 'boolean') {
        bodyPayload.pregnant = patientContext.pregnant;
      }
      if (typeof patientContext.breastfeeding === 'boolean') {
        bodyPayload.breastfeeding = patientContext.breastfeeding;
      }
      if (typeof patientContext.alcohol_use === 'boolean') {
        bodyPayload.alcohol_use = patientContext.alcohol_use;
      }
    }

    const response = await fetch(`${API_BASE_URL}/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    });

    if (!response.ok) {
      return buildUnreachableFallback(cleanedMedicineNames);
    }

    const data = (await response.json()) as Omit<SafetyCheckResponse, 'backendReachable'>;
    if (
      !data ||
      !['red', 'yellow', 'green', 'grey'].includes(data.status) ||
      !Array.isArray(data.reasons)
    ) {
      return buildUnreachableFallback(cleanedMedicineNames);
    }

    return {
      ...data,
      food_alcohol_cautions: Array.isArray(data.food_alcohol_cautions)
        ? data.food_alcohol_cautions
        : [],
      generic_alternatives: Array.isArray(data.generic_alternatives)
        ? data.generic_alternatives
        : [],
      backendReachable: true,
    };
  } catch {
    return buildUnreachableFallback(cleanedMedicineNames, timedOut);
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface MedicineSuggestion {
  display_name: string;
  ingredients: string[];
  match_score: number;
  data_source: string;
  ai_suggested: boolean;
}

export interface MedicineLookupPreview {
  inputName: string;
  ingredient: string | null;
  ingredients: string[];
  known: boolean;
  checkStatus: MedicineCheckStatus;
  statusMessage: string;
  dataSource: string;
  lastUpdated: string;
  suggestions: MedicineSuggestion[];
  backendReachable: boolean;
}

export async function lookupMedicineIngredient(
  medicineName: string,
  allowAiFallback = false,
): Promise<MedicineLookupPreview> {
  const trimmed = medicineName.trim();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      inputName: trimmed,
      ingredient: null,
      ingredients: [],
      known: false,
      checkStatus: 'not_checked',
      statusMessage: "We couldn't check this medicine while offline.",
      dataSource: '',
      lastUpdated: '',
      suggestions: [],
      backendReachable: false,
    };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 8000);
  let shouldFallbackToCheck = false;

  try {
    const response = await fetch(`${API_BASE_URL}/resolve-medicine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: trimmed,
        allow_ai_fallback: allowAiFallback,
      }),
      signal: controller.signal,
    });

    if (response.ok) {
      const data = (await response.json()) as {
        input_name?: string;
        known?: boolean;
        ingredient?: string | null;
        ingredients?: string[];
        check_status?: MedicineCheckStatus;
        status_message?: string;
        data_source?: string;
        last_updated?: string;
        suggestions?: MedicineSuggestion[];
      };
      const ings = Array.isArray(data.ingredients) ? data.ingredients : [];
      return {
        inputName: data.input_name || trimmed,
        ingredient: data.ingredient ?? (ings.length > 0 ? ings.join(' + ') : null),
        ingredients: ings,
        known: Boolean(data.known),
        checkStatus: data.check_status || (data.known ? 'checked' : 'not_checked'),
        statusMessage:
          data.status_message ||
          (data.known
            ? 'Checked against our interaction database.'
            : "We couldn't check this medicine. Please ask your doctor or pharmacist."),
        dataSource: data.data_source || '',
        lastUpdated: data.last_updated || '',
        suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
        backendReachable: true,
      };
    }

    if (response.status === 404 || response.status === 405) {
      shouldFallbackToCheck = true;
    }
  } catch {
    // Backend unreachable or timed out — return immediately instead of waiting a second timeout
    return {
      inputName: trimmed,
      ingredient: null,
      ingredients: [],
      known: false,
      checkStatus: 'not_checked',
      statusMessage: "We couldn't check this medicine right now. Please ask your doctor or pharmacist.",
      dataSource: '',
      lastUpdated: '',
      suggestions: [],
      backendReachable: false,
    };
  } finally {
    window.clearTimeout(timeoutId);
  }

  if (!shouldFallbackToCheck) {
    return {
      inputName: trimmed,
      ingredient: null,
      ingredients: [],
      known: false,
      checkStatus: 'not_checked',
      statusMessage: "We couldn't check this medicine right now. Please ask your doctor or pharmacist.",
      dataSource: '',
      lastUpdated: '',
      suggestions: [],
      backendReachable: false,
    };
  }

  const result = await checkMedicinesSafety([trimmed], []);
  const first = result.resolved_medicines[0];
  const ings = first?.ingredients ?? (first?.ingredient ? [first.ingredient] : []);

  return {
    inputName: trimmed,
    ingredient: first?.ingredient ?? null,
    ingredients: ings,
    known: Boolean(first?.known),
    checkStatus: first?.check_status ?? (first?.known ? 'checked' : 'not_checked'),
    statusMessage:
      first?.status_message ||
      "We couldn't check this medicine. Please ask your doctor or pharmacist.",
    dataSource: first?.data_source || '',
    lastUpdated: first?.last_updated || '',
    suggestions: [],
    backendReachable: result.backendReachable,
  };
}

export const SCAN_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB (after client-side compression to <= 1.5 MB)
export const SCAN_MAX_PASTED_TEXT_CHARS = 8000;
export const SCAN_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
] as const;
export const SCAN_FAILURE_MESSAGE = 'We could not read this. Please type the medicine';

export type SignatureStatus = 'present' | 'missing' | 'unclear';

export interface ScannedField {
  value: string;
  confidence: number;
  low_confidence: boolean;
}

export interface ScannedMedicineItem {
  medicine_name: ScannedField;
  strength: ScannedField;
  timing: ScannedField;
  food_instruction: ScannedField;
  duration: ScannedField;
  quantity: ScannedField;
  check_name: string;
  matched_in_checked_list: boolean;
  matched_ingredient: string | null;
  needs_review: boolean;
}

export interface PrescriptionDoctorDetails {
  doctor_name: ScannedField;
  clinic_name: ScannedField;
  registration_number: ScannedField;
  prescription_date: ScannedField;
  signature_status: SignatureStatus;
}

export interface PrescriptionFollowUp {
  follow_up_date: ScannedField;
  follow_up_instructions: ScannedField;
}

export type ScanErrorKind = 'auth' | 'rate_limit' | 'backend_waking' | 'file' | 'read_failed';

export interface ScanPrescriptionResponse {
  ok: boolean;
  error: string | null;
  errorKind?: ScanErrorKind;
  low_confidence_threshold: number;
  patient_name: string | null;
  items: ScannedMedicineItem[];
  doctor_details: PrescriptionDoctorDetails;
  follow_up: PrescriptionFollowUp;
  review_label: 'Needs review';
  unsigned_or_unclear: boolean;
  review_reasons: string[];
  source_type: 'image' | 'pdf' | 'text';
  note: string;
}

export interface ScanRequestOptions {
  accessToken?: string | null;
  onWakingUp?: () => void;
  onStepChange?: (stepIndex: number) => void;
  allowAiVisionFallback?: boolean;
}

function emptyScannedField(): ScannedField {
  return { value: '', confidence: 0, low_confidence: true };
}

function emptyDoctorDetails(sourceType: 'image' | 'pdf' | 'text' = 'image'): PrescriptionDoctorDetails {
  return {
    doctor_name: emptyScannedField(),
    clinic_name: emptyScannedField(),
    registration_number: emptyScannedField(),
    prescription_date: emptyScannedField(),
    signature_status: sourceType === 'text' ? 'missing' : 'unclear',
  };
}

function emptyFollowUp(): PrescriptionFollowUp {
  return {
    follow_up_date: emptyScannedField(),
    follow_up_instructions: emptyScannedField(),
  };
}

function buildScanErrorResponse(
  error: string,
  sourceType: 'image' | 'pdf' | 'text' = 'image',
  lowConfidenceThreshold = 0.75,
  errorKind: ScanErrorKind = 'read_failed',
): ScanPrescriptionResponse {
  return {
    ok: false,
    error,
    errorKind,
    low_confidence_threshold: lowConfidenceThreshold,
    patient_name: null,
    items: [],
    doctor_details: emptyDoctorDetails(sourceType),
    follow_up: emptyFollowUp(),
    review_label: 'Needs review',
    unsigned_or_unclear: true,
    review_reasons: [],
    source_type: sourceType,
    note: '',
  };
}

function normalizeScanResponse(
  raw: Partial<ScanPrescriptionResponse> | null | undefined,
  sourceType: 'image' | 'pdf' | 'text',
): ScanPrescriptionResponse {
  if (!raw || typeof raw.ok !== 'boolean' || !Array.isArray(raw.items)) {
    return buildScanErrorResponse(SCAN_FAILURE_MESSAGE, sourceType);
  }
  if (!raw.ok || raw.items.length === 0) {
    return buildScanErrorResponse(
      raw.error || SCAN_FAILURE_MESSAGE,
      sourceType,
      raw.low_confidence_threshold ?? 0.75,
    );
  }

  const normalizedItems: ScannedMedicineItem[] = raw.items.map((item) => ({
    medicine_name: item.medicine_name ?? emptyScannedField(),
    strength: item.strength ?? emptyScannedField(),
    timing: item.timing ?? emptyScannedField(),
    food_instruction: item.food_instruction ?? emptyScannedField(),
    duration: item.duration ?? emptyScannedField(),
    quantity: item.quantity ?? emptyScannedField(),
    check_name:
      typeof item.check_name === 'string' && item.check_name.trim()
        ? item.check_name.trim()
        : (item.medicine_name?.value ?? '').trim(),
    matched_in_checked_list: Boolean(item.matched_in_checked_list),
    matched_ingredient:
      typeof item.matched_ingredient === 'string' && item.matched_ingredient.trim()
        ? item.matched_ingredient.trim()
        : null,
    needs_review: true,
  }));

  const rawDoc = raw.doctor_details;
  const doctorDetails: PrescriptionDoctorDetails = {
    doctor_name: rawDoc?.doctor_name ?? emptyScannedField(),
    clinic_name: rawDoc?.clinic_name ?? emptyScannedField(),
    registration_number: rawDoc?.registration_number ?? emptyScannedField(),
    prescription_date: rawDoc?.prescription_date ?? emptyScannedField(),
    signature_status:
      rawDoc?.signature_status === 'present' ||
      rawDoc?.signature_status === 'missing' ||
      rawDoc?.signature_status === 'unclear'
        ? rawDoc.signature_status
        : sourceType === 'text'
          ? 'missing'
          : 'unclear',
  };

  const rawFollowUp = raw.follow_up;
  const followUp: PrescriptionFollowUp = {
    follow_up_date: rawFollowUp?.follow_up_date ?? emptyScannedField(),
    follow_up_instructions: rawFollowUp?.follow_up_instructions ?? emptyScannedField(),
  };

  const patientName =
    typeof raw.patient_name === 'string' && raw.patient_name.trim()
      ? raw.patient_name.trim()
      : null;

  return {
    ok: true,
    error: null,
    low_confidence_threshold: raw.low_confidence_threshold ?? 0.75,
    patient_name: patientName,
    items: normalizedItems,
    doctor_details: doctorDetails,
    follow_up: followUp,
    review_label: 'Needs review',
    unsigned_or_unclear: Boolean(raw.unsigned_or_unclear),
    review_reasons: Array.isArray(raw.review_reasons) ? raw.review_reasons : [],
    source_type: raw.source_type ?? sourceType,
    note: raw.note || '',
  };
}

async function readErrorDetail(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body.detail === 'string' && body.detail.trim()) {
      return body.detail.trim();
    }
  } catch {
    // Non-JSON error body
  }
  return null;
}

async function buildHttpScanError(
  response: Response,
  sourceType: 'image' | 'pdf' | 'text',
): Promise<ScanPrescriptionResponse> {
  const detail = await readErrorDetail(response);

  if (response.status === 401 || response.status === 403) {
    return buildScanErrorResponse(
      detail || 'You are not signed in or your session expired. Please sign in again to scan.',
      sourceType,
      0.75,
      'auth',
    );
  }

  if (response.status === 429) {
    return buildScanErrorResponse(
      detail || 'Too many prescription scans right now. Please wait a minute and try again.',
      sourceType,
      0.75,
      'rate_limit',
    );
  }

  if (response.status === 502 || response.status === 503 || response.status === 504) {
    return buildScanErrorResponse(
      'The scan service is waking up. Please wait a few seconds and try again, or type the medicine.',
      sourceType,
      0.75,
      'backend_waking',
    );
  }

  if (
    response.status === 400 ||
    response.status === 413 ||
    response.status === 415 ||
    response.status === 422
  ) {
    return buildScanErrorResponse(
      detail ||
        (sourceType === 'text'
          ? 'There was a problem with the pasted text. Please check it and try again.'
          : 'There was a problem with this file. Upload a clear JPG, PNG, WebP, or PDF under 5 MB.'),
      sourceType,
      0.75,
      'file',
    );
  }

  return buildScanErrorResponse(detail || SCAN_FAILURE_MESSAGE, sourceType, 0.75, 'read_failed');
}

interface OcrServiceParsedMedicine {
  raw_line?: string;
  medicine_name?: string;
  check_name?: string;
  strength?: string;
  timing?: string;
  suggested_times?: string[];
  food_instruction?: string;
  duration?: string;
  confidence?: number;
  low_confidence?: boolean;
  matched_in_checked_list?: boolean;
  matched_ingredient?: string | null;
  check_status?: string;
}

interface OcrServiceResponse {
  ok?: boolean;
  error?: string | null;
  lines?: Array<{ text: string; confidence: number; low_confidence?: boolean }>;
  text?: string;
  parsed_medicines?: OcrServiceParsedMedicine[];
  quality?: { blur_score?: number; skew_angle?: number; blank?: boolean; is_blurry?: boolean };
  warnings?: string[];
  disclaimer?: string;
}

function adaptOcrServiceResponse(raw: OcrServiceResponse): ScanPrescriptionResponse {
  if (!raw || !raw.ok) {
    return buildScanErrorResponse(
      raw?.error ||
        (raw?.quality?.blank
          ? 'No text found. Please photograph a clear prescription page.'
          : SCAN_FAILURE_MESSAGE),
      'image',
    );
  }

  const parsedMeds = Array.isArray(raw.parsed_medicines) ? raw.parsed_medicines : [];
  const fallbackLines = Array.isArray(raw.lines) ? raw.lines : [];

  const items: ScannedMedicineItem[] =
    parsedMeds.length > 0
      ? parsedMeds.map((med) => {
          const conf = typeof med.confidence === 'number' ? med.confidence : 0.5;
          const isLow = Boolean(med.low_confidence) || conf < 0.75;
          return {
            medicine_name: {
              value: (med.medicine_name || '').trim(),
              confidence: conf,
              low_confidence: isLow || !(med.medicine_name || '').trim(),
            },
            strength: {
              value: (med.strength || '').trim(),
              confidence: (med.strength || '').trim() ? conf : 0,
              low_confidence: isLow || !(med.strength || '').trim(),
            },
            timing: {
              value: (med.timing || '').trim(),
              confidence: (med.timing || '').trim() ? conf : 0,
              low_confidence: isLow || !(med.timing || '').trim(),
            },
            food_instruction: {
              value: (med.food_instruction || '').trim(),
              confidence: (med.food_instruction || '').trim() ? conf : 0,
              low_confidence: isLow || !(med.food_instruction || '').trim(),
            },
            duration: {
              value: (med.duration || '').trim(),
              confidence: (med.duration || '').trim() ? conf : 0,
              low_confidence: isLow || !(med.duration || '').trim(),
            },
            quantity: emptyScannedField(),
            check_name: (med.check_name || med.medicine_name || '').trim(),
            matched_in_checked_list: Boolean(med.matched_in_checked_list),
            matched_ingredient: med.matched_ingredient ?? null,
            needs_review: true,
          };
        })
      : fallbackLines.slice(0, 10).map((line) => ({
          medicine_name: {
            value: line.text.trim(),
            confidence: line.confidence ?? 0.5,
            low_confidence: true,
          },
          strength: emptyScannedField(),
          timing: emptyScannedField(),
          food_instruction: emptyScannedField(),
          duration: emptyScannedField(),
          quantity: emptyScannedField(),
          check_name: line.text.trim(),
          matched_in_checked_list: false,
          matched_ingredient: null,
          needs_review: true,
        }));

  if (items.length === 0) {
    return buildScanErrorResponse(
      raw.warnings?.[0] || 'No medicines could be read clearly. Please retake or type the medicine.',
      'image',
    );
  }

  return {
    ok: true,
    error: null,
    low_confidence_threshold: 0.75,
    patient_name: null,
    items,
    doctor_details: emptyDoctorDetails('image'),
    follow_up: emptyFollowUp(),
    review_label: 'Needs review',
    unsigned_or_unclear: true,
    review_reasons: Array.isArray(raw.warnings) ? raw.warnings : [],
    source_type: 'image',
    note:
      raw.disclaimer ||
      'This scan can make mistakes. Always confirm with your prescription, doctor, or pharmacist.',
  };
}

async function fetchWithColdStartRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  onWakingUp?: () => void,
): Promise<Response> {
  const attempt = async () => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
    }
  };

  try {
    const first = await attempt();
    if (first.status === 502 || first.status === 503 || first.status === 504) {
      onWakingUp?.();
      await new Promise((r) => window.setTimeout(r, 2500));
      return await attempt();
    }
    return first;
  } catch {
    // Retry once in case a free-tier container was waking up
    onWakingUp?.();
    await new Promise((r) => window.setTimeout(r, 2500));
    return await attempt();
  }
}

export async function scanPrescriptionFile(
  file: File,
  options?: ScanRequestOptions,
): Promise<ScanPrescriptionResponse> {
  const sourceType: 'image' | 'pdf' = file.type === 'application/pdf' ? 'pdf' : 'image';
  const useDedicatedOcr = Boolean(OCR_SERVICE_URL) && sourceType === 'image' && !options?.allowAiVisionFallback;

  const buildForm = () => {
    const fd = new FormData();
    fd.append('file', file);
    return fd;
  };

  const headers: Record<string, string> = {};
  if (!useDedicatedOcr && options?.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  const targetUrl = useDedicatedOcr
    ? `${OCR_SERVICE_URL}/scan`
    : `${API_BASE_URL}/scan-prescription`;

  try {
    options?.onStepChange?.(1);
    const response = await fetchWithColdStartRetry(
      targetUrl,
      {
        method: 'POST',
        headers,
        body: buildForm(),
      },
      60000,
      options?.onWakingUp,
    );

    options?.onStepChange?.(3);

    if (!response.ok) {
      return await buildHttpScanError(response, sourceType);
    }

    if (useDedicatedOcr) {
      const ocrData = (await response.json()) as OcrServiceResponse;
      return adaptOcrServiceResponse(ocrData);
    }

    const data = (await response.json()) as Partial<ScanPrescriptionResponse>;
    return normalizeScanResponse(data, sourceType);
  } catch {
    return buildScanErrorResponse(
      'The scan service is waking up or unreachable right now. Please tap Try again in a moment, or type the medicine.',
      sourceType,
      0.75,
      'backend_waking',
    );
  }
}

export async function scanPrescriptionText(
  rawText: string,
  options?: ScanRequestOptions,
): Promise<ScanPrescriptionResponse> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return buildScanErrorResponse(
      'Please paste prescription text before reading.',
      'text',
      0.75,
      'file',
    );
  }
  if (trimmed.length > SCAN_MAX_PASTED_TEXT_CHARS) {
    return buildScanErrorResponse(
      `Pasted text is too long. Please keep it under ${SCAN_MAX_PASTED_TEXT_CHARS} characters.`,
      'text',
      0.75,
      'file',
    );
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options?.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 45000);

  try {
    const response = await fetch(`${API_BASE_URL}/scan-prescription/text`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: trimmed }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return await buildHttpScanError(response, 'text');
    }

    const data = (await response.json()) as Partial<ScanPrescriptionResponse>;
    return normalizeScanResponse(data, 'text');
  } catch {
    return buildScanErrorResponse(
      timedOut
        ? 'The scan service is waking up or the connection is slow. Please wait a few seconds and try again, or type the medicine.'
        : 'The scan service is waking up or unreachable right now. Please wait a few seconds and try again, or type the medicine.',
      'text',
      0.75,
      'backend_waking',
    );
  } finally {
    window.clearTimeout(timeoutId);
  }
}


export const MEDICINE_INFO_LABEL = 'AI-written general information';
export const MEDICINE_INFO_FAILURE_MESSAGE =
  'We could not load medicine information right now. Please ask your doctor or pharmacist.';

export interface MedicineInfoResponse {
  ok: boolean;
  medicine_name: string;
  label: string;
  purpose: string;
  common_side_effects: string;
  food_timing: string;
  disclaimer: string;
  can_override_safety_status: false;
  error: string | null;
}

export async function fetchMedicineInfo(
  medicineName: string,
  ingredient?: string | null,
  language: 'en' | 'hi' | 'mr' = 'en',
): Promise<MedicineInfoResponse> {
  const trimmed = medicineName.trim();
  const fallback: MedicineInfoResponse = {
    ok: false,
    medicine_name: trimmed,
    label: MEDICINE_INFO_LABEL,
    purpose: '',
    common_side_effects: '',
    food_timing: '',
    disclaimer:
      'General information only. This can never change your safety check result and is not medical advice.',
    can_override_safety_status: false,
    error: MEDICINE_INFO_FAILURE_MESSAGE,
  };

  if (!trimmed || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return fallback;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 16000);

  try {
    const response = await fetch(`${API_BASE_URL}/medicine-info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicine_name: trimmed,
        ingredient: ingredient || null,
        language,
      }),
      signal: controller.signal,
    });

    if (response.status === 429) {
      let detail = 'Too many requests right now. Please wait a minute and try again.';
      try {
        const body = (await response.json()) as { detail?: string };
        if (typeof body.detail === 'string' && body.detail.trim()) {
          detail = body.detail.trim();
        }
      } catch {
        // Keep default rate-limit fallback
      }
      return {
        ...fallback,
        error: detail,
      };
    }

    if (!response.ok) {
      return fallback;
    }

    const data = (await response.json()) as Partial<MedicineInfoResponse>;
    if (
      !data ||
      data.ok !== true ||
      !data.purpose?.trim() ||
      !data.common_side_effects?.trim() ||
      !data.food_timing?.trim()
    ) {
      return {
        ...fallback,
        error: data?.error || MEDICINE_INFO_FAILURE_MESSAGE,
      };
    }

    return {
      ok: true,
      medicine_name: trimmed,
      label: MEDICINE_INFO_LABEL,
      purpose: data.purpose.trim(),
      common_side_effects: data.common_side_effects.trim(),
      food_timing: data.food_timing.trim(),
      disclaimer:
        data.disclaimer ||
        'General information only. This can never change your safety check result and is not medical advice.',
      can_override_safety_status: false,
      error: null,
    };
  } catch {
    return timedOut
      ? {
          ...fallback,
          error:
            'The connection is slow and medicine information timed out. Please try again in a moment.',
        }
      : fallback;
  } finally {
    window.clearTimeout(timeoutId);
  }
}
