import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useDemoFamily } from './DemoFamilyContext';
import {
  checkMedicinesSafety,
  type SafetyCheckResponse,
} from '../lib/safetyApi';

interface SafetyCheckContextValue {
  result: SafetyCheckResponse | null;
  isLoading: boolean;
  refreshCheck: () => Promise<void>;
}

const SafetyCheckContext = createContext<SafetyCheckContextValue | null>(null);

function buildOfflineGreySafetyResult(medicines: string[]): SafetyCheckResponse {
  return {
    status: 'grey',
    message: 'Offline — safety check unavailable',
    backendReachable: false,
    reasons: [
      {
        type: 'unknown',
        severity: 'grey',
        title: 'Offline — safety check could not run',
        what: 'Your device is currently offline, so Paracetamol cannot check these medicines right now.',
        why: 'Paracetamol never shows an older cached safety result as current.',
        what_to_do:
          'Reconnect to the internet to run a fresh fixed-rule safety check, or ask a doctor or pharmacist.',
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

export function SafetyCheckProvider({ children }: { children: ReactNode }) {
  const { activeProfile } = useDemoFamily();
  const [result, setResult] = useState<SafetyCheckResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const medicineNamesKey = activeProfile.medicines.map((m) => m.name).join('|');
  const allergiesKey = activeProfile.allergies.join('|');
  const conditionsKey = activeProfile.conditions.join('|');
  const patientContextKey = `${activeProfile.age}|${activeProfile.kidneyNotes}|${activeProfile.liverNotes}|${conditionsKey}`;
  const medNamesRef = useRef<string[]>([]);
  medNamesRef.current = activeProfile.medicines.map((m) => m.name);

  const runCheck = useCallback(
    async (signal?: AbortSignal) => {
      const medNames = activeProfile.medicines.map((m) => m.name);
      // Never show a stale safety result when offline — immediately switch to Grey
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setResult(buildOfflineGreySafetyResult(medNames));
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      const response = await checkMedicinesSafety(
        medNames,
        activeProfile.allergies,
        signal,
        {
          age: activeProfile.age > 0 ? activeProfile.age : null,
          kidney_notes: activeProfile.kidneyNotes,
          liver_notes: activeProfile.liverNotes,
          conditions: activeProfile.conditions,
        },
      );
      if (!signal?.aborted) {
        setResult(response);
        setIsLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProfile.id, medicineNamesKey, allergiesKey, patientContextKey],
  );

  useEffect(() => {
    const controller = new AbortController();
    void runCheck(controller.signal);

    const handleOffline = () => {
      setResult(buildOfflineGreySafetyResult(medNamesRef.current));
      setIsLoading(false);
    };
    const handleOnline = () => {
      void runCheck();
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      controller.abort();
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [runCheck]);

  const refreshCheck = useCallback(async () => {
    await runCheck();
  }, [runCheck]);

  const value = useMemo<SafetyCheckContextValue>(
    () => ({
      result,
      isLoading,
      refreshCheck,
    }),
    [result, isLoading, refreshCheck],
  );

  return (
    <SafetyCheckContext.Provider value={value}>
      {children}
    </SafetyCheckContext.Provider>
  );
}

export function useSafetyCheck() {
  const ctx = useContext(SafetyCheckContext);
  if (!ctx) {
    throw new Error('useSafetyCheck must be used inside SafetyCheckProvider');
  }
  return ctx;
}
