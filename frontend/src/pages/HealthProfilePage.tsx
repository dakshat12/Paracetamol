import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand } from '../components/layout/PageHeaderBand';
import { getTranslation } from '../i18n';
import { supabase } from '../lib/supabase';
import { formatDateKeyReadable } from '../lib/historyStats';
import { isSessionExpiredError, toPlainServiceError, withTimeout } from '../lib/plainErrors';

const PROFILE_UPDATES_STORAGE_KEY = 'paracetamol.profileUpdates.v1';

export interface ProfileUpdateEntry {
  id: string;
  profileId: string;
  dateKey: string;
  readableDate: string;
  summary: string;
  createdAt: string;
}

function getTodayDateKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function readProfileUpdatesForProfile(profileId: string): ProfileUpdateEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PROFILE_UPDATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ProfileUpdateEntry[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && entry.profileId === profileId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

function appendProfileUpdate(profileId: string, summary: string): void {
  if (typeof localStorage === 'undefined' || !summary.trim()) return;
  const dateKey = getTodayDateKey();
  const entry: ProfileUpdateEntry = {
    id: `prof-upd-${Date.now()}`,
    profileId,
    dateKey,
    readableDate: formatDateKeyReadable(dateKey),
    summary: summary.trim(),
    createdAt: new Date().toISOString(),
  };
  try {
    const raw = localStorage.getItem(PROFILE_UPDATES_STORAGE_KEY);
    const existing = raw ? (JSON.parse(raw) as ProfileUpdateEntry[]) : [];
    const next = [entry, ...(Array.isArray(existing) ? existing : [])].slice(0, 200);
    localStorage.setItem(PROFILE_UPDATES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function hasRealOrganNote(note: string | undefined): boolean {
  const cleaned = (note ?? '').trim().toLowerCase();
  if (!cleaned) return false;
  if (
    cleaned === 'none' ||
    cleaned === 'not recorded' ||
    cleaned.startsWith('no known kidney') ||
    cleaned.startsWith('no known liver') ||
    cleaned.startsWith('no kidney condition') ||
    cleaned.startsWith('no liver condition')
  ) {
    return false;
  }
  return true;
}

function computeAgeFromDob(dobStr: string): number | null {
  if (!dobStr) return null;
  const parts = dobStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  const [year, month, day] = parts;
  const today = new Date();
  let age = today.getFullYear() - year;
  const monthDiff = today.getMonth() + 1 - month;
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < day)) {
    age -= 1;
  }
  if (age < 0 || age > 130) return null;
  return age;
}

function normalizeListCompare(items: string[]): string {
  return items
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join('|');
}

function readPendingOrSavedIsMinor(userId: string | undefined, profileIsMinor?: boolean): boolean {
  if (typeof profileIsMinor === 'boolean') return profileIsMinor;
  if (typeof localStorage === 'undefined') return false;
  try {
    if (userId) {
      const saved = localStorage.getItem(`paracetamol.profileIsMinor.${userId}`);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    }
    return localStorage.getItem('paracetamol.pendingIsMinor.v1') === 'true';
  } catch {
    return false;
  }
}

function saveLocalIsMinor(userId: string | undefined, value: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (userId) {
      localStorage.setItem(`paracetamol.profileIsMinor.${userId}`, value ? 'true' : 'false');
    }
    localStorage.removeItem('paracetamol.pendingIsMinor.v1');
  } catch {
    // Ignore storage errors
  }
}

export function HealthProfilePage({ onboardingMode = false }: { onboardingMode?: boolean }) {
  const navigate = useNavigate();
  const { user, profile, handleSessionExpired, markProfileComplete } = useAuth();
  const { activeProfile, isSignedInMode, updateActiveProfile } = useDemoFamily();
  const { language, announce } = useAppSettings();
  const t = getTranslation(language);

  const [isEditing, setIsEditing] = useState(onboardingMode);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [isMinor, setIsMinor] = useState<boolean>(() =>
    readPendingOrSavedIsMinor(
      user?.id,
      typeof activeProfile.isMinor === 'boolean'
        ? activeProfile.isMinor
        : user?.user_metadata?.is_minor === 'true'
          ? true
          : undefined,
    ),
  );
  const [fullName, setFullName] = useState(
    (isSignedInMode && profile?.full_name?.trim()) || activeProfile.fullName || '',
  );
  const [ageInputMode, setAgeInputMode] = useState<'age' | 'dob'>('age');
  const [ageValue, setAgeValue] = useState(activeProfile.age > 0 ? String(activeProfile.age) : '');
  const [dobValue, setDobValue] = useState('');

  const [allergiesText, setAllergiesText] = useState(activeProfile.allergies.join(', '));
  const [noAllergies, setNoAllergies] = useState(
    !onboardingMode && activeProfile.allergies.length === 0,
  );
  const [conditionsText, setConditionsText] = useState(activeProfile.conditions.join(', '));
  const [noConditions, setNoConditions] = useState(
    !onboardingMode && activeProfile.conditions.length === 0,
  );

  const [bloodGroup, setBloodGroup] = useState(
    activeProfile.bloodGroup === 'Not recorded' ? '' : activeProfile.bloodGroup,
  );
  const [weightKg, setWeightKg] = useState(
    activeProfile.weightKg === 'Not recorded' ? '' : activeProfile.weightKg,
  );

  const [hasKidneyCondition, setHasKidneyCondition] = useState<boolean>(() =>
    hasRealOrganNote(activeProfile.kidneyNotes),
  );
  const [kidneyNotes, setKidneyNotes] = useState(() =>
    hasRealOrganNote(activeProfile.kidneyNotes) ? activeProfile.kidneyNotes : '',
  );
  const [hasLiverCondition, setHasLiverCondition] = useState<boolean>(() =>
    hasRealOrganNote(activeProfile.liverNotes),
  );
  const [liverNotes, setLiverNotes] = useState(() =>
    hasRealOrganNote(activeProfile.liverNotes) ? activeProfile.liverNotes : '',
  );

  const [contactName, setContactName] = useState(activeProfile.emergencyContactName);
  const [contactPhone, setContactPhone] = useState(activeProfile.emergencyContactPhone);

  useEffect(() => {
    setIsEditing(onboardingMode);
    setFormError(null);
    setIsMinor(
      readPendingOrSavedIsMinor(
        user?.id,
        typeof activeProfile.isMinor === 'boolean'
          ? activeProfile.isMinor
          : user?.user_metadata?.is_minor === 'true'
            ? true
            : undefined,
      ),
    );
    setFullName((isSignedInMode && profile?.full_name?.trim()) || activeProfile.fullName || '');
    setAgeValue(activeProfile.age > 0 ? String(activeProfile.age) : '');
    setDobValue('');
    setAgeInputMode('age');
    setAllergiesText(activeProfile.allergies.join(', '));
    setNoAllergies(!onboardingMode && activeProfile.allergies.length === 0);
    setConditionsText(activeProfile.conditions.join(', '));
    setNoConditions(!onboardingMode && activeProfile.conditions.length === 0);
    setBloodGroup(activeProfile.bloodGroup === 'Not recorded' ? '' : activeProfile.bloodGroup);
    setWeightKg(activeProfile.weightKg === 'Not recorded' ? '' : activeProfile.weightKg);
    const kidneyPresent = hasRealOrganNote(activeProfile.kidneyNotes);
    setHasKidneyCondition(kidneyPresent);
    setKidneyNotes(kidneyPresent ? activeProfile.kidneyNotes : '');
    const liverPresent = hasRealOrganNote(activeProfile.liverNotes);
    setHasLiverCondition(liverPresent);
    setLiverNotes(liverPresent ? activeProfile.liverNotes : '');
    setContactName(activeProfile.emergencyContactName);
    setContactPhone(activeProfile.emergencyContactPhone);
  }, [activeProfile, onboardingMode, isSignedInMode, profile?.full_name, user?.id, user?.user_metadata?.is_minor]);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const cleanedName = fullName.trim();
    if (!cleanedName) {
      setFormError('Enter your full name to continue.');
      return;
    }

    let resolvedAge: number | null = null;
    if (ageInputMode === 'dob') {
      resolvedAge = computeAgeFromDob(dobValue);
      if (resolvedAge === null) {
        setFormError('Enter a valid date of birth.');
        return;
      }
    } else {
      const parsedAge = Number(ageValue);
      if (!ageValue.trim() || !Number.isInteger(parsedAge) || parsedAge < 0 || parsedAge > 130) {
        setFormError('Enter a valid age between 0 and 130.');
        return;
      }
      resolvedAge = parsedAge;
    }

    if (isMinor && resolvedAge >= 18) {
      setFormError('Age must be under 18 when Yes is selected for an under-18 account.');
      return;
    }
    if (!isMinor && resolvedAge < 18) {
      setFormError('Age must be 18 or older when No is selected, or choose Yes for under 18.');
      return;
    }

    const parseList = (raw: string) =>
      raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

    const nextAllergies = noAllergies ? [] : parseList(allergiesText);
    if (!noAllergies && nextAllergies.length === 0) {
      setFormError('Enter your allergies or select None.');
      return;
    }

    const nextConditions = noConditions ? [] : parseList(conditionsText);
    if (!noConditions && nextConditions.length === 0) {
      setFormError('Enter your health conditions or select None.');
      return;
    }

    const nextKidneyNotes = hasKidneyCondition ? kidneyNotes.trim() : '';
    const nextLiverNotes = hasLiverCondition ? liverNotes.trim() : '';
    const nextBloodGroup = bloodGroup.trim();
    const nextWeightKg = weightKg.trim();
    const nextContactName = contactName.trim();
    const nextContactPhone = contactPhone.trim();

    // Detect changes to conditions, allergies, kidney or liver notes for History & Reports
    const changes: string[] = [];
    if (normalizeListCompare(activeProfile.conditions) !== normalizeListCompare(nextConditions)) {
      changes.push(
        `Conditions: ${nextConditions.length > 0 ? nextConditions.join(', ') : 'None'}`,
      );
    }
    if (normalizeListCompare(activeProfile.allergies) !== normalizeListCompare(nextAllergies)) {
      changes.push(
        `Allergies: ${nextAllergies.length > 0 ? nextAllergies.join(', ') : 'None'}`,
      );
    }
    const prevKidney = hasRealOrganNote(activeProfile.kidneyNotes)
      ? activeProfile.kidneyNotes.trim()
      : '';
    if (prevKidney !== nextKidneyNotes) {
      changes.push(`Kidney note: ${nextKidneyNotes || 'None'}`);
    }
    const prevLiver = hasRealOrganNote(activeProfile.liverNotes)
      ? activeProfile.liverNotes.trim()
      : '';
    if (prevLiver !== nextLiverNotes) {
      changes.push(`Liver note: ${nextLiverNotes || 'None'}`);
    }

    if (isSignedInMode && user && supabase) {
      setSaving(true);
      try {
        const { error: profErr } = await withTimeout(
          supabase
            .from('profiles')
            .update({ full_name: cleanedName })
            .eq('id', user.id),
          12000,
        );
        if (profErr) {
          if (isSessionExpiredError(profErr)) void handleSessionExpired();
          setFormError(toPlainServiceError(profErr, 'database'));
          setSaving(false);
          return;
        }

        const basePatientPayload = {
          user_id: user.id,
          age: resolvedAge,
          blood_group: nextBloodGroup,
          weight_kg: nextWeightKg,
          allergies: nextAllergies,
          conditions: nextConditions,
          kidney_notes: nextKidneyNotes,
          liver_notes: nextLiverNotes,
          emergency_contact_name: nextContactName,
          emergency_contact_relation: '',
          emergency_contact_phone: nextContactPhone,
          updated_at: new Date().toISOString(),
        };

        let { error: ppErr } = await withTimeout(
          supabase
            .from('patient_profiles')
            .upsert({ ...basePatientPayload, is_minor: isMinor }, { onConflict: 'user_id' }),
          12000,
        );
        if (ppErr && /is_minor/i.test(ppErr.message || '')) {
          // Graceful fallback if migration 018 has not been applied yet
          const retry = await withTimeout(
            supabase
              .from('patient_profiles')
              .upsert(basePatientPayload, { onConflict: 'user_id' }),
            12000,
          );
          ppErr = retry.error;
        }
        if (ppErr) {
          if (isSessionExpiredError(ppErr)) void handleSessionExpired();
          setFormError(toPlainServiceError(ppErr, 'database'));
          setSaving(false);
          return;
        }
        saveLocalIsMinor(user.id, isMinor);
      } catch (err) {
        setFormError(toPlainServiceError(err, 'database'));
        setSaving(false);
        return;
      } finally {
        setSaving(false);
      }
    }

    updateActiveProfile({
      fullName: cleanedName,
      age: resolvedAge,
      isMinor,
      bloodGroup: nextBloodGroup,
      weightKg: nextWeightKg,
      allergies: nextAllergies,
      conditions: nextConditions,
      kidneyNotes: nextKidneyNotes,
      liverNotes: nextLiverNotes,
      emergencyContactName: nextContactName,
      emergencyContactRelation: '',
      emergencyContactPhone: nextContactPhone,
    });

    if (changes.length > 0) {
      appendProfileUpdate(activeProfile.id, changes.join('; '));
    }

    announce('Profile saved.');

    if (onboardingMode) {
      markProfileComplete(cleanedName);
      navigate('/app/today', { replace: true });
      return;
    }

    setIsEditing(false);
  };

  const renderForm = () => (
    <form
      onSubmit={(e) => void handleSave(e)}
      noValidate
      className="space-y-6 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8"
    >
      <div className="space-y-1">
        <h2 className="type-heading text-ink">
          {onboardingMode ? 'Complete your profile' : 'Update profile details'}
        </h2>
        {onboardingMode && (
          <p className="max-w-[60ch] type-caption text-muted">
            Fill in these details before using Paracetamol so safety checks and reminders match
            your health profile.
          </p>
        )}
      </div>

      {formError && (
        <div
          role="alert"
          className="rounded-[18px] border border-danger-fg/35 bg-danger-bg px-4 py-3 type-caption font-bold text-danger-fg"
        >
          {formError}
        </div>
      )}

      {/* Under-18 account choice near the top */}
      <fieldset className="space-y-3 rounded-[22px] border border-border-subtle bg-subtle p-4 sm:p-5">
        <legend className="type-body font-bold text-ink">
          Is this account for someone under 18?
        </legend>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            aria-pressed={!isMinor}
            onClick={() => setIsMinor(false)}
            className={[
              'min-h-[52px] rounded-[16px] border px-4 type-body font-bold transition-colors',
              !isMinor
                ? 'border-2 border-primary bg-primary text-on-primary'
                : 'border-border-subtle bg-card text-ink hover:bg-canvas',
            ].join(' ')}
          >
            No
          </button>
          <button
            type="button"
            aria-pressed={isMinor}
            onClick={() => setIsMinor(true)}
            className={[
              'min-h-[52px] rounded-[16px] border px-4 type-body font-bold transition-colors',
              isMinor
                ? 'border-2 border-primary bg-primary text-on-primary'
                : 'border-border-subtle bg-card text-ink hover:bg-canvas',
            ].join(' ')}
          >
            Yes
          </button>
        </div>
        {isMinor && (
          <p className="type-caption text-muted">
            We will keep profile setup simple and ask for an age under 18.
          </p>
        )}
      </fieldset>

      {/* Required: Full name + Age or Date of birth */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="field-full-name" className="block type-caption font-bold text-ink">
            Full name *
          </label>
          <input
            id="field-full-name"
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Sunita Deshmukh"
            className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor={ageInputMode === 'age' ? 'field-age' : 'field-dob'}
              className="type-caption font-bold text-ink"
            >
              {ageInputMode === 'age' ? 'Age (years) *' : 'Date of birth *'}
            </label>
            <div className="flex items-center gap-1.5" role="group" aria-label="Age or date of birth">
              <button
                type="button"
                aria-pressed={ageInputMode === 'age'}
                onClick={() => setAgeInputMode('age')}
                className={[
                  'min-h-[36px] rounded-full border px-3 text-[12px] font-bold',
                  ageInputMode === 'age'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-subtle',
                ].join(' ')}
              >
                Age
              </button>
              <button
                type="button"
                aria-pressed={ageInputMode === 'dob'}
                onClick={() => setAgeInputMode('dob')}
                className={[
                  'min-h-[36px] rounded-full border px-3 text-[12px] font-bold',
                  ageInputMode === 'dob'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-subtle',
                ].join(' ')}
              >
                Date of birth
              </button>
            </div>
          </div>

          {ageInputMode === 'age' ? (
            <input
              id="field-age"
              type="number"
              min={isMinor ? 0 : 18}
              max={isMinor ? 17 : 130}
              required
              value={ageValue}
              onChange={(e) => setAgeValue(e.target.value)}
              placeholder={isMinor ? 'e.g. 12' : 'e.g. 68'}
              className="min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
            />
          ) : (
            <input
              id="field-dob"
              type="date"
              max={getTodayDateKey()}
              required
              value={dobValue}
              onChange={(e) => setDobValue(e.target.value)}
              className="min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
            />
          )}
        </div>
      </div>

      {/* Required: Allergies with None choice */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="field-allergies" className="type-caption font-bold text-ink">
            Allergies (separated by commas) *
          </label>
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-ink">
            <input
              type="checkbox"
              checked={noAllergies}
              onChange={(e) => {
                setNoAllergies(e.target.checked);
                if (e.target.checked) setAllergiesText('');
              }}
              className="h-4 w-4 accent-[#0E7C86]"
            />
            <span>None</span>
          </label>
        </div>
        {!noAllergies && (
          <input
            id="field-allergies"
            type="text"
            value={allergiesText}
            onChange={(e) => setAllergiesText(e.target.value)}
            placeholder="Penicillin (rash)"
            className="min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        )}
      </div>

      {/* Required: Health conditions with None choice */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="field-conditions" className="type-caption font-bold text-ink">
            Health conditions (separated by commas) *
          </label>
          <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-ink">
            <input
              type="checkbox"
              checked={noConditions}
              onChange={(e) => {
                setNoConditions(e.target.checked);
                if (e.target.checked) setConditionsText('');
              }}
              className="h-4 w-4 accent-[#0E7C86]"
            />
            <span>None</span>
          </label>
        </div>
        {!noConditions && (
          <input
            id="field-conditions"
            type="text"
            value={conditionsText}
            onChange={(e) => setConditionsText(e.target.value)}
            placeholder="e.g. High blood pressure, Type 2 diabetes"
            className="min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        )}
      </div>

      {/* Kidney & liver Yes/No questions with conditional notes */}
      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset className="space-y-3 rounded-[20px] border border-border-subtle bg-canvas p-4">
          <legend className="type-caption font-bold text-ink">
            Do you have a kidney condition?
          </legend>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={!hasKidneyCondition}
              onClick={() => {
                setHasKidneyCondition(false);
                setKidneyNotes('');
              }}
              className={[
                'min-h-[44px] rounded-full border px-4 type-caption font-bold',
                !hasKidneyCondition
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-subtle bg-card text-ink hover:bg-subtle',
              ].join(' ')}
            >
              No
            </button>
            <button
              type="button"
              aria-pressed={hasKidneyCondition}
              onClick={() => setHasKidneyCondition(true)}
              className={[
                'min-h-[44px] rounded-full border px-4 type-caption font-bold',
                hasKidneyCondition
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-subtle bg-card text-ink hover:bg-subtle',
              ].join(' ')}
            >
              Yes
            </button>
          </div>
          {hasKidneyCondition && (
            <div>
              <label htmlFor="field-kidney" className="block type-caption font-bold text-ink">
                Kidney notes
              </label>
              <textarea
                id="field-kidney"
                rows={2}
                value={kidneyNotes}
                onChange={(e) => setKidneyNotes(e.target.value)}
                placeholder="e.g. Mild CKD stage 2"
                className="mt-1.5 w-full rounded-[14px] border border-border-subtle bg-card p-3 type-body text-ink"
              />
            </div>
          )}
        </fieldset>

        <fieldset className="space-y-3 rounded-[20px] border border-border-subtle bg-canvas p-4">
          <legend className="type-caption font-bold text-ink">
            Do you have a liver condition?
          </legend>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={!hasLiverCondition}
              onClick={() => {
                setHasLiverCondition(false);
                setLiverNotes('');
              }}
              className={[
                'min-h-[44px] rounded-full border px-4 type-caption font-bold',
                !hasLiverCondition
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-subtle bg-card text-ink hover:bg-subtle',
              ].join(' ')}
            >
              No
            </button>
            <button
              type="button"
              aria-pressed={hasLiverCondition}
              onClick={() => setHasLiverCondition(true)}
              className={[
                'min-h-[44px] rounded-full border px-4 type-caption font-bold',
                hasLiverCondition
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-subtle bg-card text-ink hover:bg-subtle',
              ].join(' ')}
            >
              Yes
            </button>
          </div>
          {hasLiverCondition && (
            <div>
              <label htmlFor="field-liver" className="block type-caption font-bold text-ink">
                Liver notes
              </label>
              <textarea
                id="field-liver"
                rows={2}
                value={liverNotes}
                onChange={(e) => setLiverNotes(e.target.value)}
                placeholder="e.g. Fatty liver"
                className="mt-1.5 w-full rounded-[14px] border border-border-subtle bg-card p-3 type-body text-ink"
              />
            </div>
          )}
        </fieldset>
      </div>

      {/* Optional: Blood group, Weight, Emergency contact name & phone */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="field-blood" className="block type-caption font-bold text-ink">
            Blood group (optional)
          </label>
          <input
            id="field-blood"
            type="text"
            value={bloodGroup}
            onChange={(e) => setBloodGroup(e.target.value)}
            placeholder="e.g. O+"
            className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        </div>

        <div>
          <label htmlFor="field-weight" className="block type-caption font-bold text-ink">
            Weight (optional)
          </label>
          <input
            id="field-weight"
            type="text"
            value={weightKg}
            onChange={(e) => setWeightKg(e.target.value)}
            placeholder="e.g. 62 kg"
            className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="field-contact-name" className="block type-caption font-bold text-ink">
            Emergency contact name (optional)
          </label>
          <input
            id="field-contact-name"
            type="text"
            value={contactName}
            onChange={(e) => setContactName(e.target.value)}
            className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        </div>
        <div>
          <label htmlFor="field-contact-phone" className="block type-caption font-bold text-ink">
            Emergency contact phone (optional)
          </label>
          <input
            id="field-contact-phone"
            type="text"
            value={contactPhone}
            onChange={(e) => setContactPhone(e.target.value)}
            className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-3 pt-2">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save profile'}
        </button>
        {!onboardingMode && (
          <button
            type="button"
            onClick={() => setIsEditing(false)}
            className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-6 type-body font-bold text-ink hover:bg-subtle"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );

  if (onboardingMode) {
    return (
      <div className="min-h-dvh bg-canvas px-4 py-8 text-ink sm:px-6 lg:py-12">
        <main className="mx-auto max-w-3xl space-y-6">
          <div className="space-y-1.5">
            <p className="type-caption font-bold text-primary">Paracetamol</p>
            <h1 className="type-display text-ink">Complete your profile</h1>
          </div>
          {renderForm()}
        </main>
      </div>
    );
  }

  return (
    <section aria-labelledby="profile-heading" className="space-y-8">
      <PageHeaderBand>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5">
              <h1 id="profile-heading" className="type-display text-ink">
                My health profile
              </h1>
              <p className="max-w-[54ch] type-body text-muted">
                {[
                  activeProfile.fullName,
                  activeProfile.age > 0 ? `Age ${activeProfile.age}` : null,
                  activeProfile.roleLabel,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {activeProfile.isChildManaged ? (
                <span className="inline-flex min-h-[44px] items-center rounded-full bg-caution-bg px-4 type-caption font-bold text-caution-fg">
                  Parent only
                </span>
              ) : activeProfile.isReadOnlyShared ? (
                <span className="inline-flex min-h-[44px] items-center rounded-full bg-subtle px-4 type-caption font-bold text-accent-text">
                  {t.emergency.readOnlySharedNotice}
                </span>
              ) : (
                !isEditing && (
                  <button
                    type="button"
                    onClick={() => setIsEditing(true)}
                    className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
                  >
                    Edit profile
                  </button>
                )
              )}
              <Link
                to="/app/card"
                className="inline-flex min-h-[48px] items-center justify-center rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink no-underline hover:bg-card"
              >
                Open Emergency card
              </Link>
            </div>
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      {isEditing && !activeProfile.isChildManaged ? (
        renderForm()
      ) : (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Asymmetric primary allergies & basics */}
          <div className="rounded-[28px] border border-border-subtle bg-card p-6 lg:col-span-7 space-y-5">
            <div>
              <p className="type-caption font-bold text-danger-fg flex items-center gap-1.5">
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Allergies</span>
              </p>
              <div className="mt-2.5">
                {activeProfile.allergies.length > 0 ? (
                  <ul className="space-y-2">
                    {activeProfile.allergies.map((allergy) => (
                      <li
                        key={allergy}
                        className="rounded-[16px] border border-danger-fg/20 bg-danger-bg px-4 py-3 type-body font-bold text-danger-fg"
                      >
                        {allergy}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="rounded-[16px] bg-unknown-bg px-4 py-3 type-body font-bold text-unknown-fg">
                    No known allergies recorded
                  </p>
                )}
              </div>
            </div>

            <div className="border-t border-border-subtle pt-5">
              <h2 className="type-heading text-ink">Health conditions</h2>
              <ul className="mt-3 flex flex-wrap gap-2">
                {activeProfile.conditions.length > 0 ? (
                  activeProfile.conditions.map((condition) => (
                    <li
                      key={condition}
                      className="rounded-full border border-border-subtle bg-canvas px-4 py-1.5 type-caption font-bold text-ink"
                    >
                      {condition}
                    </li>
                  ))
                ) : (
                  <li className="type-body text-muted">None recorded</li>
                )}
              </ul>
            </div>
          </div>

          <div className="rounded-[28px] border border-border-subtle bg-subtle p-6 lg:col-span-5 space-y-5">
            <h2 className="type-heading text-ink">Key details</h2>
            <dl className="grid grid-cols-2 gap-4">
              <div className="rounded-[20px] border border-border-subtle bg-card p-4">
                <dt className="type-caption font-bold text-muted">Blood group</dt>
                <dd className="mt-1 type-heading text-ink">
                  {activeProfile.bloodGroup || 'Not recorded'}
                </dd>
              </div>
              <div className="rounded-[20px] border border-border-subtle bg-card p-4">
                <dt className="type-caption font-bold text-muted">Weight</dt>
                <dd className="mt-1 type-heading text-ink">
                  {activeProfile.weightKg || 'Not recorded'}
                </dd>
              </div>
              <div className="col-span-2 rounded-[20px] border border-border-subtle bg-card p-4">
                <dt className="type-caption font-bold text-muted">Under 18 account</dt>
                <dd className="mt-1 type-heading text-ink">
                  {activeProfile.isMinor ? 'Yes' : 'No'}
                </dd>
              </div>
            </dl>

            <div className="border-t border-border-subtle pt-4">
              <h3 className="type-caption font-bold text-muted">Emergency contact</h3>
              {activeProfile.emergencyContactName || activeProfile.emergencyContactPhone ? (
                <>
                  {activeProfile.emergencyContactName && (
                    <p className="mt-1 type-body font-bold text-ink">
                      {activeProfile.emergencyContactName}
                    </p>
                  )}
                  {activeProfile.emergencyContactPhone && (
                    <p className="type-caption text-muted">{activeProfile.emergencyContactPhone}</p>
                  )}
                </>
              ) : (
                <p className="mt-1 type-caption text-muted">Not recorded</p>
              )}
            </div>
          </div>

          <div className="rounded-[28px] border border-border-subtle bg-card p-6 lg:col-span-12">
            <h2 className="type-heading text-ink">Kidney and liver notes</h2>
            <dl className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="rounded-[20px] border border-border-subtle bg-canvas p-4">
                <dt className="type-caption font-bold text-muted">Kidney</dt>
                <dd className="mt-1 max-w-[60ch] type-body text-ink">
                  {hasRealOrganNote(activeProfile.kidneyNotes)
                    ? activeProfile.kidneyNotes
                    : 'No kidney condition reported'}
                </dd>
              </div>
              <div className="rounded-[20px] border border-border-subtle bg-canvas p-4">
                <dt className="type-caption font-bold text-muted">Liver</dt>
                <dd className="mt-1 max-w-[60ch] type-body text-ink">
                  {hasRealOrganNote(activeProfile.liverNotes)
                    ? activeProfile.liverNotes
                    : 'No liver condition reported'}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </section>
  );
}
