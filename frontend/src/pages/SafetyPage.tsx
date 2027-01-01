import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  HelpCircle,
  RefreshCw,
  ShieldAlert,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useSafetyCheck } from '../context/SafetyCheckContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { useSpeechFeedback } from '../hooks/useSpeechFeedback';
import { AboutMedicineCard } from '../components/medicines/AboutMedicineCard';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand, type HeaderSummaryItem } from '../components/layout/PageHeaderBand';
import type { ReasonSeverity, SafetyStatus } from '../lib/safetyApi';
import {
  getTranslation,
  translateOverallSafetyMessage,
  translateSafetyReason,
} from '../i18n';
import type { AppTranslation } from '../i18n/en';
import { buildWarningSpeechText } from '../lib/speech';

function statusPalette(status: SafetyStatus | ReasonSeverity, t: AppTranslation) {
  if (status === 'red') {
    return {
      card: 'border-danger-fg/35 bg-danger-bg text-danger-fg',
      badge: 'border-danger-fg/30 bg-card text-danger-fg',
      label: t.safety.badgeRed,
      Icon: ShieldAlert,
    };
  }
  if (status === 'yellow') {
    return {
      card: 'border-caution-fg/35 bg-caution-bg text-caution-fg',
      badge: 'border-caution-fg/30 bg-card text-caution-fg',
      label: t.safety.badgeYellow,
      Icon: AlertTriangle,
    };
  }
  if (status === 'green') {
    return {
      card: 'border-safe-fg/35 bg-safe-bg text-safe-fg',
      badge: 'border-safe-fg/30 bg-card text-safe-fg',
      label: t.safety.badgeGreen,
      Icon: Check,
    };
  }
  return {
    card: 'border-unknown-fg/30 bg-unknown-bg text-unknown-fg',
    badge: 'border-unknown-fg/25 bg-card text-unknown-fg',
    label: t.safety.badgeGrey,
    Icon: HelpCircle,
  };
}

