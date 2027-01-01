import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  INITIAL_DEMO_PROFILES,
  type PatientProfile,
  type ProfileMedicine,
} from '../data/demoProfiles';
import { useAppSettings } from './AppSettingsContext';
import { useAuth } from './AuthContext';
import { supabase } from '../lib/supabase';
import { isSessionExpiredError, withTimeout } from '../lib/plainErrors';
import { formatMedicineLineText } from '../lib/formatMedicineText';
import {
  HEALTH_CONDITIONS_CHANGED_EVENT,
  loadConfirmedConditionsForPerson,
  mergeConfirmedConditions,
  type ConfirmedConditionItem,
} from '../lib/confirmedHealthProfile';
import {
  buildOfflineSnapshot,
  readOfflineSnapshot,
  saveOfflineSnapshot,
} from '../lib/remindersAndOffline';
import { toLocalDateKey } from '../lib/historyStats';

interface DemoFamilyContextValue {
  isSignedInMode: boolean;
  profiles: PatientProfile[];
  activeProfile: PatientProfile;
  setActiveProfileId: (id: string) => void;
  updateActiveProfile: (updates: Partial<PatientProfile>) => void;
  addMedicineToActiveProfile: (medicine: Omit<ProfileMedicine, 'id'>) => void;
  removeMedicineFromActiveProfile: (medicineId: string) => void;
}

const DemoFamilyContext = createContext<DemoFamilyContextValue | null>(null);

function formatMedicineLine(med: ProfileMedicine): string {
  const cleanedNote = formatMedicineLineText(med.scheduleNote);
  return cleanedNote ? `${med.name} — ${cleanedNote}` : med.name;
}

function readLocalIsMinor(userId: string): boolean {
  try {
    return localStorage.getItem(`paracetamol.profileIsMinor.${userId}`) === 'true';
  } catch {
    return false;
  }
}

export function buildEmptySignedInProfile(
  userId: string,
  fullName: string,
  role: string,
): PatientProfile {
  const cleanedName = fullName.trim();
  const shortName = cleanedName.split(/\s+/)[0] || 'You';
  return {
    id: userId,
    shortName,
    fullName: cleanedName || 'Your profile',
    age: 0,
    roleLabel: role === 'caregiver' ? 'Caregiver' : 'Patient',
    isChildManaged: false,
    isMinor: false,
    city: '',
    bloodGroup: '',
    weightKg: '',
    allergies: [],
    conditions: [],
    confirmedConditions: [],
    kidneyNotes: '',
    liverNotes: '',
    medicines: [],
    currentMedicines: [],
    emergencyContactName: '',
    emergencyContactRelation: '',
    emergencyContactPhone: '',
    isReadOnlyShared: false,
    ownerUserId: userId,
    childProfileId: null,
    shareProfile: true,
    shareRecords: true,
  };
}

