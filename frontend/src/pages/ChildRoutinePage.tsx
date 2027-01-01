import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Lock, RotateCcw, Sparkles } from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand } from '../components/layout/PageHeaderBand';
import { useDoseLogs } from '../context/DoseLogContext';
import { useAuth } from '../context/AuthContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { supabase } from '../lib/supabase';
import {
  isSessionExpiredError,
  toPlainServiceError,
  withTimeout,
} from '../lib/plainErrors';
import { PillPicture } from '../components/today/PillPicture';
import {
  GENTLE_STICKERS,
  GentleStickerSvg,
  TimeOfDayBigPicture,
  type GentleStickerId,
} from '../components/child/ChildIllustrations';
import type { TimeOfDay } from '../data/demoDoses';

interface ChildProfileRow {
  id: string;
  full_name: string;
  age: number;
  allergies: string[];
  notes: string;
}

const DEMO_STICKER_STORAGE_KEY = 'paracetamol.demo.childStickers.v1';

const PERIOD_FRIENDLY_LABELS: Record<TimeOfDay, { title: string; cue: string }> = {
  morning: { title: 'Morning time', cue: 'After waking up and breakfast' },
  afternoon: { title: 'Afternoon time', cue: 'After lunch' },
  evening: { title: 'Evening time', cue: 'After play or evening snack' },
  night: { title: 'Bedtime', cue: 'After dinner, before sleep' },
};

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadDemoStickers(): Record<string, GentleStickerId> {
  try {
    const raw = localStorage.getItem(DEMO_STICKER_STORAGE_KEY);
    if (!raw) return { 'aarav-am-1': 'sun' };
    const parsed = JSON.parse(raw) as Record<string, GentleStickerId>;
    return parsed && typeof parsed === 'object' ? parsed : { 'aarav-am-1': 'sun' };
  } catch {
    return { 'aarav-am-1': 'sun' };
  }
}

