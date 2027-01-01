import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Check, Clock, HelpCircle, Trash2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useSafetyCheck } from '../context/SafetyCheckContext';
import { getTranslation } from '../i18n';
import { AboutMedicineCard } from '../components/medicines/AboutMedicineCard';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import { LowStockContextCard, SafetyContextCard } from '../components/layout/ContextCards';
import {
  getStockStatus,
  INVENTORY_UPDATED_EVENT,
  loadDemoInventory,
} from '../lib/inventoryStore';
import {
  lookupMedicineIngredient,
  type MedicineLookupPreview,
} from '../lib/safetyApi';
import { formatMedicineLineText } from '../lib/formatMedicineText';
import { supabase } from '../lib/supabase';
import {
  formatMedicineScheduleNote,
  formatReminderTime12h,
  getDefaultTimesForCount,
  MEAL_OPTIONS,
  medicineNeedsTime,
  normalizeReminderTimes,
  parseMedicineScheduleNote,
  validateUniqueTimes,
  WEEKDAY_OPTIONS,
  type MealOption,
  type WeekdayKey,
} from '../lib/prescriptionSchedule';

export function MedicinesPage() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { language } = useAppSettings();
  const t = getTranslation(language);
  const {
    isSignedInMode,
    activeProfile,
    addMedicineToActiveProfile,
    updateMedicineScheduleInActiveProfile,
    removeMedicineFromActiveProfile,
  } = useDemoFamily();
  const { result: safetyResult } = useSafetyCheck();

  const [signedInLowStockCount, setSignedInLowStockCount] = useState(0);
  const [demoStockTick, setDemoStockTick] = useState(0);

  useEffect(() => {
    const refreshStock = () => {
      if (!isSignedInMode) {
        setDemoStockTick((n) => n + 1);
        return;
      }
      if (!userId || !supabase) return;
      void supabase
        .from('medicine_inventory')
        .select('quantity_on_hand, refill_threshold')
        .eq('patient_user_id', userId)
        .then(({ data }) => {
          if (!Array.isArray(data)) return;
          const count = data.filter(
            (row) => Number(row.quantity_on_hand) <= Number(row.refill_threshold),
          ).length;
          setSignedInLowStockCount(count);
        });
    };

    refreshStock();
    window.addEventListener(INVENTORY_UPDATED_EVENT, refreshStock);
    return () => window.removeEventListener(INVENTORY_UPDATED_EVENT, refreshStock);
  }, [isSignedInMode, userId]);

  const lowStockCount = useMemo(() => {
    if (isSignedInMode) return signedInLowStockCount;
    return loadDemoInventory()
      .filter((item) => item.profileId === activeProfile.id)
      .filter((item) => getStockStatus(item) !== 'ok').length;
  }, [activeProfile.id, isSignedInMode, signedInLowStockCount, demoStockTick]);

  const warningCount = (safetyResult?.reasons ?? []).filter(
    (r) => r.severity === 'red' || r.severity === 'yellow',
  ).length;

  const headerSummary: HeaderSummaryItem[] = [
    {
      label: `${activeProfile.medicines.length} ${activeProfile.medicines.length === 1 ? 'medicine' : 'medicines'}`,
    },
    {
      label: `${lowStockCount} low stock`,
      tone: lowStockCount > 0 ? 'caution' : 'neutral',
    },
    {
      label:
        !safetyResult || safetyResult.status === 'grey'
          ? 'Safety unchecked'
          : `${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`,
      tone:
        safetyResult?.status === 'red'
          ? 'danger'
          : safetyResult?.status === 'yellow'
            ? 'caution'
            : safetyResult?.status === 'green'
              ? 'safe'
              : 'neutral',
    },
  ];

  // Add-by-typing structured schedule state
  const [typedName, setTypedName] = useState('');
  const [asNeeded, setAsNeeded] = useState(false);
  const [timesPerDay, setTimesPerDay] = useState<number>(1);
  const [doseTimes, setDoseTimes] = useState<string[]>(() => getDefaultTimesForCount(1));
  const [meal, setMeal] = useState<MealOption>('After food');
  const [selectedDays, setSelectedDays] = useState<WeekdayKey[]>([]); // empty = Every day
  const [shortNote, setShortNote] = useState('');
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  const [isLookingUp, setIsLookingUp] = useState(false);
  const [isAskingAi, setIsAskingAi] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<MedicineLookupPreview | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Inline "Set time" editor for existing medicines saved without times
  const [editingMedId, setEditingMedId] = useState<string | null>(null);
  const [editAsNeeded, setEditAsNeeded] = useState(false);
  const [editTimesPerDay, setEditTimesPerDay] = useState<number>(1);
  const [editDoseTimes, setEditDoseTimes] = useState<string[]>(() => getDefaultTimesForCount(1));
  const [editMeal, setEditMeal] = useState<MealOption>('After food');
  const [editDays, setEditDays] = useState<WeekdayKey[]>([]);
  const [editNote, setEditNote] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  const handleTimesPerDayChange = (count: number) => {
    setTimesPerDay(count);
    setScheduleError(null);
    const defaults = getDefaultTimesForCount(count);
    setDoseTimes((prev) => defaults.map((def, idx) => prev[idx] || def));
  };

  const handleDoseTimeChange = (idx: number, nextTime: string) => {
    setScheduleError(null);
    setDoseTimes((prev) => prev.map((t, i) => (i === idx ? nextTime : t)));
  };

  const toggleDay = (day: WeekdayKey) => {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  };

  const handlePrepareConfirm = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = typedName.trim();
    if (!cleaned) return;
    setScheduleError(null);

    if (!asNeeded) {
      const check = validateUniqueTimes(doseTimes);
      if (!check.ok) {
        setScheduleError(check.error || 'Each dose must have a different time.');
        return;
      }
    }

    setSavedNotice(null);
    setIsLookingUp(true);
    const preview = await lookupMedicineIngredient(cleaned);
    setPendingConfirm(preview);
    setIsLookingUp(false);
  };

  const builtScheduleNote = useMemo(
    () =>
      formatMedicineScheduleNote({
        times: asNeeded ? [] : doseTimes,
        asNeeded,
        meal,
        days: asNeeded ? [] : selectedDays,
        note: formatMedicineLineText(shortNote),
      }),
    [asNeeded, doseTimes, meal, selectedDays, shortNote],
  );

  const handleConfirmSave = () => {
    if (!pendingConfirm) return;
    addMedicineToActiveProfile({
      name: pendingConfirm.inputName,
      scheduleNote: builtScheduleNote || 'Only when needed',
      resolvedIngredient: pendingConfirm.ingredient,
    });
    setSavedNotice(
      pendingConfirm.ingredient
        ? `Saved ${pendingConfirm.inputName} (ingredient: ${pendingConfirm.ingredient}).`
        : `Saved ${pendingConfirm.inputName}. Because it was not matched in our checked list, Safety will mark it grey.`,
    );
    setTypedName('');
    setAsNeeded(false);
    setTimesPerDay(1);
    setDoseTimes(getDefaultTimesForCount(1));
    setMeal('After food');
    setSelectedDays([]);
    setShortNote('');
    setScheduleError(null);
    setPendingConfirm(null);
  };

  const handleEditTyped = () => {
    setPendingConfirm(null);
  };

  const handleSelectSuggestion = async (suggestedName: string) => {
    setTypedName(suggestedName);
    setIsLookingUp(true);
    const preview = await lookupMedicineIngredient(suggestedName, false);
    setPendingConfirm(preview);
    setIsLookingUp(false);
  };

  const handleAskAiSuggestion = async () => {
    if (!pendingConfirm) return;
    setIsAskingAi(true);
    const preview = await lookupMedicineIngredient(pendingConfirm.inputName, true);
    setPendingConfirm(preview);
    setIsAskingAi(false);
  };

  const openSetTimeEditor = (medId: string, currentScheduleNote: string) => {
    const parsed = parseMedicineScheduleNote(currentScheduleNote);
    const initialTimes =
      parsed.times.length > 0 ? parsed.times : getDefaultTimesForCount(1);
    setEditingMedId(medId);
    setEditAsNeeded(parsed.asNeeded);
    setEditTimesPerDay(Math.min(4, Math.max(1, initialTimes.length)));
    setEditDoseTimes(initialTimes);
    setEditMeal(parsed.meal);
    setEditDays(parsed.days);
    setEditNote(parsed.note);
    setEditError(null);
  };

  const handleSaveMedTime = async (medId: string) => {
    setEditError(null);
    if (!editAsNeeded) {
      const check = validateUniqueTimes(editDoseTimes);
      if (!check.ok) {
        setEditError(check.error || 'Each dose must have a different time.');
        return;
      }
    }

    const nextScheduleNote = formatMedicineScheduleNote({
      times: editAsNeeded ? [] : editDoseTimes,
      asNeeded: editAsNeeded,
      meal: editMeal,
      days: editAsNeeded ? [] : editDays,
      note: formatMedicineLineText(editNote),
    });

    updateMedicineScheduleInActiveProfile(medId, nextScheduleNote);

    setEditingMedId(null);
    setSavedNotice('Updated medicine schedule.');
  };

  return (
    <div className="space-y-8">
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="type-display text-ink">My medicines</h1>
              <p className="mt-1.5 max-w-[54ch] type-body text-muted">
                Saved medicines for {activeProfile.fullName}.
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              {!activeProfile.isChildManaged && (
                <Link
                  to="/app/scan"
                  className="inline-flex min-h-[48px] items-center justify-center rounded-[12px] bg-subtle px-5 type-caption font-bold text-ink no-underline hover:bg-card"
                >
                  Scan a prescription
                </Link>
              )}
              <Link
                to="/app/safety"
                className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                Check Safety warnings
              </Link>
            </div>
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      <div className="two-col-layout">
        <div className="min-w-0 space-y-6">
      {/* Add medicine by typing with structured schedule and confirm step */}
      {activeProfile.isChildManaged ? (
        <section className="rounded-[28px] border border-caution-fg/25 bg-caution-bg p-6">
          <h2 className="type-heading text-caution-fg">Parent only</h2>
          <p className="mt-1.5 max-w-[60ch] type-body text-ink">
            A child cannot add or edit medicines on this profile. Switch to a parent profile to
            manage medicines.
          </p>
        </section>
      ) : activeProfile.isReadOnlyShared ? (
        <section className="rounded-[28px] border border-border-subtle bg-subtle p-6">
          <h2 className="type-heading text-ink">{t.emergency.readOnlySharedNotice}</h2>
        </section>
      ) : (
        <section
          aria-labelledby="add-medicine-heading"
          className="rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8 space-y-5"
        >
          <div>
            <h2 id="add-medicine-heading" className="type-heading text-ink">
              Add a medicine by typing
            </h2>
            <p className="mt-1 max-w-[60ch] type-caption text-muted">
              Type a brand or ingredient name (for example Crocin, Ibuprofen, Amoxicillin, or
              Zorblax). You will confirm the resolved ingredient before saving.
            </p>
          </div>

          {!pendingConfirm ? (
            <form onSubmit={handlePrepareConfirm} className="space-y-5">
              <div>
                <label htmlFor="med-name-input" className="block type-caption font-bold text-ink">
                  Medicine name
                </label>
                <input
                  id="med-name-input"
                  type="text"
                  required
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder="Crocin, Ibuprofen, Amoxicillin"
                  className="mt-1.5 min-h-[52px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              {/* Only when needed toggle */}
              <label className="flex min-h-[48px] cursor-pointer items-center justify-between gap-3 rounded-[16px] border border-border-subtle bg-canvas px-4 py-2.5">
                <span className="type-caption font-bold text-ink">Only when needed</span>
                <input
                  type="checkbox"
                  checked={asNeeded}
                  onChange={(e) => {
                    setAsNeeded(e.target.checked);
                    setScheduleError(null);
                  }}
                  className="h-5 w-5 accent-[#0E7C86]"
                />
              </label>

              {!asNeeded && (
                <div className="space-y-4 rounded-[20px] border border-border-subtle bg-canvas p-4">
                  {/* Times per day (1 to 4) */}
                  <div className="space-y-2">
                    <p className="type-caption font-bold text-ink">Times per day</p>
                    <div
                      role="group"
                      aria-label="Times per day"
                      className="grid grid-cols-4 gap-2"
                    >
                      {[1, 2, 3, 4].map((count) => (
                        <button
                          key={count}
                          type="button"
                          aria-pressed={timesPerDay === count}
                          onClick={() => handleTimesPerDayChange(count)}
                          className={[
                            'min-h-[44px] rounded-[12px] border type-caption font-bold transition-colors',
                            timesPerDay === count
                              ? 'border-primary bg-primary text-on-primary'
                              : 'border-border-subtle bg-card text-ink hover:bg-subtle',
                          ].join(' ')}
                        >
                          {count}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Time pickers */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    {doseTimes.map((timeVal, idx) => (
                      <div key={`typed-time-${idx}`}>
                        <label
                          htmlFor={`typed-dose-time-${idx}`}
                          className="block type-caption font-bold text-muted"
                        >
                          Dose {idx + 1} time
                        </label>
                        <input
                          id={`typed-dose-time-${idx}`}
                          type="time"
                          required
                          value={timeVal}
                          onChange={(e) => handleDoseTimeChange(idx, e.target.value)}
                          className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body font-bold text-ink"
                        />
                      </div>
                    ))}
                  </div>

                  {/* Days: Every day by default, with optional weekday selection */}
                  <div className="space-y-2">
                    <p className="type-caption font-bold text-ink">Days</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        aria-pressed={selectedDays.length === 0}
                        onClick={() => setSelectedDays([])}
                        className={[
                          'min-h-[44px] rounded-full border px-4 type-caption font-bold',
                          selectedDays.length === 0
                            ? 'border-primary bg-primary text-on-primary'
                            : 'border-border-subtle bg-card text-ink hover:bg-subtle',
                        ].join(' ')}
                      >
                        Every day
                      </button>
                      {WEEKDAY_OPTIONS.map((day) => {
                        const active = selectedDays.includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            aria-pressed={active}
                            onClick={() => toggleDay(day)}
                            className={[
                              'min-h-[44px] min-w-[44px] rounded-full border px-3 type-caption font-bold',
                              active
                                ? 'border-primary bg-primary text-on-primary'
                                : 'border-border-subtle bg-card text-ink hover:bg-subtle',
                            ].join(' ')}
                          >
                            {day}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* Meal chips */}
              <div className="space-y-2">
                <p className="type-caption font-bold text-ink">Meal timing</p>
                <div role="group" aria-label="Meal timing" className="flex flex-wrap gap-2">
                  {MEAL_OPTIONS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={meal === option}
                      onClick={() => setMeal(option)}
                      className={[
                        'min-h-[44px] rounded-full border px-4 type-caption font-bold',
                        meal === option
                          ? 'border-primary bg-primary text-on-primary'
                          : 'border-border-subtle bg-canvas text-ink hover:bg-subtle',
                      ].join(' ')}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional short note */}
              <div>
                <label htmlFor="med-note-input" className="block type-caption font-bold text-ink">
                  Short note (optional)
                </label>
                <input
                  id="med-note-input"
                  type="text"
                  maxLength={120}
                  value={shortNote}
                  onChange={(e) => setShortNote(e.target.value)}
                  placeholder="e.g. With warm water"
                  className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
                />
              </div>

              {scheduleError && (
                <p
                  role="alert"
                  className="rounded-[16px] border border-danger-fg/35 bg-danger-bg px-4 py-3 type-caption font-bold text-danger-fg"
                >
                  {scheduleError}
                </p>
              )}

              <button
                type="submit"
                disabled={isLookingUp || !typedName.trim()}
                className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover disabled:opacity-50"
              >
                {isLookingUp ? 'Checking medicine name...' : 'Review before saving'}
              </button>
            </form>
          ) : (
            <div
              role="region"
              aria-labelledby="confirm-medicine-heading"
              className="space-y-5 rounded-[24px] border border-border-subtle bg-subtle p-5 sm:p-6"
            >
              <div className="space-y-1.5">
                <p className="type-caption font-bold text-primary">Step 2 of 2 · Confirm</p>
                <h3 id="confirm-medicine-heading" className="mt-1 type-heading text-ink">
                  Confirm {pendingConfirm.inputName}
                </h3>
                <p className="type-caption font-bold text-ink">
                  {asNeeded
                    ? 'Only when needed'
                    : `Times: ${normalizeReminderTimes(doseTimes)
                        .map(formatReminderTime12h)
                        .join(', ')} · ${
                        selectedDays.length > 0 ? selectedDays.join(', ') : 'Every day'
                      }`}
                  {meal !== 'Any time' ? ` · ${meal}` : ''}
                </p>
                {shortNote.trim() && (
                  <p className="type-caption text-muted">Note: {shortNote.trim()}</p>
                )}
              </div>

              {!pendingConfirm.backendReachable ? (
                <div className="flex items-start gap-2.5 rounded-[20px] border border-unknown-fg/25 bg-unknown-bg p-4 text-unknown-fg">
                  <HelpCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="type-body font-bold">We could not check this right now</p>
                    <p className="type-caption text-ink">
                      The safety server could not be reached to look up the ingredient. You can
                      still save it, and Safety will show grey until checked.
                    </p>
                  </div>
                </div>
              ) : pendingConfirm.known && pendingConfirm.ingredient ? (
                <div className="flex items-start gap-2.5 rounded-[20px] border border-safe-fg/25 bg-safe-bg p-4 text-safe-fg">
                  <Check className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="type-body font-bold">
                      Resolved ingredient: {pendingConfirm.ingredient}
                    </p>
                    <p className="type-caption text-ink">
                      {pendingConfirm.checkStatus === 'partly_checked'
                        ? 'Partly checked — ingredient found, but interaction data is limited. Ask your doctor or pharmacist.'
                        : 'Checked — matched in our verified medicine database. Safety warnings will run once saved.'}
                    </p>
                    {pendingConfirm.dataSource && (
                      <p className="text-[12px] text-muted">Source: {pendingConfirm.dataSource}</p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3 rounded-[20px] border border-unknown-fg/25 bg-unknown-bg p-4 text-unknown-fg">
                  <div className="flex items-start gap-2.5">
                    <HelpCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                    <div className="space-y-1">
                      <p className="type-body font-bold">Not checked — ingredient not found</p>
                      <p className="type-caption text-ink">
                        We couldn&apos;t check this medicine. Check the spelling on the pack, pick a
                        suggestion below, or ask your doctor or pharmacist.
                      </p>
                    </div>
                  </div>

                  {pendingConfirm.suggestions.length > 0 && (
                    <div className="space-y-2 border-t border-unknown-fg/20 pt-3">
                      <p className="type-caption font-bold text-ink">
                        Did you mean one of these? Tap to confirm:
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {pendingConfirm.suggestions.map((sug, sIdx) => (
                          <button
                            key={`${sug.display_name}-${sIdx}`}
                            type="button"
                            onClick={() =>
                              void handleSelectSuggestion(
                                sug.ai_suggested ? sug.ingredients.join(' + ') : sug.display_name,
                              )
                            }
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                          >
                            <span>
                              {sug.display_name} ({sug.ingredients.join(' + ')})
                            </span>
                            {sug.ai_suggested && (
                              <span className="rounded-full bg-caution-bg px-2 py-0.5 text-[11px] font-bold text-caution-fg">
                                AI suggested
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {pendingConfirm.suggestions.length === 0 && (
                    <button
                      type="button"
                      disabled={isAskingAi}
                      onClick={() => void handleAskAiSuggestion()}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle disabled:opacity-50"
                    >
                      {isAskingAi ? 'Asking AI...' : 'Ask AI to suggest active ingredient'}
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={handleConfirmSave}
                  className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
                >
                  Confirm and save medicine
                </button>
                <button
                  type="button"
                  onClick={handleEditTyped}
                  className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-body font-bold text-ink hover:bg-canvas"
                >
                  Edit name
                </button>
              </div>
            </div>
          )}

          {savedNotice && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-canvas p-4"
            >
              <p className="max-w-[54ch] type-caption font-bold text-ink">{savedNotice}</p>
              <Link
                to="/app/safety"
                className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-primary bg-card px-4 type-caption font-bold text-primary no-underline hover:bg-subtle"
              >
                Open Safety warnings
              </Link>
            </div>
          )}
        </section>
      )}

      {/* Current medicines list */}
      <section aria-labelledby="current-meds-heading" className="space-y-4">
        <h2 id="current-meds-heading" className="type-heading text-ink">
          Saved medicines ({activeProfile.medicines.length})
        </h2>

        {activeProfile.medicines.length === 0 ? (
          <div className="space-y-3 rounded-[24px] bg-card p-6">
            <h3 className="type-heading text-ink">No medicines added yet</h3>
            <p className="type-body text-muted">
              Type a medicine name above or scan a prescription to check for clashes.
            </p>
            {!activeProfile.isChildManaged && (
              <Link
                to="/app/scan"
                className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                Scan a prescription
              </Link>
            )}
          </div>
        ) : (
          <ul className="space-y-3">
            {activeProfile.medicines.map((med) => {
              const needsTime = medicineNeedsTime(med.scheduleNote);
              const isEditingThis = editingMedId === med.id;
              return (
                <li
                  key={med.id}
                  className="space-y-4 rounded-[28px] border border-border-subtle bg-card p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1">
                      <h3 className="type-heading text-ink">{med.name}</h3>
                      {med.scheduleNote && (
                        <p className="type-caption text-muted">
                          {formatMedicineLineText(med.scheduleNote)}
                        </p>
                      )}
                      <p className="type-caption font-bold text-ink">
                        {med.resolvedIngredient ? (
                          <span>Active ingredient: {med.resolvedIngredient}</span>
                        ) : (
                          <span className="text-unknown-fg">
                            Ingredient: Not in our checked list (grey)
                          </span>
                        )}
                      </p>
                    </div>

                    {!activeProfile.isChildManaged && (
                      <div className="flex flex-wrap items-center gap-2">
                        {needsTime && !isEditingThis && (
                          <button
                            type="button"
                            onClick={() => openSetTimeEditor(med.id, med.scheduleNote)}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-primary bg-subtle px-4 type-caption font-bold text-primary hover:bg-card"
                          >
                            <Clock className="h-4 w-4" aria-hidden="true" />
                            <span>Set time</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => removeMedicineFromActiveProfile(med.id)}
                          className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-muted hover:bg-subtle hover:text-ink"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {isEditingThis && (
                    <div className="space-y-4 rounded-[20px] border border-border-subtle bg-canvas p-4">
                      <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3">
                        <span className="type-caption font-bold text-ink">Only when needed</span>
                        <input
                          type="checkbox"
                          checked={editAsNeeded}
                          onChange={(e) => {
                            setEditAsNeeded(e.target.checked);
                            setEditError(null);
                          }}
                          className="h-5 w-5 accent-[#0E7C86]"
                        />
                      </label>

                      {!editAsNeeded && (
                        <>
                          <div className="space-y-2">
                            <p className="type-caption font-bold text-ink">Times per day</p>
                            <div className="grid grid-cols-4 gap-2">
                              {[1, 2, 3, 4].map((n) => (
                                <button
                                  key={n}
                                  type="button"
                                  aria-pressed={editTimesPerDay === n}
                                  onClick={() => {
                                    setEditTimesPerDay(n);
                                    const defs = getDefaultTimesForCount(n);
                                    setEditDoseTimes((prev) => defs.map((d, i) => prev[i] || d));
                                  }}
                                  className={[
                                    'min-h-[44px] rounded-[12px] border type-caption font-bold',
                                    editTimesPerDay === n
                                      ? 'border-primary bg-primary text-on-primary'
                                      : 'border-border-subtle bg-card text-ink',
                                  ].join(' ')}
                                >
                                  {n}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid gap-3 sm:grid-cols-2">
                            {editDoseTimes.map((tVal, tIdx) => (
                              <div key={`edit-${med.id}-${tIdx}`}>
                                <label
                                  htmlFor={`edit-time-${med.id}-${tIdx}`}
                                  className="block type-caption font-bold text-muted"
                                >
                                  Dose {tIdx + 1} time
                                </label>
                                <input
                                  id={`edit-time-${med.id}-${tIdx}`}
                                  type="time"
                                  value={tVal}
                                  onChange={(e) => {
                                    setEditError(null);
                                    setEditDoseTimes((prev) =>
                                      prev.map((x, i) => (i === tIdx ? e.target.value : x)),
                                    );
                                  }}
                                  className="mt-1 min-h-[48px] w-full rounded-[14px] border border-border-subtle bg-card px-3.5 type-body font-bold text-ink"
                                />
                              </div>
                            ))}
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              aria-pressed={editDays.length === 0}
                              onClick={() => setEditDays([])}
                              className={[
                                'min-h-[44px] rounded-full border px-3.5 type-caption font-bold',
                                editDays.length === 0
                                  ? 'border-primary bg-primary text-on-primary'
                                  : 'border-border-subtle bg-card text-ink',
                              ].join(' ')}
                            >
                              Every day
                            </button>
                            {WEEKDAY_OPTIONS.map((day) => {
                              const active = editDays.includes(day);
                              return (
                                <button
                                  key={day}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() =>
                                    setEditDays((prev) =>
                                      prev.includes(day)
                                        ? prev.filter((d) => d !== day)
                                        : [...prev, day],
                                    )
                                  }
                                  className={[
                                    'min-h-[44px] min-w-[44px] rounded-full border px-3 type-caption font-bold',
                                    active
                                      ? 'border-primary bg-primary text-on-primary'
                                      : 'border-border-subtle bg-card text-ink',
                                  ].join(' ')}
                                >
                                  {day}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}

                      <div className="flex flex-wrap gap-2">
                        {MEAL_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            aria-pressed={editMeal === opt}
                            onClick={() => setEditMeal(opt)}
                            className={[
                              'min-h-[44px] rounded-full border px-3.5 type-caption font-bold',
                              editMeal === opt
                                ? 'border-primary bg-primary text-on-primary'
                                : 'border-border-subtle bg-card text-ink',
                            ].join(' ')}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>

                      {editError && (
                        <p role="alert" className="type-caption font-bold text-danger-fg">
                          {editError}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveMedTime(med.id)}
                          className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary hover:bg-primary-hover"
                        >
                          Save schedule
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingMedId(null)}
                          className="inline-flex min-h-[44px] items-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-muted hover:text-ink"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  <AboutMedicineCard
                    medicineName={med.name}
                    ingredient={med.resolvedIngredient}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
        </div>

        {/* Right-hand context rail: safety status and refills */}
        <aside aria-label="Medicines context" className="space-y-4">
          <SafetyContextCard />
          <LowStockContextCard />
        </aside>
      </div>
    </div>
  );
}