export function DemoFamilyProvider({ children }: { children: ReactNode }) {
  const { announce } = useAppSettings();
  const { user, profile: authProfile, role, handleSessionExpired } = useAuth();

  const isSignedInMode = Boolean(user && supabase && role !== 'doctor' && role !== 'admin');

  const [demoProfiles, setDemoProfiles] = useState<PatientProfile[]>(INITIAL_DEMO_PROFILES);
  const [activeDemoId, setActiveDemoId] = useState<string>(INITIAL_DEMO_PROFILES[0].id);

  const [signedInProfiles, setSignedInProfiles] = useState<PatientProfile[]>([]);
  const [activeSignedInId, setActiveSignedInId] = useState<string>('');
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Refresh confirmed conditions when MedicalReportsPage / ReviewPanel updates them
  useEffect(() => {
    const onConditionsChanged = () => setRefreshTick((n) => n + 1);
    window.addEventListener(HEALTH_CONDITIONS_CHANGED_EVENT, onConditionsChanged);
    return () => {
      window.removeEventListener(HEALTH_CONDITIONS_CHANGED_EVENT, onConditionsChanged);
    };
  }, []);

  // Load signed-in user's profile, own child profiles, and approved shared family members
  useEffect(() => {
    if (!isSignedInMode || !user || !supabase) {
      setSignedInProfiles([]);
      setActiveSignedInId('');
      return;
    }

    const client = supabase;
    let cancelled = false;
    const base = buildEmptySignedInProfile(
      user.id,
      authProfile?.full_name ?? '',
      role || 'patient',
    );
    setSignedInProfiles((prev) => (prev.length > 0 ? prev : [base]));
    setActiveSignedInId((prev) => prev || user.id);

    void (async () => {
      try {
        const [
          { data: healthRow, error: healthErr },
          { data: medRows, error: medErr },
          selfConfirmedRes,
          { data: childRows },
          { data: sharedLinks },
        ] = await withTimeout(
          Promise.all([
            client
              .from('patient_profiles')
              .select('*')
              .eq('user_id', user.id)
              .maybeSingle(),
            client
              .from('medicines')
              .select('id, name, schedule_note, resolved_ingredient')
              .eq('patient_user_id', user.id)
              .order('created_at', { ascending: true }),
            loadConfirmedConditionsForPerson({
              targetUserId: user.id,
              familyMemberId: null,
            }),
            client
              .from('child_profiles')
              .select('id, full_name, age, allergies, conditions, notes')
              .eq('parent_user_id', user.id)
              .order('created_at', { ascending: true }),
            client
              .from('family_members')
              .select(
                'id, patient_user_id, share_profile, share_medicines, share_records, status',
              )
              .eq('caregiver_user_id', user.id)
              .eq('status', 'approved'),
          ]),
          12000,
        );

        if (cancelled) return;

        if (
          isSessionExpiredError(healthErr) ||
          isSessionExpiredError(medErr) ||
          selfConfirmedRes.sessionExpired
        ) {
          void handleSessionExpired();
          return;
        }

        const medicines: ProfileMedicine[] = (medRows ?? []).map((row) => ({
          id: String(row.id),
          name: String(row.name),
          scheduleNote: formatMedicineLineText(String(row.schedule_note || '')),
          resolvedIngredient: (row.resolved_ingredient as string | null) ?? null,
        }));

        const manualSelfConditions = Array.isArray(healthRow?.conditions)
          ? (healthRow.conditions as string[])
          : [];
        const selfReportLookup = new Map(
          selfConfirmedRes.items
            .filter((item) => item.reportId && item.reportTitle)
            .map((item) => [
              item.reportId as string,
              { title: item.reportTitle as string, report_date: item.reportDate ?? '' },
            ]),
        );
        const mergedSelf = mergeConfirmedConditions(
          selfConfirmedRes.items.map((item) => ({
            id: item.id,
            name: item.name,
            status: 'confirmed',
            is_critical: item.isCritical,
            source: item.source === 'profile' ? 'manual' : item.source,
            report_id: item.reportId,
            confirmed_at: item.confirmedAt,
          })),
          manualSelfConditions,
          selfReportLookup,
        );

        const selfProfile: PatientProfile = {
          ...base,
          age: typeof healthRow?.age === 'number' ? healthRow.age : 0,
          isMinor:
            typeof healthRow?.is_minor === 'boolean'
              ? healthRow.is_minor
              : readLocalIsMinor(user.id),
          city: String(healthRow?.city || ''),
          bloodGroup: String(healthRow?.blood_group || ''),
          weightKg: String(healthRow?.weight_kg || ''),
          allergies: Array.isArray(healthRow?.allergies) ? (healthRow.allergies as string[]) : [],
          conditions: mergedSelf.names,
          confirmedConditions: mergedSelf.detailed,
          kidneyNotes: String(healthRow?.kidney_notes || ''),
          liverNotes: String(healthRow?.liver_notes || ''),
          emergencyContactName: String(healthRow?.emergency_contact_name || ''),
          emergencyContactRelation: String(healthRow?.emergency_contact_relation || ''),
          emergencyContactPhone: String(healthRow?.emergency_contact_phone || ''),
          medicines,
          currentMedicines: medicines.map(formatMedicineLine),
        };

        // Cache self profile (with confirmedConditions) for offline emergency card
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          const existingSnap = readOfflineSnapshot();
          const snap = buildOfflineSnapshot({
            profile: selfProfile,
            todayDateKey: existingSnap?.todayDateKey || toLocalDateKey(new Date()),
            todayStates: [],
            isDemo: false,
          });
          if (existingSnap && existingSnap.profile.id === selfProfile.id) {
            snap.todaySchedule = existingSnap.todaySchedule;
          }
          saveOfflineSnapshot(snap);
        }

        // Build own child profiles with their confirmed conditions
        const childProfiles: PatientProfile[] = await Promise.all(
          (childRows ?? []).map(async (child) => {
            const childId = String(child.id);
            const fullName = String(child.full_name || 'Child');
            const shortName = fullName.split(/\s+/)[0] || fullName;
            const childConfirmed = await loadConfirmedConditionsForPerson({
              targetUserId: user.id,
              familyMemberId: childId,
            });
            const childReportLookup = new Map(
              childConfirmed.items
                .filter((item) => item.reportId && item.reportTitle)
                .map((item) => [
                  item.reportId as string,
                  { title: item.reportTitle as string, report_date: item.reportDate ?? '' },
                ]),
            );
            const mergedChild = mergeConfirmedConditions(
              childConfirmed.items.map((item) => ({
                id: item.id,
                name: item.name,
                status: 'confirmed',
                is_critical: item.isCritical,
                source: item.source === 'profile' ? 'manual' : item.source,
                report_id: item.reportId,
                confirmed_at: item.confirmedAt,
              })),
              Array.isArray(child.conditions) ? (child.conditions as string[]) : [],
              childReportLookup,
            );
            return {
              id: `child:${childId}`,
              shortName,
              fullName,
              age: typeof child.age === 'number' ? child.age : 0,
              roleLabel: 'Child',
              isChildManaged: true,
              city: selfProfile.city,
              bloodGroup: '',
              weightKg: '',
              allergies: Array.isArray(child.allergies) ? (child.allergies as string[]) : [],
              conditions: mergedChild.names,
              confirmedConditions: mergedChild.detailed,
              kidneyNotes: '',
              liverNotes: '',
              medicines: [],
              currentMedicines: [],
              emergencyContactName: selfProfile.fullName,
              emergencyContactRelation: 'Parent',
              emergencyContactPhone: selfProfile.emergencyContactPhone,
              isReadOnlyShared: false,
              ownerUserId: user.id,
              childProfileId: childId,
              shareProfile: true,
              shareRecords: true,
            };
          }),
        );

        // Build approved shared family member profiles (strictly read-only, respecting share flags)
        const eligibleLinks = (sharedLinks ?? []).filter(
          (link) =>
            String(link.patient_user_id) !== user.id &&
            (Boolean(link.share_profile) || Boolean(link.share_records)),
        );

        const sharedProfiles: PatientProfile[] = [];
        if (eligibleLinks.length > 0) {
          const sharedUserIds = Array.from(
            new Set(eligibleLinks.map((l) => String(l.patient_user_id))),
          );
          const { data: sharedNames } = await withTimeout(
            client.from('profiles').select('id, full_name').in('id', sharedUserIds),
            8000,
          );
          const nameById = new Map<string, string>();
          for (const row of sharedNames ?? []) {
            nameById.set(String(row.id), String(row.full_name || 'Family member'));
          }

          for (const link of eligibleLinks) {
            const patientId = String(link.patient_user_id);
            const shareProfile = Boolean(link.share_profile);
            const shareRecords = Boolean(link.share_records);
            const shareMeds = Boolean(link.share_medicines);

            const [pRes, mRes, cRes] = await Promise.all([
              shareProfile || shareRecords
                ? client
                    .from('patient_profiles')
                    .select('*')
                    .eq('user_id', patientId)
                    .maybeSingle()
                : Promise.resolve({ data: null }),
              shareMeds
                ? client
                    .from('medicines')
                    .select('id, name, schedule_note, resolved_ingredient')
                    .eq('patient_user_id', patientId)
                    .order('created_at', { ascending: true })
                : Promise.resolve({ data: [] }),
              loadConfirmedConditionsForPerson({
                targetUserId: patientId,
                familyMemberId: null,
              }),
            ]);

            const pRow = pRes.data as Record<string, unknown> | null;
            const sharedMeds: ProfileMedicine[] = ((mRes.data ?? []) as Record<string, unknown>[]).map(
              (m) => ({
                id: String(m.id),
                name: String(m.name),
                scheduleNote: formatMedicineLineText(String(m.schedule_note || '')),
                resolvedIngredient: (m.resolved_ingredient as string | null) ?? null,
              }),
            );

            const sharedRepLookup = new Map(
              cRes.items
                .filter((item) => item.reportId && item.reportTitle)
                .map((item) => [
                  item.reportId as string,
                  { title: item.reportTitle as string, report_date: item.reportDate ?? '' },
                ]),
            );
            const mergedShared = mergeConfirmedConditions(
              cRes.items.map((item) => ({
                id: item.id,
                name: item.name,
                status: 'confirmed',
                is_critical: item.isCritical,
                source: item.source === 'profile' ? 'manual' : item.source,
                report_id: item.reportId,
                confirmed_at: item.confirmedAt,
              })),
              Array.isArray(pRow?.conditions) ? (pRow.conditions as string[]) : [],
              sharedRepLookup,
            );

            const fullName = nameById.get(patientId) || 'Family member';
            const shortName = fullName.split(/\s+/)[0] || fullName;

            sharedProfiles.push({
              id: `shared:${patientId}`,
              shortName,
              fullName,
              age: typeof pRow?.age === 'number' ? (pRow.age as number) : 0,
              roleLabel: 'Shared family (read-only)',
              isChildManaged: false,
              city: String(pRow?.city || ''),
              bloodGroup: String(pRow?.blood_group || ''),
              weightKg: String(pRow?.weight_kg || ''),
              allergies: Array.isArray(pRow?.allergies) ? (pRow.allergies as string[]) : [],
              conditions: mergedShared.names,
              confirmedConditions: mergedShared.detailed,
              kidneyNotes: String(pRow?.kidney_notes || ''),
              liverNotes: String(pRow?.liver_notes || ''),
              medicines: sharedMeds,
              currentMedicines: sharedMeds.map(formatMedicineLine),
              emergencyContactName: String(pRow?.emergency_contact_name || ''),
              emergencyContactRelation: String(pRow?.emergency_contact_relation || ''),
              emergencyContactPhone: String(pRow?.emergency_contact_phone || ''),
              isReadOnlyShared: true,
              ownerUserId: patientId,
              childProfileId: null,
              shareProfile,
              shareRecords,
            });
          }
        }

        if (cancelled) return;
        const allProfiles = [selfProfile, ...childProfiles, ...sharedProfiles];
        setSignedInProfiles(allProfiles);
        setActiveSignedInId((prev) =>
          allProfiles.some((p) => p.id === prev) ? prev : selfProfile.id,
        );
      } catch {
        // Keep base profile rendered cleanly if Supabase is slow or unreachable
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isSignedInMode, user, authProfile?.full_name, role, handleSessionExpired, refreshTick]);

  const profiles = useMemo(
    () => (isSignedInMode && signedInProfiles.length > 0 ? signedInProfiles : demoProfiles),
    [isSignedInMode, signedInProfiles, demoProfiles],
  );

  const activeProfile = useMemo(() => {
    if (isSignedInMode && signedInProfiles.length > 0) {
      return signedInProfiles.find((p) => p.id === activeSignedInId) ?? signedInProfiles[0];
    }
    return demoProfiles.find((p) => p.id === activeDemoId) ?? demoProfiles[0];
  }, [isSignedInMode, signedInProfiles, activeSignedInId, demoProfiles, activeDemoId]);

  const setActiveProfileId = useCallback(
    (id: string) => {
      if (isSignedInMode) {
        const target = signedInProfiles.find((p) => p.id === id);
        if (!target) return;
        setActiveSignedInId(id);
        announce(`Switched active profile to ${target.shortName}.`);
        return;
      }
      const target = demoProfiles.find((p) => p.id === id);
      if (!target) return;
      setActiveDemoId(id);
      announce(`Switched active profile to ${target.shortName}, age ${target.age}.`);
    },
    [isSignedInMode, signedInProfiles, demoProfiles, announce],
  );

  const updateActiveProfile = useCallback(
    (updates: Partial<PatientProfile>) => {
      if (isSignedInMode && user && supabase) {
        if (activeProfile.isReadOnlyShared || activeProfile.childProfileId) {
          return;
        }
        const client = supabase;
        setSignedInProfiles((prev) =>
          prev.map((item) => {
            if (item.id !== user.id) return item;
            const nextManualConditions = updates.conditions ?? item.conditions;
            const reportConfirmed: ConfirmedConditionItem[] = (
              item.confirmedConditions ?? []
            ).filter((c) => c.source !== 'profile');
            const repLookup = new Map(
              reportConfirmed
                .filter((c) => c.reportId && c.reportTitle)
                .map((c) => [
                  c.reportId as string,
                  { title: c.reportTitle as string, report_date: c.reportDate ?? '' },
                ]),
            );
            const merged = mergeConfirmedConditions(
              reportConfirmed.map((c) => ({
                id: c.id,
                name: c.name,
                status: 'confirmed',
                is_critical: c.isCritical,
                source: c.source === 'profile' ? 'manual' : c.source,
                report_id: c.reportId,
                confirmed_at: c.confirmedAt,
              })),
              nextManualConditions,
              repLookup,
            );

            const next: PatientProfile = {
              ...item,
              ...updates,
              conditions: merged.names,
              confirmedConditions: merged.detailed,
            };

            // Refresh offline emergency snapshot immediately whenever profile/conditions change
            const existingSnap = readOfflineSnapshot();
            const refreshedSnap = buildOfflineSnapshot({
              profile: next,
              todayDateKey: existingSnap?.todayDateKey || toLocalDateKey(new Date()),
              todayStates: [],
              isDemo: false,
            });
            if (existingSnap && existingSnap.profile.id === next.id) {
              refreshedSnap.todaySchedule = existingSnap.todaySchedule;
            }
            saveOfflineSnapshot(refreshedSnap);

            void client.from('patient_profiles').upsert(
              {
                user_id: user.id,
                blood_group: next.bloodGroup,
                weight_kg: next.weightKg,
                allergies: next.allergies,
                conditions: nextManualConditions,
                kidney_notes: next.kidneyNotes,
                liver_notes: next.liverNotes,
                emergency_contact_name: next.emergencyContactName,
                emergency_contact_relation: next.emergencyContactRelation,
                emergency_contact_phone: next.emergencyContactPhone,
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'user_id' },
            );
            return next;
          }),
        );
        announce('Health profile saved to your account.');
        return;
      }

      setDemoProfiles((prev) =>
        prev.map((profile) =>
          profile.id === activeDemoId ? { ...profile, ...updates } : profile,
        ),
      );
      announce('Health profile updated (demo data).');
    },
    [isSignedInMode, user, activeProfile.isReadOnlyShared, activeProfile.childProfileId, activeDemoId, announce],
  );

  const addMedicineToActiveProfile = useCallback(
    (medicine: Omit<ProfileMedicine, 'id'>) => {
      if (isSignedInMode && user && supabase) {
        if (activeProfile.isReadOnlyShared || activeProfile.childProfileId) {
          return;
        }
        const tempId = `temp-${Date.now()}`;
        const optimistic: ProfileMedicine = { ...medicine, id: tempId };

        setSignedInProfiles((prev) =>
          prev.map((item) => {
            if (item.id !== user.id) return item;
            const nextMeds = [...item.medicines, optimistic];
            return {
              ...item,
              medicines: nextMeds,
              currentMedicines: nextMeds.map(formatMedicineLine),
            };
          }),
        );

        void supabase
          .from('medicines')
          .insert({
            patient_user_id: user.id,
            name: medicine.name,
            schedule_note: medicine.scheduleNote,
            resolved_ingredient: medicine.resolvedIngredient ?? null,
          })
          .select('id')
          .single()
          .then(({ data }) => {
            if (!data?.id) return;
            setSignedInProfiles((prev) =>
              prev.map((item) => {
                if (item.id !== user.id) return item;
                const nextMeds = item.medicines.map((m) =>
                  m.id === tempId ? { ...m, id: String(data.id) } : m,
                );
                return {
                  ...item,
                  medicines: nextMeds,
                  currentMedicines: nextMeds.map(formatMedicineLine),
                };
              }),
            );
          });

        announce(`Saved ${medicine.name} to your account.`);
        return;
      }

      const newEntry: ProfileMedicine = {
        ...medicine,
        id: `${activeDemoId}-med-${Date.now()}`,
      };
      setDemoProfiles((prev) =>
        prev.map((profile) => {
          if (profile.id !== activeDemoId || profile.isChildManaged) return profile;
          const nextMedicines = [...profile.medicines, newEntry];
          return {
            ...profile,
            medicines: nextMedicines,
            currentMedicines: nextMedicines.map(formatMedicineLine),
          };
        }),
      );
      announce(`Added ${medicine.name} to ${activeProfile.shortName}'s medicines.`);
    },
    [
      isSignedInMode,
      user,
      activeProfile.isReadOnlyShared,
      activeProfile.childProfileId,
      activeProfile.shortName,
      activeDemoId,
      announce,
    ],
  );

  const removeMedicineFromActiveProfile = useCallback(
    (medicineId: string) => {
      if (isSignedInMode && user && supabase) {
        if (activeProfile.isReadOnlyShared || activeProfile.childProfileId) {
          return;
        }
        setSignedInProfiles((prev) =>
          prev.map((item) => {
            if (item.id !== user.id) return item;
            const nextMeds = item.medicines.filter((m) => m.id !== medicineId);
            return {
              ...item,
              medicines: nextMeds,
              currentMedicines: nextMeds.map(formatMedicineLine),
            };
          }),
        );

        if (!medicineId.startsWith('temp-')) {
          void supabase
            .from('medicines')
            .delete()
            .eq('id', medicineId)
            .eq('patient_user_id', user.id);
        }

        announce('Removed medicine from your account.');
        return;
      }

      setDemoProfiles((prev) =>
        prev.map((profile) => {
          if (profile.id !== activeDemoId || profile.isChildManaged) return profile;
          const nextMedicines = profile.medicines.filter((m) => m.id !== medicineId);
          return {
            ...profile,
            medicines: nextMedicines,
            currentMedicines: nextMedicines.map(formatMedicineLine),
          };
        }),
      );
      announce('Removed medicine from list.');
    },
    [
      isSignedInMode,
      user,
      activeProfile.isReadOnlyShared,
      activeProfile.childProfileId,
      activeDemoId,
      announce,
    ],
  );

  const value = useMemo<DemoFamilyContextValue>(
    () => ({
      isSignedInMode,
      profiles,
      activeProfile,
      setActiveProfileId,
      updateActiveProfile,
      addMedicineToActiveProfile,
      removeMedicineFromActiveProfile,
    }),
    [
      isSignedInMode,
      profiles,
      activeProfile,
      setActiveProfileId,
      updateActiveProfile,
      addMedicineToActiveProfile,
      removeMedicineFromActiveProfile,
    ],
  );

  return (
    <DemoFamilyContext.Provider value={value}>{children}</DemoFamilyContext.Provider>
  );
}

export function useDemoFamily() {
  const ctx = useContext(DemoFamilyContext);
  if (!ctx) {
    throw new Error('useDemoFamily must be used inside DemoFamilyProvider');
  }
  return ctx;
}