function saveDemoStickers(map: Record<string, GentleStickerId>): void {
  try {
    localStorage.setItem(DEMO_STICKER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Simple child routine view with big pictures and gentle stickers.
 * INVARIANT: A child can NEVER add, edit, or remove medicines here.
 */
export function ChildRoutinePage() {
  const { isSignedInMode, profiles } = useDemoFamily();
  const { getTodayStatesForProfile, logDoseAction, restoreDoseLog } = useDoseLogs();
  const { user, handleSessionExpired } = useAuth();
  const { announce } = useAppSettings();

  const [demoStickers, setDemoStickers] = useState<Record<string, GentleStickerId>>(() =>
    loadDemoStickers(),
  );
  const [selectedSticker, setSelectedSticker] = useState<GentleStickerId>('star');
  const [lastUndo, setLastUndo] = useState<{
    doseId: string;
    previousLog: ReturnType<typeof logDoseAction>;
    medicineName: string;
  } | null>(null);

  // Signed-in parent-managed children & stickers
  const [children, setChildren] = useState<ChildProfileRow[]>([]);
  const [selectedChildId, setSelectedChildId] = useState<string>('');
  const [signedInStickers, setSignedInStickers] = useState<Record<string, GentleStickerId>>({});
  const [loadingChildren, setLoadingChildren] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSignedInChildRoutine = useCallback(async () => {
    if (!isSignedInMode || !supabase || !user) return;
    setLoadingChildren(true);
    setErrorMsg(null);
    const today = todayDateKey();

    try {
      const [{ data: childRows, error: childErr }, { data: stickerRows, error: stErr }] =
        await withTimeout(
          Promise.all([
            supabase
              .from('child_profiles')
              .select('id, full_name, age, allergies, notes')
              .eq('parent_user_id', user.id)
              .order('created_at', { ascending: true }),
            supabase
              .from('child_routine_stickers')
              .select('child_profile_id, routine_slot, sticker_id')
              .eq('parent_user_id', user.id)
              .eq('date_key', today),
          ]),
          12000,
        );

      const firstErr = childErr || stErr;
      if (firstErr) {
        if (isSessionExpiredError(firstErr)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(firstErr, 'database'));
        return;
      }

      const mappedChildren = (childRows ?? []) as ChildProfileRow[];
      setChildren(mappedChildren);
      if (mappedChildren.length > 0 && !selectedChildId) {
        setSelectedChildId(mappedChildren[0].id);
      }

      const stickerMap: Record<string, GentleStickerId> = {};
      for (const row of stickerRows ?? []) {
        const key = `${row.child_profile_id}:${row.routine_slot}`;
        stickerMap[key] = row.sticker_id as GentleStickerId;
      }
      setSignedInStickers(stickerMap);
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    } finally {
      setLoadingChildren(false);
    }
  }, [isSignedInMode, user, selectedChildId, handleSessionExpired]);

  useEffect(() => {
    void loadSignedInChildRoutine();
  }, [loadSignedInChildRoutine]);

  // Guest demo always shows Aarav (the parent-managed child profile)
  const demoChild = useMemo(
    () => profiles.find((p) => p.isChildManaged) ?? profiles[profiles.length - 1],
    [profiles],
  );

  const demoChildStates = useMemo(
    () => (isSignedInMode ? [] : getTodayStatesForProfile(demoChild.id)),
    [isSignedInMode, getTodayStatesForProfile, demoChild.id],
  );

  const handleMarkDemoStepDone = (doseId: string) => {
    const state = demoChildStates.find((s) => s.dose.id === doseId);
    if (!state) return;

    const previousLog = logDoseAction(state.dose, 'taken');
    const nextStickers = { ...demoStickers, [doseId]: selectedSticker };
    setDemoStickers(nextStickers);
    saveDemoStickers(nextStickers);
    setLastUndo({ doseId, previousLog, medicineName: state.dose.medicineName });
    announce(`Added a gentle sticker for ${state.dose.medicineName}.`);
  };

  const handleUndoDemoStep = () => {
    if (!lastUndo) return;
    restoreDoseLog(lastUndo.doseId, lastUndo.previousLog);
    const nextStickers = { ...demoStickers };
    delete nextStickers[lastUndo.doseId];
    setDemoStickers(nextStickers);
    saveDemoStickers(nextStickers);
    setLastUndo(null);
    announce('Undid last routine step.');
  };

  const handlePickSignedInSticker = async (slot: TimeOfDay) => {
    if (!isSignedInMode || !supabase || !user || !selectedChildId) return;
    setErrorMsg(null);
    const today = todayDateKey();
    const key = `${selectedChildId}:${slot}`;

    try {
      const { error } = await withTimeout(
        supabase.from('child_routine_stickers').upsert(
          {
            parent_user_id: user.id,
            child_profile_id: selectedChildId,
            date_key: today,
            routine_slot: slot,
            sticker_id: selectedSticker,
          },
          { onConflict: 'parent_user_id,child_profile_id,date_key,routine_slot' },
        ),
        12000,
      );
      if (error) {
        if (isSessionExpiredError(error)) void handleSessionExpired();
        setErrorMsg(toPlainServiceError(error, 'database'));
        return;
      }

      setSignedInStickers((prev) => ({ ...prev, [key]: selectedSticker }));
      announce(`Placed gentle sticker on ${PERIOD_FRIENDLY_LABELS[slot].title}.`);
    } catch (err) {
      setErrorMsg(toPlainServiceError(err, 'database'));
    }
  };

  const activeSignedInChild = children.find((c) => c.id === selectedChildId) ?? children[0] ?? null;

  const stickerCount = isSignedInMode
    ? activeSignedInChild
      ? (['morning', 'afternoon', 'evening', 'night'] as TimeOfDay[]).filter(
          (slot) => Boolean(signedInStickers[`${activeSignedInChild.id}:${slot}`]),
        ).length
      : 0
    : demoChildStates.filter((s) => s.status === 'taken').length;

  return (
    <div className="space-y-8">
      <PageHeaderBand>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="type-display text-ink">Child routine</h1>
              <p className="mt-1.5 max-w-[54ch] type-body text-muted">
                Parent-managed routine with pictures and stickers.
              </p>
            </div>

            <Link
              to="/app/today"
              className="inline-flex min-h-[48px] items-center justify-center rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink no-underline hover:bg-card"
            >
              Back to Today
            </Link>
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      {/* Explicit parent-only guard: a child cannot edit medicines */}
      <section
        aria-label="Parent managed protection"
        className="flex items-start gap-3 rounded-[24px] border border-caution-fg/30 bg-caution-bg p-5 text-caution-fg"
      >
        <Lock className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="space-y-1">
          <p className="type-body font-bold">Parent managed — medicines are locked</p>
          <p className="max-w-[64ch] type-caption text-ink">
            A child cannot add, edit, or delete medicines in this view. Always take medicines
            together with a parent or caregiver.
          </p>
        </div>
      </section>

      {/* Gentle sticker picker */}
      <section
        aria-labelledby="sticker-picker-heading"
        className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 id="sticker-picker-heading" className="type-heading text-ink">
              Choose a gentle sticker
            </h2>
          </div>
          <span className="rounded-full bg-safe-bg px-3.5 py-1 type-caption font-bold text-safe-fg">
            {stickerCount} {stickerCount === 1 ? 'sticker' : 'stickers'} today
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {GENTLE_STICKERS.map((sticker) => {
            const isSelected = selectedSticker === sticker.id;
            return (
              <button
                key={sticker.id}
                type="button"
                onClick={() => setSelectedSticker(sticker.id)}
                aria-pressed={isSelected}
                className={[
                  'flex min-h-[84px] flex-col items-center justify-center gap-1.5 rounded-[20px] border p-3 text-center transition-colors',
                  isSelected
                    ? 'border-primary bg-subtle text-ink'
                    : 'border-border-subtle bg-canvas text-ink hover:bg-subtle',
                ].join(' ')}
              >
                <GentleStickerSvg stickerId={sticker.id} sizeClass="h-10 w-10" />
                <span className="type-caption font-bold">{sticker.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-[20px] border border-danger-fg/30 bg-danger-bg p-4 type-caption font-bold text-danger-fg"
        >
          {errorMsg}
        </div>
      )}

      {/* Demo mode: Aarav's big-picture routine cards */}
      {!isSignedInMode ? (
        <section aria-labelledby="demo-child-routine-heading" className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="demo-child-routine-heading" className="type-heading text-ink">
              {demoChild.shortName}&apos;s routine today (Age {demoChild.age})
            </h2>
            <p className="type-caption text-muted">Sample child routine (parent-managed)</p>
          </div>

          <ol className="space-y-4">
            {demoChildStates.map((state) => {
              const { dose } = state;
              const isDone = state.status === 'taken';
              const stickerId = demoStickers[dose.id] || 'sun';
              const periodMeta = PERIOD_FRIENDLY_LABELS[dose.timeOfDay];

              return (
                <li
                  key={dose.id}
                  className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-5"
                >
                  <div className="flex flex-wrap items-center gap-5">
                    <TimeOfDayBigPicture period={dose.timeOfDay} />
                    <PillPicture shape={dose.pillShape} />

                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="type-caption font-bold text-primary">
                        {periodMeta.title} · {dose.timeLabel}
                      </p>
                      <h3 className="type-heading text-ink">{dose.medicineName}</h3>
                      <p className="type-body text-ink">{dose.doseDetail}</p>
                      <p className="type-caption text-muted">{dose.foodInstruction}</p>
                    </div>

                    {isDone && (
                      <div className="flex flex-col items-center gap-1 rounded-[20px] border border-safe-fg/30 bg-safe-bg px-4 py-3 text-safe-fg">
                        <GentleStickerSvg stickerId={stickerId} sizeClass="h-12 w-12" />
                        <span className="type-caption font-bold">Done with parent</span>
                      </div>
                    )}
                  </div>

                  {!isDone && (
                    <div className="border-t border-border-subtle pt-4">
                      <button
                        type="button"
                        onClick={() => handleMarkDemoStepDone(dose.id)}
                        className="inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover sm:w-auto"
                      >
                        <Check className="h-5 w-5" aria-hidden="true" />
                        <span>Done with a parent — add sticker</span>
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {lastUndo && (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-subtle px-5 py-3.5"
            >
              <p className="type-caption font-bold text-ink">
                Added a gentle sticker for {lastUndo.medicineName}.
              </p>
              <button
                type="button"
                onClick={handleUndoDemoStep}
                className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Undo</span>
              </button>
            </div>
          )}
        </section>
      ) : (
        /* Signed-in mode: parent-managed child profiles from Supabase */
        <section aria-labelledby="signedin-child-routine-heading" className="space-y-5">
          <h2 id="signedin-child-routine-heading" className="type-heading text-ink">
            Parent-managed child routines
          </h2>

          {loadingChildren ? (
            <div className="rounded-[24px] border border-border-subtle bg-card p-6">
              <p className="type-body text-muted">Loading child profiles...</p>
            </div>
          ) : children.length === 0 ? (
            <div className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4">
              <p className="type-body text-ink">
                No child profiles are linked to your account yet.
              </p>
              <p className="max-w-[58ch] type-caption text-muted">
                Children use their own separate Paracetamol accounts and can join your family group
                with a 48-hour invite code.
              </p>
              <Link
                to="/app/family"
                className="inline-flex min-h-[52px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                Open Family and sharing
              </Link>
            </div>
          ) : (
            <>
              {children.length > 1 && (
                <div className="flex flex-wrap gap-2">
                  {children.map((child) => (
                    <button
                      key={child.id}
                      type="button"
                      onClick={() => setSelectedChildId(child.id)}
                      aria-pressed={activeSignedInChild?.id === child.id}
                      className={[
                        'min-h-[48px] rounded-full border px-5 type-caption font-bold',
                        activeSignedInChild?.id === child.id
                          ? 'border-primary bg-primary text-on-primary'
                          : 'border-border-subtle bg-card text-ink hover:bg-subtle',
                      ].join(' ')}
                    >
                      {child.full_name} (Age {child.age})
                    </button>
                  ))}
                </div>
              )}

              {activeSignedInChild && (
                <div className="space-y-4">
                  <div className="rounded-[24px] border border-border-subtle bg-subtle p-5 space-y-1">
                    <p className="type-body font-bold text-ink">
                      {activeSignedInChild.full_name} · Age {activeSignedInChild.age}
                    </p>
                    {activeSignedInChild.notes && (
                      <p className="type-caption text-muted">
                        Parent note: {activeSignedInChild.notes}
                      </p>
                    )}
                  </div>

                  <ol className="grid gap-4 sm:grid-cols-2">
                    {(['morning', 'afternoon', 'evening', 'night'] as TimeOfDay[]).map((slot) => {
                      const periodMeta = PERIOD_FRIENDLY_LABELS[slot];
                      const sticker = signedInStickers[`${activeSignedInChild.id}:${slot}`];

                      return (
                        <li
                          key={slot}
                          className="flex flex-col justify-between gap-4 rounded-[28px] border border-border-subtle bg-card p-6"
                        >
                          <div className="flex items-center gap-4">
                            <TimeOfDayBigPicture period={slot} />
                            <div className="space-y-1">
                              <h3 className="type-heading text-ink">{periodMeta.title}</h3>
                              <p className="type-caption text-muted">{periodMeta.cue}</p>
                            </div>
                          </div>

                          {sticker ? (
                            <div className="flex items-center justify-between gap-3 rounded-[20px] border border-safe-fg/30 bg-safe-bg px-4 py-3 text-safe-fg">
                              <div className="flex items-center gap-3">
                                <GentleStickerSvg stickerId={sticker} sizeClass="h-11 w-11" />
                                <span className="type-body font-bold">Done with parent</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => void handlePickSignedInSticker(slot)}
                                className="min-h-[48px] rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
                              >
                                Change sticker
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handlePickSignedInSticker(slot)}
                              className="inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-full bg-primary px-5 type-body font-bold text-on-primary hover:bg-primary-hover"
                            >
                              <Check className="h-5 w-5" aria-hidden="true" />
                              <span>Done with parent — place sticker</span>
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