export function SafetyPage() {
  const { activeProfile } = useDemoFamily();
  const { language } = useAppSettings();
  const { result, isLoading, refreshCheck } = useSafetyCheck();
  const {
    speakingId,
    notice: speechNotice,
    canFallbackToEnglish,
    speak,
    readFallbackInEnglish,
    dismissNotice,
  } = useSpeechFeedback();
  const t = getTranslation(language);

  const overall = result ? statusPalette(result.status, t) : null;
  const showDraftNotice = !t.safetyTranslationReviewed;
  const warningCount = (result?.reasons ?? []).filter(
    (r) => r.severity === 'red' || r.severity === 'yellow',
  ).length;
  const headerSummary: HeaderSummaryItem[] = [
    {
      label:
        result?.status === 'red'
          ? 'Status: Red clash'
          : result?.status === 'yellow'
            ? 'Status: Yellow check'
            : result?.status === 'green'
              ? 'Status: Green checked'
              : 'Status: Grey unchecked',
      tone:
        result?.status === 'red'
          ? 'danger'
          : result?.status === 'yellow'
            ? 'caution'
            : result?.status === 'green'
              ? 'safe'
              : 'neutral',
    },
    {
      label: `${activeProfile.medicines.length} ${activeProfile.medicines.length === 1 ? 'medicine' : 'medicines'} checked`,
    },
    {
      label: `${activeProfile.allergies.length} ${activeProfile.allergies.length === 1 ? 'allergy' : 'allergies'}`,
      tone: activeProfile.allergies.length > 0 ? 'caution' : 'neutral',
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeaderBand summaryItems={headerSummary}>
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="type-display text-ink">{t.safety.title}</h1>
              <p className="mt-1.5 max-w-[54ch] type-body text-muted">
                {t.safety.subtitle(activeProfile.shortName)}
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void refreshCheck()}
                disabled={isLoading}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink hover:bg-card disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{isLoading ? t.safety.checking : t.safety.checkAgain}</span>
              </button>

              <Link
                to="/app/medicines"
                className="inline-flex min-h-[48px] items-center justify-center rounded-full bg-primary px-5 type-caption font-bold text-on-primary no-underline hover:bg-primary-hover"
              >
                {t.safety.addOrEditMedicines}
              </Link>
            </div>
          </div>

          <PersonChooser />
        </div>
      </PageHeaderBand>

      <div className="two-col-layout">
        <div className="min-w-0 space-y-6">

      {speechNotice && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-border-subtle bg-subtle px-4 py-3 type-caption font-bold text-ink"
        >
          <span>{speechNotice}</span>
          <div className="flex flex-wrap items-center gap-2">
            {canFallbackToEnglish && (
              <button
                type="button"
                onClick={() => void readFallbackInEnglish()}
                className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
              >
                Read in English
              </button>
            )}
            <button
              type="button"
              onClick={dismissNotice}
              className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-muted hover:bg-card"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Draft translation notice for Hindi / Marathi */}
      {showDraftNotice && (
        <div
          role="note"
          className="rounded-[20px] border border-caution-fg/30 bg-caution-bg px-4 py-3 type-caption font-bold text-caution-fg"
        >
          {t.draftTranslationNotice}
        </div>
      )}

      {/* Overall safety state banner */}
      {isLoading && !result ? (
        <section
          aria-live="polite"
          className="rounded-[28px] border border-unknown-fg/25 bg-unknown-bg p-6 text-unknown-fg"
        >
          <p className="type-body font-bold">{t.safety.runningRules}</p>
        </section>
      ) : (
        result &&
        overall && (
          <section
            aria-label="Overall safety result"
            aria-live="polite"
            className={`rounded-[28px] border p-6 sm:p-7 space-y-3 ${overall.card}`}
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 type-caption font-bold ${overall.badge}`}
              >
                <overall.Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{overall.label}</span>
              </span>
              {!result.backendReachable && (
                <span className="inline-flex items-center rounded-full border border-unknown-fg/30 bg-card px-3 py-1 type-caption font-bold text-unknown-fg">
                  {t.safety.serverUnreachable}
                </span>
              )}
            </div>

            <h2 className="type-heading text-current">
              {translateOverallSafetyMessage(result, t)}
            </h2>
            <p className="max-w-[60ch] type-caption text-ink">
              {result.coverage_summary ? `${result.coverage_summary} · ` : ''}
              {t.safety.checkedCount(
                activeProfile.medicines.length,
                activeProfile.allergies.length,
                activeProfile.shortName,
              )}
            </p>
            <p className="type-caption text-muted">
              This check does not replace advice from your doctor or pharmacist.
            </p>
          </section>
        )
      )}

      {/* Detailed reasons */}
      {result && result.reasons.length > 0 && (
        <section aria-labelledby="findings-heading" className="space-y-4">
          <h2 id="findings-heading" className="type-heading text-ink">
            {t.safety.detailsHeading(result.reasons.length)}
          </h2>

          <div className="space-y-4">
            {result.reasons.map((reason, idx) => {
              const palette = statusPalette(reason.severity, t);
              const localized = translateSafetyReason(reason, result.backendReachable, t);
              const reasonSpeechId = `safety-reason-${idx}`;
              const isReadingThis = speakingId === reasonSpeechId;

              return (
                <article
                  key={`${reason.type}-${reason.title}-${idx}`}
                  className={`rounded-[28px] border p-6 space-y-4 ${palette.card}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 type-caption font-bold ${palette.badge}`}
                      >
                        <palette.Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          {palette.label}
                          {reason.severity_level ? ` (${reason.severity_level})` : ''}
                        </span>
                      </span>

                      {!reason.verified && (
                        <span className="inline-flex items-center rounded-full border border-current/30 bg-card px-3 py-1 type-caption font-bold text-ink">
                          {t.safety.notYetVerified}
                        </span>
                      )}

                      {reason.is_example && (
                        <span className="inline-flex items-center rounded-full border border-current/30 bg-card px-3 py-1 type-caption font-bold text-muted">
                          Example rule
                        </span>
                      )}

                      {showDraftNotice && (
                        <span className="inline-flex items-center rounded-full border border-current/30 bg-card px-3 py-1 type-caption font-bold text-ink">
                          Draft translation, not yet reviewed
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {reason.medicines.length > 0 && (
                        <p className="type-caption font-bold text-ink">
                          {reason.medicines.join(' + ')}
                        </p>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          void speak(reasonSpeechId, (lang) =>
                            buildWarningSpeechText(reason, result.backendReachable, lang),
                          )
                        }
                        aria-pressed={isReadingThis}
                        aria-label={
                          isReadingThis
                            ? `Stop reading warning ${localized.title}`
                            : `Listen to warning ${localized.title}`
                        }
                        className="inline-flex min-h-[48px] items-center gap-1.5 rounded-full border border-current/30 bg-card px-4 type-caption font-bold text-ink hover:bg-canvas"
                      >
                        {isReadingThis ? (
                          <VolumeX className="h-4 w-4 text-primary" aria-hidden="true" />
                        ) : (
                          <Volume2 className="h-4 w-4 text-primary" aria-hidden="true" />
                        )}
                        <span>{isReadingThis ? 'Stop' : 'Listen'}</span>
                      </button>
                    </div>
                  </div>

                  <h3 className="type-heading text-current">{localized.title}</h3>

                  <dl className="grid gap-3 rounded-[20px] border border-border-subtle bg-card p-5 text-ink">
                    <div>
                      <dt className="type-caption font-bold text-muted">{t.safety.whatLabel}</dt>
                      <dd className="mt-0.5 max-w-[60ch] type-body">{localized.what}</dd>
                    </div>
                    <div>
                      <dt className="type-caption font-bold text-muted">{t.safety.whyLabel}</dt>
                      <dd className="mt-0.5 max-w-[60ch] type-body">{localized.why}</dd>
                    </div>
                    <div>
                      <dt className="type-caption font-bold text-muted">
                        {t.safety.whatToDoLabel}
                      </dt>
                      <dd className="mt-0.5 max-w-[60ch] type-body font-bold">
                        {localized.whatToDo}
                      </dd>
                    </div>
                    <div className="border-t border-border-subtle pt-3">
                      <dt className="type-caption font-bold text-muted">{t.safety.sourceLabel}</dt>
                      <dd className="mt-0.5 type-caption text-muted">
                        {reason.data_source && (
                          <span className="font-bold text-ink">
                            {reason.data_source}
                            {reason.last_updated ? ` (updated ${reason.last_updated})` : ''}
                            {reason.source_link ? ' · ' : ''}
                          </span>
                        )}
                        {reason.source_link ? (
                          <a
                            href={reason.source_link}
                            target="_blank"
                            rel="noreferrer"
                            className="font-bold text-primary underline"
                          >
                            {reason.source_link}
                          </a>
                        ) : !reason.data_source ? (
                          <span>{t.safety.sourcePending}</span>
                        ) : null}
                      </dd>
                    </div>
                  </dl>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Food and alcohol cautions */}
      {result && result.food_alcohol_cautions.length > 0 && (
        <section aria-labelledby="food-alcohol-heading" className="space-y-4">
          <div>
            <h2 id="food-alcohol-heading" className="type-heading text-ink">
              Food and alcohol cautions ({result.food_alcohol_cautions.length})
            </h2>
            <p className="mt-1 max-w-[60ch] type-caption text-muted">
              Checked against example food and alcohol caution rules. These do not replace advice
              from your doctor or pharmacist.
            </p>
          </div>

          <div className="space-y-4">
            {result.food_alcohol_cautions.map((caution, idx) => (
              <article
                key={`${caution.ingredient}-${caution.trigger_type}-${idx}`}
                className="rounded-[28px] border border-caution-fg/35 bg-caution-bg p-6 space-y-3 text-caution-fg"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-caution-fg/30 bg-card px-3 py-1 type-caption font-bold text-caution-fg">
                      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>
                        {caution.trigger_type === 'alcohol' ? 'Alcohol caution' : 'Food caution'}
                      </span>
                    </span>
                    {!caution.verified && (
                      <span className="inline-flex items-center rounded-full border border-caution-fg/30 bg-card px-3 py-1 type-caption font-bold text-ink">
                        Not yet verified
                      </span>
                    )}
                    {caution.is_example && (
                      <span className="inline-flex items-center rounded-full border border-caution-fg/25 bg-card px-3 py-1 type-caption font-bold text-muted">
                        Example rule
                      </span>
                    )}
                  </div>
                  <p className="type-caption font-bold text-ink">
                    {caution.medicine} · {caution.trigger_label}
                  </p>
                </div>

                <div className="space-y-2 rounded-[20px] border border-border-subtle bg-card p-4 text-ink">
                  <p className="max-w-[60ch] type-body">{caution.message}</p>
                  <p className="max-w-[60ch] type-body font-bold">{caution.what_to_do}</p>
                  <p className="border-t border-border-subtle pt-2 type-caption text-muted">
                    {caution.source_link || t.safety.sourcePending}
                  </p>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Generic-alternative notes */}
      {result && result.generic_alternatives.length > 0 && (
        <section
          aria-labelledby="generic-notes-heading"
          className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4"
        >
          <div>
            <h2 id="generic-notes-heading" className="type-heading text-ink">
              Generic-alternative notes
            </h2>
            <p className="mt-1 max-w-[60ch] type-caption text-muted">
              Same active ingredient options you can ask about. Always confirm with your pharmacist
              before switching brands.
            </p>
          </div>

          <ul className="space-y-3">
            {result.generic_alternatives.map((item, idx) => (
              <li
                key={`${item.medicine}-${idx}`}
                className="rounded-[20px] border border-border-subtle bg-subtle p-4 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="type-body font-bold text-ink">
                    {item.medicine} → {item.generic_name}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {!item.verified && (
                      <span className="inline-flex items-center rounded-full border border-border-subtle bg-card px-3 py-1 type-caption font-bold text-ink">
                        Not yet verified
                      </span>
                    )}
                    {item.is_example && (
                      <span className="inline-flex items-center rounded-full border border-border-subtle bg-card px-3 py-1 type-caption font-bold text-muted">
                        Example note
                      </span>
                    )}
                  </div>
                </div>
                <p className="max-w-[60ch] type-body text-ink">{item.note}</p>
                <p className="type-caption text-muted">
                  {item.source_link || t.safety.sourcePending}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Checked medicines summary (medicine names stay in English) */}
      {result && result.resolved_medicines.length > 0 && (
        <section
          aria-labelledby="resolved-heading"
          className="rounded-[28px] border border-border-subtle bg-card p-6 space-y-4"
        >
          <h2 id="resolved-heading" className="type-heading text-ink">
            {t.safety.includedMedicinesHeading}
          </h2>

          <ul className="divide-y divide-border-subtle">
            {result.resolved_medicines.map((med, idx) => {
              const checkStatus =
                med.check_status ?? (med.known && med.ingredient ? 'checked' : 'not_checked');
              const ingredientLabel =
                med.ingredients && med.ingredients.length > 0
                  ? med.ingredients.join(' + ')
                  : med.ingredient;
              return (
                <li
                  key={`${med.input_name}-${idx}`}
                  className="space-y-3 py-4 first:pt-0 last:pb-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <span className="type-body font-bold text-ink">{med.input_name}</span>
                      {ingredientLabel && (
                        <p className="type-caption text-muted">
                          {t.safety.ingredientPrefix}: {ingredientLabel}
                          {med.data_source ? ` · ${med.data_source}` : ''}
                        </p>
                      )}
                    </div>

                    {checkStatus === 'checked' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-safe-fg/30 bg-safe-bg px-3 py-1 type-caption font-bold text-safe-fg">
                        <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Checked</span>
                      </span>
                    ) : checkStatus === 'partly_checked' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-caution-fg/30 bg-caution-bg px-3 py-1 type-caption font-bold text-caution-fg">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Partly checked</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-unknown-fg/30 bg-unknown-bg px-3 py-1 type-caption font-bold text-unknown-fg">
                        <HelpCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Not checked</span>
                      </span>
                    )}
                  </div>

                  {checkStatus !== 'checked' && (
                    <p className="rounded-[14px] border border-border-subtle bg-canvas px-3.5 py-2.5 type-caption font-bold text-ink">
                      {med.status_message ||
                        "We couldn't check this medicine. Please ask your doctor or pharmacist."}
                    </p>
                  )}

                  <AboutMedicineCard
                    medicineName={med.input_name}
                    ingredient={med.ingredient}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      )}
        </div>

        {/* Right-hand context rail: checked profile allergies & quick actions */}
        <aside aria-label="Safety context" className="space-y-4">
          <section className="space-y-3 rounded-[24px] bg-card p-5">
            <h2 className="type-caption font-bold text-ink">
              Checked for {activeProfile.shortName}
            </h2>
            <dl className="space-y-2 type-caption">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Warnings found</dt>
                <dd className="font-bold text-ink">{warningCount}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted">Medicines listed</dt>
                <dd className="font-bold text-ink">{activeProfile.medicines.length}</dd>
              </div>
              <div>
                <dt className="text-muted">Allergies on profile</dt>
                <dd className="mt-1 font-bold text-ink">
                  {activeProfile.allergies.length > 0
                    ? activeProfile.allergies.join(', ')
                    : 'None recorded'}
                </dd>
              </div>
            </dl>
            <div className="flex flex-col gap-2 pt-1">
              <Link
                to="/app/profile"
                className="inline-flex min-h-[48px] w-full items-center justify-center rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink no-underline hover:bg-canvas"
              >
                Review health profile
              </Link>
              <Link
                to="/app/card"
                className="inline-flex min-h-[48px] w-full items-center justify-center rounded-[12px] bg-subtle px-4 type-caption font-bold text-ink no-underline hover:bg-canvas"
              >
                Open Emergency card
              </Link>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
