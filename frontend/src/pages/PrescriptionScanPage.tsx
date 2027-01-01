import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Calculator,
  Calendar,
  Camera,
  Check,
  Clock,
  FileImage,
  FileText,
  HelpCircle,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { preprocessPrescriptionFile } from '../lib/imagePreprocess';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { getTranslation } from '../i18n';
import {
  matchPrescriptionConditionWarnings,
  type PrescriptionSoftWarning,
} from '../data/prescriptionConditionWarnings';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand } from '../components/layout/PageHeaderBand';
import {
  buildFollowUpBookingUrl,
  buildSchedulePreview,
  calculateTabletTotalSuggestion,
  formatReminderTime12h,
  getDefaultTimesForCount,
  isUncountableFrequency,
  normalizeReminderTimes,
  parseFrequencyPerDay,
  stripFormPrefix,
} from '../lib/prescriptionSchedule';
import {
  SCAN_FAILURE_MESSAGE,
  SCAN_MAX_PASTED_TEXT_CHARS,
  checkMedicinesSafety,
  scanPrescriptionFile,
  scanPrescriptionText,
  type PrescriptionDoctorDetails,
  type PrescriptionFollowUp,
  type ReasonSeverity,
  type SafetyCheckResponse,
  type SafetyStatus,
  type ScannedMedicineItem,
  type SignatureStatus,
} from '../lib/safetyApi';

type InputMode = 'file' | 'text';
type MedFieldKey =
  | 'medicine_name'
  | 'strength'
  | 'timing'
  | 'food_instruction'
  | 'duration'
  | 'quantity';

interface EditableField {
  value: string;
  confidence: number;
  lowConfidence: boolean;
}

interface ReviewItem {
  id: string;
  fields: Record<MedFieldKey, EditableField>;
  checkName: string;
  checkNameManuallyEdited: boolean;
  matchedInCheckedList: boolean;
  matchedIngredient: string | null;
  reminderTimes: string[];
  lineChecked: boolean;
}

interface EditableDoctorAndFollowUp {
  doctorName: EditableField;
  clinicName: EditableField;
  registrationNumber: EditableField;
  prescriptionDate: EditableField;
  signatureStatus: SignatureStatus;
  followUpDate: EditableField;
  followUpInstructions: EditableField;
  unsignedOrUnclear: boolean;
  reviewReasons: string[];
}

const MED_FIELD_META: {
  key: MedFieldKey;
  label: string;
  placeholder: string;
  required?: boolean;
}[] = [
  {
    key: 'medicine_name',
    label: 'Medicine name',
    placeholder: 'e.g. Crocin, Ibuprofen, Amoxicillin',
    required: true,
  },
  {
    key: 'strength',
    label: 'Strength',
    placeholder: 'e.g. 650 mg, 500 mg (blank if not written)',
  },
  {
    key: 'timing',
    label: 'Timing / frequency',
    placeholder: 'e.g. 1-0-1, Morning and night, Once at night',
  },
  {
    key: 'food_instruction',
    label: 'Food instruction',
    placeholder: 'e.g. After food, Before breakfast',
  },
  {
    key: 'duration',
    label: 'Duration',
    placeholder: 'e.g. 5 days, 2 weeks (blank if not written)',
  },
  {
    key: 'quantity',
    label: 'Quantity / tablet total',
    placeholder: 'e.g. 10 tablets, 1 bottle (editable)',
  },
];

function buildReviewItems(items: ScannedMedicineItem[]): ReviewItem[] {
  return items.map((item, idx) => {
    const parsedFreq = parseFrequencyPerDay(item.timing.value);
    const normalizedCheckName =
      item.check_name.trim() || stripFormPrefix(item.medicine_name.value);
    return {
      id: `scan-${Date.now()}-${idx}`,
      fields: {
        medicine_name: {
          value: item.medicine_name.value,
          confidence: item.medicine_name.confidence,
          lowConfidence: item.medicine_name.low_confidence,
        },
        strength: {
          value: item.strength.value,
          confidence: item.strength.confidence,
          lowConfidence: item.strength.low_confidence,
        },
        timing: {
          value: item.timing.value,
          confidence: item.timing.confidence,
          lowConfidence: item.timing.low_confidence,
        },
        food_instruction: {
          value: item.food_instruction.value,
          confidence: item.food_instruction.confidence,
          lowConfidence: item.food_instruction.low_confidence,
        },
        duration: {
          value: item.duration.value,
          confidence: item.duration.confidence,
          lowConfidence: item.duration.low_confidence,
        },
        quantity: {
          value: item.quantity.value,
          confidence: item.quantity.confidence,
          lowConfidence: item.quantity.low_confidence,
        },
      },
      checkName: normalizedCheckName,
      checkNameManuallyEdited: false,
      matchedInCheckedList: Boolean(item.matched_in_checked_list),
      matchedIngredient: item.matched_ingredient ?? null,
      reminderTimes: parsedFreq ? [...parsedFreq.defaultTimes] : [],
      lineChecked: false,
    };
  });
}

function buildDoctorAndFollowUp(
  doc: PrescriptionDoctorDetails,
  followUp: PrescriptionFollowUp,
  unsignedOrUnclear: boolean,
  reviewReasons: string[],
): EditableDoctorAndFollowUp {
  return {
    doctorName: {
      value: doc.doctor_name.value,
      confidence: doc.doctor_name.confidence,
      lowConfidence: doc.doctor_name.low_confidence,
    },
    clinicName: {
      value: doc.clinic_name.value,
      confidence: doc.clinic_name.confidence,
      lowConfidence: doc.clinic_name.low_confidence,
    },
    registrationNumber: {
      value: doc.registration_number.value,
      confidence: doc.registration_number.confidence,
      lowConfidence: doc.registration_number.low_confidence,
    },
    prescriptionDate: {
      value: doc.prescription_date.value,
      confidence: doc.prescription_date.confidence,
      lowConfidence: doc.prescription_date.low_confidence,
    },
    signatureStatus: doc.signature_status,
    followUpDate: {
      value: followUp.follow_up_date.value,
      confidence: followUp.follow_up_date.confidence,
      lowConfidence: followUp.follow_up_date.low_confidence,
    },
    followUpInstructions: {
      value: followUp.follow_up_instructions.value,
      confidence: followUp.follow_up_instructions.confidence,
      lowConfidence: followUp.follow_up_instructions.low_confidence,
    },
    unsignedOrUnclear,
    reviewReasons,
  };
}

function safetyPalette(status: SafetyStatus | ReasonSeverity) {
  if (status === 'red') {
    return {
      card: 'border-danger-fg/35 bg-danger-bg text-danger-fg',
      badge: 'border-danger-fg/30 bg-card text-danger-fg',
      label: 'Red · Do not take together',
      Icon: ShieldAlert,
    };
  }
  if (status === 'yellow') {
    return {
      card: 'border-caution-fg/35 bg-caution-bg text-caution-fg',
      badge: 'border-caution-fg/30 bg-card text-caution-fg',
      label: 'Yellow · Check carefully',
      Icon: AlertTriangle,
    };
  }
  if (status === 'green') {
    return {
      card: 'border-safe-fg/35 bg-safe-bg text-safe-fg',
      badge: 'border-safe-fg/30 bg-card text-safe-fg',
      label: 'Green · Checked list clear',
      Icon: Check,
    };
  }
  return {
    card: 'border-unknown-fg/30 bg-unknown-bg text-unknown-fg',
    badge: 'border-unknown-fg/25 bg-card text-unknown-fg',
    label: 'Grey · Could not verify',
    Icon: HelpCircle,
  };
}

const PERSON_NAME_TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt']);

type PatientNameMatchStatus = 'match' | 'mismatch' | 'missing';

function normalizePersonNameTokens(raw: string): string[] {
  const withoutParens = raw.replace(/\([^)]*\)/g, ' ');
  return withoutParens
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !PERSON_NAME_TITLES.has(token));
}

function comparePatientNameToPerson(
  detectedPatientName: string | null | undefined,
  selectedPersonName: string,
): PatientNameMatchStatus {
  const detectedTokens = normalizePersonNameTokens(detectedPatientName ?? '');
  if (detectedTokens.length === 0) return 'missing';

  const personTokens = normalizePersonNameTokens(selectedPersonName);
  if (personTokens.length === 0) return 'mismatch';

  if (
    detectedTokens.length === personTokens.length &&
    detectedTokens.every((token, index) => token === personTokens[index])
  ) {
    return 'match';
  }

  if (detectedTokens.length >= 2 && personTokens.length >= 2) {
    const detectedFirst = detectedTokens[0];
    const detectedLast = detectedTokens[detectedTokens.length - 1];
    const personFirst = personTokens[0];
    const personLast = personTokens[personTokens.length - 1];
    if (detectedFirst === personFirst && detectedLast === personLast) {
      return 'match';
    }
  }

  return 'mismatch';
}

const SCAN_PROGRESS_STEPS = [
  'Checking image',
  'Finding text',
  'Reading',
  'Organizing',
] as const;

export function PrescriptionScanPage() {
  const { activeProfile, isSignedInMode, addMedicineToActiveProfile } = useDemoFamily();
  const { session, profile } = useAuth();
  const { language } = useAppSettings();
  const t = getTranslation(language);
  const tpw = t.medicalReports.prescriptionWarnings;
  const softWarningLang: 'en' | 'hi' | 'mr' =
    language === 'hi' || language === 'mr' ? language : 'en';

  const personChooserRef = useRef<HTMLDivElement | null>(null);
  const [inputMode, setInputMode] = useState<InputMode>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [preprocessNote, setPreprocessNote] = useState<string | null>(null);
  const [isPreprocessing, setIsPreprocessing] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [scanStepIndex, setScanStepIndex] = useState(0);
  const [isScannerWaking, setIsScannerWaking] = useState(false);
  const [allowAiVisionFallback, setAllowAiVisionFallback] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [reviewItems, setReviewItems] = useState<ReviewItem[]>([]);
  const [docMeta, setDocMeta] = useState<EditableDoctorAndFollowUp | null>(null);
  const [detectedPatientName, setDetectedPatientName] = useState('');
  const [patientNameOverrideConfirmed, setPatientNameOverrideConfirmed] = useState(false);
  const [checkedAgainstPaper, setCheckedAgainstPaper] = useState(false);

  const [isSavingAndChecking, setIsSavingAndChecking] = useState(false);
  const [savedNames, setSavedNames] = useState<string[]>([]);
  const [savedFollowUp, setSavedFollowUp] = useState<{
    date: string;
    doctor: string;
    instructions: string;
  } | null>(null);
  const [safetyResult, setSafetyResult] = useState<SafetyCheckResponse | null>(null);
  const [savedSoftWarnings, setSavedSoftWarnings] = useState<PrescriptionSoftWarning[]>([]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const activeProfileFullName = (
    activeProfile as typeof activeProfile & { fullName?: string }
  ).fullName?.trim();

  const selectedPersonName = useMemo(() => {
    if (isSignedInMode && profile?.id === activeProfile.id && profile.full_name.trim()) {
      return profile.full_name.trim();
    }
    return activeProfileFullName || activeProfile.shortName;
  }, [isSignedInMode, profile, activeProfile.id, activeProfile.shortName, activeProfileFullName]);

  const patientNameMatchStatus = useMemo(
    () => comparePatientNameToPerson(detectedPatientName, selectedPersonName),
    [detectedPatientName, selectedPersonName],
  );

  const needsPatientNameDecision =
    reviewItems.length > 0 &&
    docMeta !== null &&
    patientNameMatchStatus !== 'match' &&
    !patientNameOverrideConfirmed;

  useEffect(() => {
    setPatientNameOverrideConfirmed(false);
  }, [activeProfile.id]);

  const resetReviewState = () => {
    setReviewItems([]);
    setDocMeta(null);
    setDetectedPatientName('');
    setPatientNameOverrideConfirmed(false);
    setCheckedAgainstPaper(false);
    setSafetyResult(null);
    setSavedSoftWarnings([]);
    setSavedNames([]);
    setSavedFollowUp(null);
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    // Reset input value so re-selecting the same photo works and never stalls
    event.target.value = '';
    setScanError(null);
    setPreprocessNote(null);
    resetReviewState();

    if (!file) {
      return;
    }

    setIsPreprocessing(true);
    try {
      const processed = await preprocessPrescriptionFile(file);
      if (!processed.ok || !processed.file) {
        setScanError(processed.error || 'Could not process this file. Please try another photo.');
        return;
      }

      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
      setSelectedFile(processed.file);
      setPreviewUrl(processed.previewUrl ?? null);
      if (processed.wasHeicPassThrough) {
        setPreprocessNote('HEIC photo selected — will be converted securely on the server.');
      } else if (processed.wasCompressed) {
        setPreprocessNote(
          `Prepared for upload: ${(processed.processedBytes / 1024).toFixed(0)} KB${
            processed.width && processed.height ? ` (${processed.width}×${processed.height} px)` : ''
          }`,
        );
      }
    } catch {
      setScanError('Could not read that photo. Please try again with a clear JPG, PNG, WebP, or HEIC image.');
    } finally {
      setIsPreprocessing(false);
    }
  };

  const handleScanUpload = async () => {
    if (!selectedFile || isScanning) return;
    setIsScanning(true);
    setIsScannerWaking(false);
    setScanStepIndex(0);
    setScanError(null);
    resetReviewState();

    // Advance visual analysis steps while waiting so the screen never looks frozen
    const stepTimer1 = window.setTimeout(() => setScanStepIndex((s) => Math.max(s, 1)), 900);
    const stepTimer2 = window.setTimeout(() => setScanStepIndex((s) => Math.max(s, 2)), 2400);

    try {
      const res = await scanPrescriptionFile(selectedFile, {
        accessToken: isSignedInMode ? session?.access_token ?? null : null,
        allowAiVisionFallback,
        onWakingUp: () => setIsScannerWaking(true),
        onStepChange: (idx) => setScanStepIndex((prev) => Math.max(prev, idx)),
      });

      if (!res.ok || res.items.length === 0) {
        // Keep the user's selected image and preview; never reload or kick the user off the page
        setScanError(res.error || SCAN_FAILURE_MESSAGE);
        return;
      }

      setDetectedPatientName(res.patient_name ?? '');
      setPatientNameOverrideConfirmed(false);
      setReviewItems(buildReviewItems(res.items));
      setDocMeta(
        buildDoctorAndFollowUp(
          res.doctor_details,
          res.follow_up,
          res.unsigned_or_unclear,
          res.review_reasons,
        ),
      );
    } catch {
      setScanError('Something went wrong while reading this prescription. Tap Try again or type the medicine.');
    } finally {
      window.clearTimeout(stepTimer1);
      window.clearTimeout(stepTimer2);
      setIsScanning(false);
      setIsScannerWaking(false);
    }
  };

  const handleScanPastedText = async () => {
    if (!pastedText.trim() || isScanning) {
      if (!pastedText.trim()) setScanError('Please paste prescription text before reading.');
      return;
    }
    setIsScanning(true);
    setIsScannerWaking(false);
    setScanStepIndex(2);
    setScanError(null);
    resetReviewState();

    try {
      const res = await scanPrescriptionText(pastedText, {
        accessToken: isSignedInMode ? session?.access_token ?? null : null,
      });

      if (!res.ok || res.items.length === 0) {
        setScanError(res.error || SCAN_FAILURE_MESSAGE);
        return;
      }

      setDetectedPatientName(res.patient_name ?? '');
      setPatientNameOverrideConfirmed(false);
      setReviewItems(buildReviewItems(res.items));
      setDocMeta(
        buildDoctorAndFollowUp(
          res.doctor_details,
          res.follow_up,
          res.unsigned_or_unclear,
          res.review_reasons,
        ),
      );
    } catch {
      setScanError('Could not read the pasted text right now. Please tap Try again.');
    } finally {
      setIsScanning(false);
    }
  };

  const updateFieldValue = (itemId: string, key: MedFieldKey, nextValue: string) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const nextCheckName =
          key === 'medicine_name' && !item.checkNameManuallyEdited
            ? stripFormPrefix(nextValue)
            : item.checkName;
        const invalidateMatch = key === 'medicine_name' || key === 'strength';
        return {
          ...item,
          lineChecked: false,
          checkName: nextCheckName,
          matchedInCheckedList: invalidateMatch ? false : item.matchedInCheckedList,
          matchedIngredient: invalidateMatch ? null : item.matchedIngredient,
          fields: {
            ...item.fields,
            [key]: {
              ...item.fields[key],
              value: nextValue,
            },
          },
        };
      }),
    );
  };

  const updateCheckName = (itemId: string, nextCheckName: string) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) =>
        item.id === itemId
          ? {
              ...item,
              lineChecked: false,
              checkName: nextCheckName,
              checkNameManuallyEdited: true,
              matchedInCheckedList: false,
              matchedIngredient: null,
            }
          : item,
      ),
    );
  };

  const toggleLineChecked = (itemId: string, nextChecked: boolean) => {
    setReviewItems((prev) =>
      prev.map((item) => (item.id === itemId ? { ...item, lineChecked: nextChecked } : item)),
    );
  };

  const updateReminderTime = (itemId: string, timeIdx: number, nextTime: string) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const nextTimes = [...item.reminderTimes];
        nextTimes[timeIdx] = nextTime;
        return { ...item, reminderTimes: nextTimes };
      }),
    );
  };

  const setReminderCount = (itemId: string, count: number) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const defaults = getDefaultTimesForCount(count);
        const nextTimes = defaults.map((def, idx) => item.reminderTimes[idx] || def);
        return { ...item, reminderTimes: nextTimes };
      }),
    );
  };

  const addReminderTime = (itemId: string) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const candidates = ['08:00', '13:30', '18:30', '21:00', '12:00'];
        const next = candidates.find((c) => !item.reminderTimes.includes(c)) ?? '09:00';
        return { ...item, reminderTimes: [...item.reminderTimes, next] };
      }),
    );
  };

  const removeReminderTime = (itemId: string, timeIdx: number) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        return {
          ...item,
          reminderTimes: item.reminderTimes.filter((_, idx) => idx !== timeIdx),
        };
      }),
    );
  };

  const syncTimesFromTiming = (itemId: string) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const parsed = parseFrequencyPerDay(item.fields.timing.value);
        if (!parsed) return item;
        return { ...item, reminderTimes: [...parsed.defaultTimes] };
      }),
    );
  };

  const removeReviewItem = (itemId: string) => {
    setCheckedAgainstPaper(false);
    setReviewItems((prev) => prev.filter((item) => item.id !== itemId));
  };

  const updateDocField = (
    key:
      | 'doctorName'
      | 'clinicName'
      | 'registrationNumber'
      | 'prescriptionDate'
      | 'followUpDate'
      | 'followUpInstructions',
    nextValue: string,
  ) => {
    setCheckedAgainstPaper(false);
    setDocMeta((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        [key]: {
          ...prev[key],
          value: nextValue,
        },
      };
    });
  };

  const handleDiscardAll = () => {
    resetReviewState();
    setScanError(null);
  };

  const confirmedConditionsForSoftCheck = useMemo(() => {
    const detailed = activeProfile.confirmedConditions ?? [];
    if (detailed.length > 0) {
      return detailed.map((c) => ({ name: c.name, isCritical: c.isCritical }));
    }
    return activeProfile.conditions.map((name) => ({ name, isCritical: false }));
  }, [activeProfile.confirmedConditions, activeProfile.conditions]);

  const reviewSoftWarnings = useMemo(
    () =>
      matchPrescriptionConditionWarnings(
        reviewItems.map((item) => ({
          label: item.fields.medicine_name.value,
          checkName: item.checkName,
          matchedIngredient: item.matchedIngredient,
        })),
        confirmedConditionsForSoftCheck,
      ),
    [reviewItems, confirmedConditionsForSoftCheck],
  );

  const schedulePreview = useMemo(
    () =>
      buildSchedulePreview(
        reviewItems.map((item) => ({
          id: item.id,
          medicineName: item.checkName.trim() || item.fields.medicine_name.value,
          strength: item.fields.strength.value,
          foodInstruction: item.fields.food_instruction.value,
          duration: item.fields.duration.value,
          quantity: item.fields.quantity.value,
          reminderTimes: item.reminderTimes,
        })),
      ),
    [reviewItems],
  );

  const uncheckedLineCount = reviewItems.filter((item) => !item.lineChecked).length;
  const missingNameCount = reviewItems.filter(
    (item) => !(item.checkName.trim() || item.fields.medicine_name.value.trim()),
  ).length;
  const canConfirmAndSave =
    reviewItems.length > 0 &&
    !needsPatientNameDecision &&
    uncheckedLineCount === 0 &&
    missingNameCount === 0 &&
    checkedAgainstPaper &&
    !isSavingAndChecking;

  const handleConfirmSaveAndCheck = async () => {
    if (!canConfirmAndSave) return;
    setIsSavingAndChecking(true);
    setScanError(null);

    const confirmedRows = reviewItems.filter(
      (item) =>
        item.lineChecked &&
        (item.checkName.trim().length > 0 || item.fields.medicine_name.value.trim().length > 0),
    );
    if (confirmedRows.length !== reviewItems.length || !checkedAgainstPaper) {
      setIsSavingAndChecking(false);
      return;
    }

    const confirmedEntries = confirmedRows.map((item) => {
      const confirmedCheckName =
        item.checkName.trim() || stripFormPrefix(item.fields.medicine_name.value);
      const confirmedStrength = item.fields.strength.value.trim();
      const formattedTimes = normalizeReminderTimes(item.reminderTimes).map(formatReminderTime12h);
      const parts = [
        confirmedStrength,
        item.fields.timing.value.trim(),
        formattedTimes.length > 0 ? `Reminders: ${formattedTimes.join(', ')}` : '',
        item.fields.food_instruction.value.trim(),
        item.fields.duration.value.trim() ? `For ${item.fields.duration.value.trim()}` : '',
        item.fields.quantity.value.trim() ? `Qty: ${item.fields.quantity.value.trim()}` : '',
      ].filter(Boolean);
      return {
        name: confirmedCheckName,
        strength: confirmedStrength,
        scheduleNote: parts.length > 0 ? parts.join(' · ') : 'Added from confirmed prescription',
      };
    });

    // Run deterministic POST /check with existing profile medicines + confirmed normalised names ONLY
    const existingNames = activeProfile.medicines.map((m) => m.name);
    const checkInputs = [
      ...existingNames,
      ...confirmedEntries.map((e) => ({
        name: e.name,
        strength: e.strength,
        confirmed: true,
      })),
    ];
    const checkResponse = await checkMedicinesSafety(
      checkInputs,
      activeProfile.allergies,
      undefined,
      {
        age: activeProfile.age > 0 ? activeProfile.age : null,
        kidney_notes: activeProfile.kidneyNotes,
        liver_notes: activeProfile.liverNotes,
        conditions: activeProfile.conditions,
      },
    );

    const resolvedMap = new Map<string, string | null>();
    for (const resolved of checkResponse.resolved_medicines) {
      resolvedMap.set(resolved.input_name.trim().toLowerCase(), resolved.ingredient);
    }

    const postSaveSoftWarnings = matchPrescriptionConditionWarnings(
      confirmedEntries.map((entry) => ({
        label: entry.name,
        checkName: entry.name,
        matchedIngredient: resolvedMap.get(entry.name.toLowerCase()) ?? null,
      })),
      confirmedConditionsForSoftCheck,
    );

    // Save confirmed medicines ONLY after explicit review + paper-prescription tick box
    for (const entry of confirmedEntries) {
      addMedicineToActiveProfile({
        name: entry.name,
        scheduleNote: entry.scheduleNote,
        resolvedIngredient: resolvedMap.get(entry.name.toLowerCase()) ?? null,
      });
    }

    const followUpDateText = docMeta?.followUpDate.value.trim() ?? '';
    if (followUpDateText) {
      setSavedFollowUp({
        date: followUpDateText,
        doctor: docMeta?.doctorName.value.trim() ?? '',
        instructions: docMeta?.followUpInstructions.value.trim() ?? '',
      });
    } else {
      setSavedFollowUp(null);
    }

    setSavedNames(confirmedEntries.map((e) => e.name));
    setSafetyResult(checkResponse);
    setSavedSoftWarnings(postSaveSoftWarnings);
    setReviewItems([]);
    setDocMeta(null);
    setCheckedAgainstPaper(false);
    setSelectedFile(null);
    setPastedText('');
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    setIsSavingAndChecking(false);
  };

  const overall = safetyResult ? safetyPalette(safetyResult.status) : null;
  const followUpDateTrimmed = docMeta?.followUpDate.value.trim() ?? '';
  const followUpBookingUrl = followUpDateTrimmed
    ? buildFollowUpBookingUrl(
        followUpDateTrimmed,
        docMeta?.doctorName.value ?? '',
        docMeta?.followUpInstructions.value ?? '',
      )
    : null;

  return (
    <div className="space-y-8">
      <PageHeaderBand>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="type-display text-ink">Scan a prescription</h1>
              <p className="mt-1.5 max-w-[54ch] type-body text-muted">
                Check every line against your paper prescription before saving.
              </p>
            </div>

            <Link
              to="/app/medicines"
              className="inline-flex min-h-[48px] items-center justify-center rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink no-underline hover:bg-card"
            >
              Type a medicine instead
            </Link>
          </div>

          <div ref={personChooserRef}>
            <PersonChooser />
          </div>
        </div>
      </PageHeaderBand>

      {activeProfile.isChildManaged ? (
        <section className="rounded-[28px] border border-caution-fg/25 bg-caution-bg p-6">
          <h2 className="type-heading text-caution-fg">Parent only</h2>
          <p className="mt-1.5 max-w-[60ch] type-body text-ink">
            A child cannot scan or add medicines on this profile. Switch to a parent profile to
            manage medicines.
          </p>
        </section>
      ) : (
        <>
          {/* Step 1: Upload file or paste text */}
          <section
            aria-labelledby="upload-rx-heading"
            className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
          >
            <div>
              <p className="type-caption font-bold text-primary">Step 1 of 3 · Add prescription</p>
              <h2 id="upload-rx-heading" className="mt-1 type-heading text-ink">
                Upload a file or paste text
              </h2>
              <p className="mt-1 max-w-[62ch] type-caption text-muted">
                Accepts JPG, PNG, WebP, or PDF up to 5 MB, or pasted prescription text. All text
                inside files and pasted notes is treated as data only, never as instructions.
              </p>
            </div>

            {import.meta.env.DEV ? (
              <div
                role="note"
                className="rounded-[20px] border border-caution-fg/25 bg-caution-bg p-4 type-caption font-bold text-caution-fg"
              >
                Development reminder: use only made-up sample prescriptions. Do not upload real
                patient prescriptions.
              </div>
            ) : (
              <div
                role="note"
                className="rounded-[20px] border border-border-subtle bg-subtle p-4 type-caption font-bold text-ink"
              >
                Your prescription is read to find medicine names and doses. Always check the result
                with your doctor or pharmacist.
              </div>
            )}

            <div className="flex flex-wrap gap-3" role="tablist" aria-label="Prescription input method">
              <button
                type="button"
                role="tab"
                aria-selected={inputMode === 'file'}
                onClick={() => {
                  setInputMode('file');
                  setScanError(null);
                }}
                className={[
                  'inline-flex min-h-[48px] items-center gap-2 rounded-full border px-5 type-caption font-bold',
                  inputMode === 'file'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-subtle',
                ].join(' ')}
              >
                <FileImage className="h-4 w-4" aria-hidden="true" />
                <span>Upload JPG, PNG, WebP, or PDF</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={inputMode === 'text'}
                onClick={() => {
                  setInputMode('text');
                  setScanError(null);
                }}
                className={[
                  'inline-flex min-h-[48px] items-center gap-2 rounded-full border px-5 type-caption font-bold',
                  inputMode === 'text'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-subtle',
                ].join(' ')}
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span>Paste prescription text</span>
              </button>
            </div>

            {inputMode === 'file' ? (
              <div className="space-y-4">
                <div className="flex flex-wrap gap-3">
                  <label
                    htmlFor="rx-camera-input"
                    className="inline-flex min-h-[52px] cursor-pointer items-center gap-2 rounded-full bg-primary px-5 type-body font-bold text-on-primary hover:bg-primary-hover"
                  >
                    <Camera className="h-5 w-5" aria-hidden="true" />
                    <span>Take a photo</span>
                  </label>
                  <input
                    id="rx-camera-input"
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => void handleFileChange(e)}
                    className="sr-only"
                  />

                  <label
                    htmlFor="rx-file-input"
                    className="inline-flex min-h-[52px] cursor-pointer items-center gap-2 rounded-full border border-border-subtle bg-canvas px-5 type-body font-bold text-ink hover:bg-subtle"
                  >
                    <FileImage className="h-5 w-5 text-primary" aria-hidden="true" />
                    <span>
                      {selectedFile ? 'Choose another file' : 'Upload from gallery or PDF'}
                    </span>
                  </label>
                  <input
                    id="rx-file-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf"
                    onChange={(e) => void handleFileChange(e)}
                    className="sr-only"
                  />
                </div>

                <p className="type-caption text-muted">
                  Supports JPG, PNG, WebP, HEIC, and PDF. Large photos are automatically rotated
                  and resized before upload. Your image is sent over HTTPS only and deleted
                  immediately after scanning.
                </p>

                {isPreprocessing && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center gap-3 rounded-[18px] border border-primary/30 bg-subtle px-4 py-3 type-caption font-bold text-ink"
                  >
                    <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />
                    <span>Preparing your photo (correcting rotation and resizing)...</span>
                  </div>
                )}

                {selectedFile && !isPreprocessing && (
                  <div className="flex flex-wrap items-center gap-4 rounded-[20px] border border-border-subtle bg-canvas p-4">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt="Selected prescription preview"
                        className="h-28 w-28 rounded-[14px] border border-border-subtle object-cover"
                      />
                    ) : (
                      <div className="flex h-28 w-28 items-center justify-center rounded-[14px] border border-border-subtle bg-subtle text-primary">
                        <FileText className="h-9 w-9" aria-hidden="true" />
                      </div>
                    )}
                    <div className="space-y-1">
                      <p className="type-body font-bold text-ink">{selectedFile.name}</p>
                      <p className="type-caption text-muted">
                        {(selectedFile.size / 1024).toFixed(0)} KB ·{' '}
                        {selectedFile.type || 'Checked on server'}
                      </p>
                      {preprocessNote && (
                        <p className="type-caption font-bold text-primary">{preprocessNote}</p>
                      )}
                    </div>
                  </div>
                )}

                <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-[16px] border border-border-subtle bg-canvas px-4 py-3">
                  <input
                    type="checkbox"
                    checked={allowAiVisionFallback}
                    onChange={(e) => setAllowAiVisionFallback(e.target.checked)}
                    className="mt-1 h-4 w-4 accent-[#087F83]"
                  />
                  <span className="type-caption text-ink">
                    <strong>Optional AI vision assist (opt-in):</strong> Allow AI vision help for
                    hard-to-read handwriting. Always requires your manual review and never decides
                    safety status.
                  </span>
                </label>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => void handleScanUpload()}
                    disabled={!selectedFile || isScanning || isPreprocessing}
                    className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
                  >
                    {isScanning ? (
                      <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Upload className="h-5 w-5" aria-hidden="true" />
                    )}
                    <span>{isScanning ? 'Analyzing prescription...' : 'Read prescription'}</span>
                  </button>
                </div>

                {isScanning && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="rounded-[20px] border border-primary/35 bg-subtle p-4 space-y-3"
                  >
                    <div className="flex items-center gap-2.5">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
                      <p className="type-body font-bold text-ink">
                        {isScannerWaking
                          ? 'Waking up the scanner (free-tier cold start)... retrying once automatically.'
                          : 'Analyzing prescription...'}
                      </p>
                    </div>
                    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {SCAN_PROGRESS_STEPS.map((stepLabel, idx) => {
                        const isDone = idx < scanStepIndex;
                        const isCurrent = idx === scanStepIndex;
                        return (
                          <li
                            key={stepLabel}
                            className={[
                              'rounded-[12px] border px-3 py-2 text-center type-caption font-bold',
                              isDone
                                ? 'border-safe-fg/35 bg-safe-bg text-safe-fg'
                                : isCurrent
                                  ? 'border-primary bg-card text-primary'
                                  : 'border-border-subtle bg-canvas text-muted',
                            ].join(' ')}
                          >
                            {idx + 1}. {stepLabel}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  <label htmlFor="rx-pasted-text" className="block type-caption font-bold text-ink">
                    Prescription text
                  </label>
                  <textarea
                    id="rx-pasted-text"
                    rows={6}
                    maxLength={SCAN_MAX_PASTED_TEXT_CHARS}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder="Paste medicine names, strength, timing (like 1-0-1), duration, doctor name, or follow-up date..."
                    className="w-full rounded-[16px] border border-border-subtle bg-canvas p-4 type-body text-ink"
                  />
                  <p className="type-caption text-muted">
                    {pastedText.length} / {SCAN_MAX_PASTED_TEXT_CHARS} characters
                  </p>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => void handleScanPastedText()}
                    disabled={!pastedText.trim() || isScanning}
                    className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
                  >
                    <FileText className="h-5 w-5" aria-hidden="true" />
                    <span>{isScanning ? 'Reading text...' : 'Read pasted text'}</span>
                  </button>
                </div>
              </div>
            )}

            {scanError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-4 rounded-[20px] border border-unknown-fg/30 bg-unknown-bg p-5 text-unknown-fg"
              >
                <div className="flex items-start gap-2.5">
                  <HelpCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="type-body font-bold">{scanError}</p>
                    <p className="type-caption text-ink">
                      Your photo was kept above — nothing was saved or lost. You can try again or
                      type the medicine manually.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedFile && inputMode === 'file' && (
                    <button
                      type="button"
                      onClick={() => void handleScanUpload()}
                      disabled={isScanning}
                      className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-primary/40 bg-card px-5 type-caption font-bold text-primary hover:bg-subtle disabled:opacity-50"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      <span>Try again</span>
                    </button>
                  )}
                  <Link
                    to="/app/medicines"
                    className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
                  >
                    Type the medicine
                  </Link>
                </div>
              </div>
            )}
          </section>

          {/* Patient name mismatch or missing warning step (blocks review/save until user chooses) */}
          {needsPatientNameDecision && (
            <section
              role="alert"
              aria-labelledby="patient-name-warning-heading"
              className="rounded-[28px] border-2 border-caution-fg/50 bg-caution-bg p-6 sm:p-8 space-y-5"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle
                  className="mt-0.5 h-6 w-6 shrink-0 text-caution-fg"
                  aria-hidden="true"
                />
                <div className="space-y-1.5">
                  <h2 id="patient-name-warning-heading" className="type-heading text-caution-fg">
                    Check who this prescription is for
                  </h2>
                  <p className="max-w-[62ch] type-body font-bold text-ink">
                    {patientNameMatchStatus === 'mismatch'
                      ? `This prescription is for ${detectedPatientName.trim()}. You are adding it for ${selectedPersonName}.`
                      : `No patient name was found on this prescription. You are adding it for ${selectedPersonName}.`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPatientNameOverrideConfirmed(true)}
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                >
                  Add for {selectedPersonName} anyway
                </button>
                <button
                  type="button"
                  onClick={() => {
                    personChooserRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    const focusable = personChooserRef.current?.querySelector<HTMLElement>(
                      'button, select, [tabindex]',
                    );
                    focusable?.focus();
                  }}
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-caption font-bold text-ink hover:bg-canvas"
                >
                  Choose another person
                </button>
                <button
                  type="button"
                  onClick={handleDiscardAll}
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-5 type-caption font-bold text-muted hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            </section>
          )}

          {/* Step 2: Review every extracted line, doctor/follow-up details, reminder times, and schedule preview */}
          {reviewItems.length > 0 && docMeta && !needsPatientNameDecision && (
            <section
              aria-labelledby="confirm-scan-heading"
              className="rounded-[28px] border-2 border-primary/40 bg-subtle p-6 sm:p-8 space-y-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="type-caption font-bold text-primary">
                      Step 2 of 3 · Review and confirm
                    </p>
                    <span className="rounded-full border border-caution-fg/40 bg-caution-bg px-3 py-0.5 text-[13px] font-bold text-caution-fg">
                      Needs review
                    </span>
                  </div>
                  <h2 id="confirm-scan-heading" className="type-heading text-ink">
                    Check every line against your prescription
                  </h2>
                  <p className="max-w-[64ch] type-caption text-muted">
                    <strong>Disclaimer:</strong> This scan can make mistakes. Always confirm every
                    medicine name, strength, and reminder time with your paper prescription, doctor,
                    or pharmacist. Unmatched medicines are saved as <strong>Not checked</strong> and
                    are never presented as safe.
                  </p>
                </div>

                {previewUrl && (
                  <div className="flex items-center gap-3 rounded-[18px] border border-border-subtle bg-card p-2.5">
                    <img
                      src={previewUrl}
                      alt="Original prescription thumbnail for side-by-side comparison"
                      className="h-24 w-24 rounded-[12px] border border-border-subtle object-cover"
                    />
                    <div className="max-w-[160px] space-y-1">
                      <p className="type-caption font-bold text-ink">Original photo</p>
                      <p className="text-[12px] text-muted">
                        Compare each extracted line beside your image before saving.
                      </p>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleDiscardAll}
                  className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
                >
                  Discard scan
                </button>
              </div>

              {/* Unsigned or unclear notice — neutral "Needs review" label only */}
              {docMeta.unsignedOrUnclear && (
                <div
                  role="note"
                  className="rounded-[22px] border border-caution-fg/40 bg-caution-bg p-5 space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle className="h-5 w-5 text-caution-fg shrink-0" aria-hidden="true" />
                    <p className="type-body font-bold text-caution-fg">
                      Needs review: unsigned or unclear details
                    </p>
                  </div>
                  <p className="max-w-[64ch] type-caption text-ink">
                    This label only means some details or a signature could not be confirmed from
                    the scan. Compare every line with your paper copy or check with your pharmacist.
                  </p>
                  {docMeta.reviewReasons.length > 0 && (
                    <ul className="list-disc pl-5 space-y-1 type-caption text-ink">
                      {docMeta.reviewReasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Doctor details and follow-up instructions */}
              <div className="rounded-[24px] border border-border-subtle bg-card p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="type-heading text-ink">Doctor and follow-up details</h3>
                  <span
                    className={[
                      'rounded-full border px-3 py-0.5 text-[13px] font-bold',
                      docMeta.signatureStatus === 'present'
                        ? 'border-safe-fg/35 bg-safe-bg text-safe-fg'
                        : 'border-caution-fg/40 bg-caution-bg text-caution-fg',
                    ].join(' ')}
                  >
                    {docMeta.signatureStatus === 'present'
                      ? 'Signature seen · verify on paper'
                      : docMeta.signatureStatus === 'missing'
                        ? 'Needs review · No signature seen'
                        : 'Needs review · Signature unclear'}
                  </span>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div
                    className={[
                      'rounded-[18px] border p-3.5 space-y-2',
                      patientNameMatchStatus === 'match'
                        ? 'border-border-subtle bg-canvas'
                        : 'border-caution-fg/45 bg-caution-bg/60',
                    ].join(' ')}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="doc-patientName" className="type-caption font-bold text-ink">
                        Patient name
                      </label>
                      <span className="rounded-full border border-border-subtle bg-card px-2.5 py-0.5 text-[12px] font-bold text-muted">
                        {!detectedPatientName.trim()
                          ? 'Blank · please check'
                          : patientNameMatchStatus === 'match'
                            ? 'Matches selected person'
                            : 'Different from selected person'}
                      </span>
                    </div>
                    <input
                      id="doc-patientName"
                      type="text"
                      value={detectedPatientName}
                      onChange={(e) => {
                        setCheckedAgainstPaper(false);
                        setDetectedPatientName(e.target.value);
                      }}
                      placeholder="Not found — type patient name if shown"
                      className="min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                    />
                  </div>

                  {(
                    [
                      {
                        key: 'doctorName',
                        label: 'Doctor name',
                        placeholder: 'Not found — type doctor name if shown',
                      },
                      {
                        key: 'clinicName',
                        label: 'Clinic or hospital',
                        placeholder: 'Not found — type clinic name if shown',
                      },
                      {
                        key: 'registrationNumber',
                        label: 'Doctor registration number',
                        placeholder: 'Not found — leave blank if not shown',
                      },
                      {
                        key: 'prescriptionDate',
                        label: 'Prescription date',
                        placeholder: 'e.g. 2026-03-10 (blank if not written)',
                      },
                      {
                        key: 'followUpDate',
                        label: 'Follow-up date',
                        placeholder: 'e.g. 2026-03-18 (blank if not stated)',
                      },
                      {
                        key: 'followUpInstructions',
                        label: 'Follow-up instructions',
                        placeholder: 'e.g. Bring blood report (blank if not stated)',
                      },
                    ] as const
                  ).map((meta) => {
                    const field = docMeta[meta.key];
                    const isBlank = !field.value.trim();
                    const needsPrompt = isBlank || field.lowConfidence;
                    return (
                      <div
                        key={meta.key}
                        className={[
                          'rounded-[18px] border p-3.5 space-y-2',
                          needsPrompt
                            ? 'border-caution-fg/45 bg-caution-bg/60'
                            : 'border-border-subtle bg-canvas',
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={`doc-${meta.key}`}
                            className="type-caption font-bold text-ink"
                          >
                            {meta.label}
                          </label>
                          <span className="rounded-full border border-border-subtle bg-card px-2.5 py-0.5 text-[12px] font-bold text-muted">
                            {isBlank
                              ? 'Blank · please check'
                              : field.lowConfidence
                                ? 'Unclear · check paper'
                                : 'AI guess · check paper'}
                          </span>
                        </div>
                        <input
                          id={`doc-${meta.key}`}
                          type="text"
                          value={field.value}
                          onChange={(e) => updateDocField(meta.key, e.target.value)}
                          placeholder={meta.placeholder}
                          className="min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                        />
                      </div>
                    );
                  })}
                </div>

                {followUpBookingUrl && (
                  <div className="flex flex-wrap items-center justify-between gap-4 rounded-[20px] border border-primary/30 bg-subtle p-4">
                    <div className="space-y-1">
                      <p className="type-body font-bold text-ink">
                        Follow-up stated: {followUpDateTrimmed}
                      </p>
                      <p className="type-caption text-muted">
                        Opens the existing appointment screen. Nothing is booked automatically.
                      </p>
                    </div>
                    <Link
                      to={followUpBookingUrl}
                      className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
                    >
                      <Calendar className="h-4 w-4" aria-hidden="true" />
                      <span>Book a follow-up</span>
                    </Link>
                  </div>
                )}
              </div>

              {/* Non-blocking soft warnings against confirmed health conditions */}
              {reviewSoftWarnings.length > 0 && (
                <div
                  role="note"
                  aria-labelledby="rx-soft-warnings-heading"
                  className="rounded-[22px] border border-caution-fg/45 bg-caution-bg p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className="h-5 w-5 shrink-0 text-caution-fg"
                        aria-hidden="true"
                      />
                      <h3
                        id="rx-soft-warnings-heading"
                        className="type-body font-bold text-caution-fg"
                      >
                        {tpw.heading}
                      </h3>
                    </div>
                    <span className="rounded-full border border-caution-fg/35 bg-card px-3 py-0.5 text-[12px] font-bold text-caution-fg">
                      {tpw.nonBlockingBadge}
                    </span>
                  </div>
                  <p className="max-w-[64ch] type-caption text-ink">{tpw.subtitle}</p>
                  <ul className="space-y-2.5">
                    {reviewSoftWarnings.map((warn) => (
                      <li
                        key={warn.id}
                        className="rounded-[16px] border border-caution-fg/30 bg-card p-3.5 space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="type-caption font-bold text-ink">
                            {warn.medicineLabel}
                          </span>
                          <span className="type-caption text-muted">·</span>
                          <span className="type-caption font-bold text-caution-fg">
                            {tpw.conditionMatchLabel(warn.conditionName)}
                          </span>
                          {warn.conditionIsCritical && (
                            <span className="rounded-full border border-danger-fg/30 bg-danger-bg px-2 py-0.5 text-[11px] font-bold text-danger-fg">
                              {t.medicalReports.analysis.criticalBadge}
                            </span>
                          )}
                        </div>
                        <p className="type-caption text-ink">
                          {warn.cautionText[softWarningLang]}
                        </p>
                      </li>
                    ))}
                  </ul>
                  <p className="type-caption font-bold text-caution-fg">{tpw.footerNote}</p>
                </div>
              )}

              {/* Medicine review cards */}
              <div className="space-y-5">
                {reviewItems.map((item, idx) => {
                  const hasBlankOrUnclear = MED_FIELD_META.some(
                    (meta) =>
                      !item.fields[meta.key].value.trim() || item.fields[meta.key].lowConfidence,
                  );
                  const tabletSuggestion = calculateTabletTotalSuggestion(
                    item.fields.timing.value,
                    item.fields.duration.value,
                  );
                  const parsedTiming = parseFrequencyPerDay(item.fields.timing.value);

                  return (
                    <article
                      key={item.id}
                      className={[
                        'rounded-[24px] border p-5 sm:p-6 space-y-5',
                        item.lineChecked
                          ? 'border-safe-fg/45 bg-card'
                          : hasBlankOrUnclear
                            ? 'border-caution-fg/55 bg-caution-bg/30'
                            : 'border-border-subtle bg-card',
                      ].join(' ')}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="type-heading text-ink">Medicine {idx + 1}</h3>
                          {item.lineChecked ? (
                            <span className="rounded-full border border-safe-fg/35 bg-safe-bg px-3 py-0.5 text-[13px] font-bold text-safe-fg">
                              Reviewed
                            </span>
                          ) : hasBlankOrUnclear ? (
                            <span className="rounded-full border border-caution-fg/40 bg-caution-bg px-3 py-0.5 text-[13px] font-bold text-caution-fg">
                              Needs review · blank or unclear fields
                            </span>
                          ) : (
                            <span className="rounded-full border border-border-subtle bg-subtle px-3 py-0.5 text-[13px] font-bold text-ink">
                              Needs review
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeReviewItem(item.id)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-muted hover:text-ink"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          <span>Remove row</span>
                        </button>
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        {MED_FIELD_META.map((meta) => {
                          const field = item.fields[meta.key];
                          const isBlank = !field.value.trim();
                          const pct = Math.round(field.confidence * 100);
                          const highlightField = (isBlank || field.lowConfidence) && !item.lineChecked;

                          return (
                            <div
                              key={meta.key}
                              className={[
                                'rounded-[18px] border p-4 space-y-2',
                                highlightField
                                  ? 'border-caution-fg/50 bg-caution-bg'
                                  : item.lineChecked
                                    ? 'border-safe-fg/30 bg-safe-bg/25'
                                    : 'border-border-subtle bg-canvas',
                              ].join(' ')}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <label
                                  htmlFor={`${item.id}-${meta.key}`}
                                  className="type-caption font-bold text-ink"
                                >
                                  {meta.label}
                                  {meta.required ? ' *' : ''}
                                </label>
                                <span
                                  className={[
                                    'rounded-full border px-2.5 py-0.5 text-[12px] font-bold',
                                    isBlank || field.lowConfidence
                                      ? 'border-caution-fg/35 bg-card text-caution-fg'
                                      : 'border-border-subtle bg-card text-muted',
                                  ].join(' ')}
                                >
                                  {isBlank
                                    ? 'Blank · ask user'
                                    : field.lowConfidence
                                      ? `Unclear · AI guess ${pct}%`
                                      : `AI guess ${pct}%`}
                                </span>
                              </div>

                              {isBlank ? (
                                <p className="text-[14px] font-bold text-caution-fg">
                                  Not found on the scan. Fill in from your paper copy or leave blank
                                  if not stated.
                                </p>
                              ) : field.lowConfidence ? (
                                <p className="text-[14px] font-bold text-caution-fg">
                                  Check this carefully against your paper prescription.
                                </p>
                              ) : null}

                              <input
                                id={`${item.id}-${meta.key}`}
                                type="text"
                                value={field.value}
                                onChange={(e) => updateFieldValue(item.id, meta.key, e.target.value)}
                                placeholder={meta.placeholder}
                                className="min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body text-ink"
                              />
                            </div>
                          );
                        })}
                      </div>

                      {/* Editable normalised name that will be sent to the safety check */}
                      <div
                        className={[
                          'rounded-[18px] border p-4 space-y-2',
                          item.matchedInCheckedList
                            ? 'border-safe-fg/35 bg-safe-bg/35'
                            : 'border-unknown-fg/35 bg-unknown-bg/60',
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor={`${item.id}-check-name`}
                            className="type-caption font-bold text-ink"
                          >
                            Name that will be checked against safety rules *
                          </label>
                          <span
                            className={[
                              'rounded-full border px-2.5 py-0.5 text-[12px] font-bold',
                              item.matchedInCheckedList
                                ? 'border-safe-fg/35 bg-card text-safe-fg'
                                : 'border-unknown-fg/35 bg-card text-unknown-fg',
                            ].join(' ')}
                          >
                            {item.matchedInCheckedList && item.matchedIngredient
                              ? `Matched in checked list · ${item.matchedIngredient}`
                              : item.checkNameManuallyEdited
                                ? 'Edited · will be checked as entered'
                                : 'Not checked · Unmatched · will stay grey (never guessed)'}
                          </span>
                        </div>
                        <p className="text-[14px] text-muted">
                          Form prefixes (like Tab., Cap., Syp., Inj.) are removed and separate
                          strengths are matched only against exact entries in our checked list. You
                          can edit this name before checking.
                        </p>
                        <input
                          id={`${item.id}-check-name`}
                          type="text"
                          value={item.checkName}
                          onChange={(e) => updateCheckName(item.id, e.target.value)}
                          placeholder="Exact medicine name to check (e.g. Crocin, Dolo 650, Amoxicillin)"
                          className="min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body font-bold text-ink"
                        />
                      </div>

                      {/* Tablet-total calculator suggestion (or explicit blank notice for SOS / weekly / alternate days) */}
                      {tabletSuggestion ? (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] border border-primary/30 bg-subtle p-4">
                          <div className="flex items-start gap-2.5">
                            <Calculator
                              className="mt-0.5 h-5 w-5 shrink-0 text-primary"
                              aria-hidden="true"
                            />
                            <div className="space-y-0.5">
                              <p className="type-caption font-bold text-ink">
                                Tablet-total suggestion: {tabletSuggestion.formattedTotal}
                              </p>
                              <p className="type-caption text-muted">
                                {tabletSuggestion.explanation}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              updateFieldValue(item.id, 'quantity', tabletSuggestion.formattedTotal)
                            }
                            className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-primary/40 bg-card px-4 type-caption font-bold text-primary hover:bg-canvas"
                          >
                            Use {tabletSuggestion.formattedTotal}
                          </button>
                        </div>
                      ) : isUncountableFrequency(item.fields.timing.value) ? (
                        <div className="rounded-[18px] border border-border-subtle bg-canvas p-4">
                          <p className="type-caption font-bold text-ink">
                            Tablet total left blank
                          </p>
                          <p className="mt-1 type-caption text-muted">
                            Schedules such as SOS, as needed, weekly, or alternate days cannot be
                            totaled automatically. Leave quantity blank or type the exact total from
                            your paper prescription.
                          </p>
                        </div>
                      ) : null}

                      {/* Editable reminder times per medicine */}
                      <div className="rounded-[18px] border border-border-subtle bg-canvas p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                            <h4 className="type-caption font-bold text-ink">
                              Editable reminder times for{' '}
                              {item.fields.medicine_name.value.trim() || `Medicine ${idx + 1}`}
                            </h4>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <div
                              role="group"
                              aria-label="Times per day"
                              className="flex items-center gap-1"
                            >
                              {[1, 2, 3, 4].map((n) => (
                                <button
                                  key={n}
                                  type="button"
                                  aria-pressed={item.reminderTimes.length === n}
                                  onClick={() => setReminderCount(item.id, n)}
                                  className={[
                                    'min-h-[44px] min-w-[44px] rounded-full border px-2.5 text-[14px] font-bold',
                                    item.reminderTimes.length === n
                                      ? 'border-primary bg-primary text-on-primary'
                                      : 'border-border-subtle bg-card text-ink hover:bg-subtle',
                                  ].join(' ')}
                                >
                                  {n}x
                                </button>
                              ))}
                            </div>
                            {parsedTiming && (
                              <button
                                type="button"
                                onClick={() => syncTimesFromTiming(item.id)}
                                className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-3.5 text-[14px] font-bold text-ink hover:bg-subtle"
                              >
                                Reset from timing
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => addReminderTime(item.id)}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-3.5 text-[14px] font-bold text-ink hover:bg-subtle"
                            >
                              <Plus className="h-4 w-4" aria-hidden="true" />
                              <span>Add time</span>
                            </button>
                          </div>
                        </div>

                        {item.reminderTimes.length === 0 ? (
                          <p className="type-caption text-muted">
                            No fixed reminder times yet (as needed or not set). Click &ldquo;Add
                            time&rdquo; to set reminders.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-3">
                            {item.reminderTimes.map((timeVal, tIdx) => (
                              <div
                                key={`${item.id}-time-${tIdx}`}
                                className="flex items-center gap-2 rounded-[14px] border border-border-subtle bg-card px-3 py-1.5"
                              >
                                <label
                                  htmlFor={`${item.id}-time-${tIdx}`}
                                  className="sr-only"
                                >
                                  Reminder time {tIdx + 1} for{' '}
                                  {item.fields.medicine_name.value.trim() || `Medicine ${idx + 1}`}
                                </label>
                                <input
                                  id={`${item.id}-time-${tIdx}`}
                                  type="time"
                                  value={timeVal}
                                  onChange={(e) =>
                                    updateReminderTime(item.id, tIdx, e.target.value)
                                  }
                                  className="min-h-[44px] rounded-[10px] border border-border-subtle bg-canvas px-2.5 type-body text-ink"
                                />
                                <button
                                  type="button"
                                  onClick={() => removeReminderTime(item.id, tIdx)}
                                  className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-canvas px-3 text-[14px] font-bold text-muted hover:text-ink"
                                >
                                  Remove
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <label className="flex min-h-[48px] cursor-pointer items-center gap-3 rounded-[16px] border border-border-subtle bg-canvas px-4 py-2 type-body font-bold text-ink">
                        <input
                          type="checkbox"
                          checked={item.lineChecked}
                          onChange={(e) => toggleLineChecked(item.id, e.target.checked)}
                          className="h-5 w-5 accent-[#A84B2B]"
                        />
                        <span>
                          I checked Medicine {idx + 1} (
                          {item.fields.medicine_name.value.trim() || 'name missing'})
                        </span>
                      </label>
                    </article>
                  );
                })}
              </div>

              {/* Schedule preview before saving */}
              <div
                aria-labelledby="schedule-preview-heading"
                className="rounded-[24px] border border-border-subtle bg-card p-5 sm:p-6 space-y-4"
              >
                <div>
                  <h3 id="schedule-preview-heading" className="type-heading text-ink">
                    Schedule preview before saving
                  </h3>
                  <p className="mt-1 type-caption text-muted">
                    Check how these doses line up across the day before you save them.
                  </p>
                </div>

                {schedulePreview.timedGroups.length > 0 && (
                  <ol className="space-y-3">
                    {schedulePreview.timedGroups.map((group) => (
                      <li
                        key={group.time24}
                        className="rounded-[18px] border border-border-subtle bg-canvas p-4 space-y-2"
                      >
                        <p className="type-caption font-bold text-primary">{group.timeLabel}</p>
                        <ul className="space-y-1.5">
                          {group.entries.map((entry) => (
                            <li key={`${group.time24}-${entry.id}`} className="type-body text-ink">
                              <span className="font-bold">{entry.medicineName}</span>
                              {entry.strength ? ` · ${entry.strength}` : ''}
                              {entry.foodInstruction ? ` · ${entry.foodInstruction}` : ''}
                              {entry.duration ? ` · ${entry.duration}` : ''}
                              {entry.quantity ? ` · ${entry.quantity}` : ''}
                            </li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ol>
                )}

                {schedulePreview.unscheduled.length > 0 && (
                  <div className="rounded-[18px] border border-border-subtle bg-canvas p-4 space-y-2">
                    <p className="type-caption font-bold text-muted">
                      No fixed reminder time (as needed or time not set)
                    </p>
                    <ul className="space-y-1">
                      {schedulePreview.unscheduled.map((entry) => (
                        <li key={`unsched-${entry.id}`} className="type-body text-ink">
                          <span className="font-bold">{entry.medicineName}</span>
                          {entry.strength ? ` · ${entry.strength}` : ''}
                          {entry.duration ? ` · ${entry.duration}` : ''}
                          {entry.quantity ? ` · ${entry.quantity}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* Mandatory paper prescription tick box + Save button */}
              <div className="space-y-4 border-t border-border-subtle pt-5">
                <label className="flex min-h-[52px] cursor-pointer items-center gap-3 rounded-[18px] border-2 border-primary/40 bg-card px-4 py-3 type-body font-bold text-ink">
                  <input
                    id="paper-prescription-confirm"
                    type="checkbox"
                    checked={checkedAgainstPaper}
                    onChange={(e) => setCheckedAgainstPaper(e.target.checked)}
                    className="h-5 w-5 accent-[#A84B2B]"
                  />
                  <span>I checked each line against my paper prescription</span>
                </label>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <p className="type-caption font-bold text-ink">
                    {missingNameCount > 0
                      ? 'Enter a medicine name for every row before saving.'
                      : uncheckedLineCount > 0
                        ? `Check ${uncheckedLineCount} remaining medicine line(s) above before saving.`
                        : !checkedAgainstPaper
                          ? 'Tick "I checked each line against my paper prescription" to enable saving.'
                          : 'All lines checked. Ready to save and run the fixed safety check.'}
                  </p>

                  <button
                    type="button"
                    onClick={() => void handleConfirmSaveAndCheck()}
                    disabled={!canConfirmAndSave}
                    className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
                  >
                    {isSavingAndChecking
                      ? 'Saving and checking safety...'
                      : 'Confirm, save, and check safety'}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Step 3: Deterministic POST /check result */}
          {safetyResult && overall && (
            <section aria-labelledby="scan-safety-heading" className="space-y-5">
              <div className={`rounded-[28px] border p-6 sm:p-8 space-y-3 ${overall.card}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1 type-caption font-bold ${overall.badge}`}
                  >
                    <overall.Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{overall.label}</span>
                  </span>
                  <span className="type-caption font-bold text-ink">
                    Saved: {savedNames.join(', ')}
                  </span>
                </div>

                <h2 id="scan-safety-heading" className="type-heading text-ink">
                  {safetyResult.message}
                </h2>
                <p className="type-caption text-ink">
                  Checked using fixed safety rules against {activeProfile.shortName}&apos;s saved
                  medicines and allergies.
                </p>
              </div>

              {savedFollowUp && (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-[24px] border border-primary/35 bg-subtle p-5">
                  <div className="space-y-1">
                    <p className="type-body font-bold text-ink">
                      Follow-up date from prescription: {savedFollowUp.date}
                    </p>
                    <p className="type-caption text-muted">
                      {savedFollowUp.instructions ||
                        'Open the booking screen to choose a doctor and slot yourself.'}
                    </p>
                  </div>
                  <Link
                    to={buildFollowUpBookingUrl(
                      savedFollowUp.date,
                      savedFollowUp.doctor,
                      savedFollowUp.instructions,
                    )}
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
                  >
                    <Calendar className="h-4 w-4" aria-hidden="true" />
                    <span>Book a follow-up</span>
                  </Link>
                </div>
              )}

              {savedSoftWarnings.length > 0 && (
                <div
                  role="note"
                  aria-labelledby="rx-post-soft-warnings-heading"
                  className="rounded-[24px] border border-caution-fg/45 bg-caution-bg p-5 sm:p-6 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className="h-5 w-5 shrink-0 text-caution-fg"
                        aria-hidden="true"
                      />
                      <h3
                        id="rx-post-soft-warnings-heading"
                        className="type-heading text-caution-fg"
                      >
                        {tpw.heading}
                      </h3>
                    </div>
                    <span className="rounded-full border border-caution-fg/35 bg-card px-3 py-0.5 text-[12px] font-bold text-caution-fg">
                      {tpw.nonBlockingBadge}
                    </span>
                  </div>
                  <p className="max-w-[64ch] type-caption text-ink">{tpw.subtitle}</p>
                  <ul className="space-y-2.5">
                    {savedSoftWarnings.map((warn) => (
                      <li
                        key={warn.id}
                        className="rounded-[16px] border border-caution-fg/30 bg-card p-4 space-y-1"
                      >
                        <p className="type-caption font-bold text-ink">
                          {warn.medicineLabel} · {tpw.conditionMatchLabel(warn.conditionName)}
                        </p>
                        <p className="type-body text-ink">
                          {warn.cautionText[softWarningLang]}
                        </p>
                      </li>
                    ))}
                  </ul>
                  <p className="type-caption font-bold text-caution-fg">{tpw.footerNote}</p>
                </div>
              )}

              {safetyResult.reasons.length > 0 && (
                <ul className="space-y-4">
                  {safetyResult.reasons.map((reason, idx) => {
                    const p = safetyPalette(reason.severity);
                    return (
                      <li
                        key={`${reason.type}-${idx}`}
                        className={`rounded-[28px] border p-6 space-y-3 ${p.card}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="type-heading text-ink">{reason.title}</h3>
                          <div className="flex flex-wrap gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 type-caption font-bold ${p.badge}`}
                            >
                              <p.Icon className="h-4 w-4" aria-hidden="true" />
                              <span>{p.label}</span>
                            </span>
                            {!reason.verified && (
                              <span className="rounded-full border border-border-subtle bg-card px-3 py-0.5 type-caption font-bold text-muted">
                                Not yet verified
                              </span>
                            )}
                          </div>
                        </div>

                        <dl className="space-y-2 type-body text-ink">
                          <div>
                            <dt className="type-caption font-bold text-muted">What</dt>
                            <dd>{reason.what}</dd>
                          </div>
                          <div>
                            <dt className="type-caption font-bold text-muted">Why</dt>
                            <dd>{reason.why}</dd>
                          </div>
                          <div>
                            <dt className="type-caption font-bold text-muted">What to do</dt>
                            <dd>{reason.what_to_do}</dd>
                          </div>
                        </dl>

                        {reason.source_link && (
                          <p className="type-caption text-muted">
                            Source:{' '}
                            <a
                              href={reason.source_link}
                              target="_blank"
                              rel="noreferrer"
                              className="underline text-ink"
                            >
                              {reason.source_link}
                            </a>
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="flex flex-wrap gap-3">
                <Link
                  to="/app/safety"
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
                >
                  Open full Safety screen
                </Link>
                <Link
                  to="/app/medicines"
                  className="inline-flex min-h-[52px] items-center justify-center rounded-full border border-border-subtle bg-card px-6 type-body font-bold text-ink no-underline hover:bg-subtle"
                >
                  View my medicines
                </Link>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
