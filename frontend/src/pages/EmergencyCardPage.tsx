import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Printer, ShieldAlert, WifiOff } from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { getTranslation } from '../i18n';
import type { ConfirmedConditionItem } from '../lib/confirmedHealthProfile';
import {
  OFFLINE_SNAPSHOT_UPDATED_EVENT,
  formatSnapshotTimestamp,
  readOfflineSnapshot,
  type OfflineSnapshot,
} from '../lib/remindersAndOffline';

function formatShortDate(dateKey: string | null): string {
  if (!dateKey) return '';
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return dateKey;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(dt.getTime())) return dateKey;
  return dt.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function EmergencyCardPage() {
  const { activeProfile, isSignedInMode } = useDemoFamily();
  const { language } = useAppSettings();
  const t = getTranslation(language);

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [cachedSnapshot, setCachedSnapshot] = useState<OfflineSnapshot | null>(() =>
    readOfflineSnapshot(),
  );

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setCachedSnapshot(readOfflineSnapshot());
    };
    const onOffline = () => {
      setIsOnline(false);
      setCachedSnapshot(readOfflineSnapshot());
    };
    const onSnapshotUpdated = () => {
      setCachedSnapshot(readOfflineSnapshot());
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OFFLINE_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OFFLINE_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    };
  }, []);

  // Fall back to cached offline snapshot when offline and live profile has no conditions/details loaded
  const useOfflineFallback = useMemo(() => {
    if (isOnline || !cachedSnapshot) return false;
    const liveHasData =
      activeProfile.allergies.length > 0 ||
      activeProfile.conditions.length > 0 ||
      activeProfile.currentMedicines.length > 0 ||
      Boolean(activeProfile.bloodGroup) ||
      Boolean(activeProfile.emergencyContactPhone);
    return !liveHasData;
  }, [isOnline, cachedSnapshot, activeProfile]);

  const cardProfile = useOfflineFallback && cachedSnapshot ? cachedSnapshot.profile : activeProfile;

  const displayConditions: ConfirmedConditionItem[] = useMemo(() => {
    const detailed = cardProfile.confirmedConditions ?? [];
    if (detailed.length > 0) return detailed;
    return cardProfile.conditions.map((name) => ({
      id: `cond-${name.toLowerCase()}`,
      name,
      isCritical: false,
      source: 'profile' as const,
      reportId: null,
      reportTitle: null,
      reportDate: null,
      confirmedAt: null,
    }));
  }, [cardProfile.confirmedConditions, cardProfile.conditions]);

  const emergencyContactText = useMemo(() => {
    const name = cardProfile.emergencyContactName?.trim();
    const relation = cardProfile.emergencyContactRelation?.trim();
    const phone = cardProfile.emergencyContactPhone?.trim();
    if (!name && !phone) return '';
    const who = name ? (relation ? `${name} (${relation})` : name) : '';
    return [who, phone].filter(Boolean).join(' — ');
  }, [
    cardProfile.emergencyContactName,
    cardProfile.emergencyContactRelation,
    cardProfile.emergencyContactPhone,
  ]);

  return (
    <section aria-labelledby="card-heading" className="space-y-8">
      <div className="print:hidden flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 id="card-heading" className="type-display text-ink">
            {t.emergency.cardPageTitle}
          </h1>
          <p className="max-w-[60ch] type-body text-muted">{t.emergency.cardPageSubtitle}</p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[56px] items-center gap-2 rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
          >
            <Printer className="h-5 w-5" aria-hidden="true" />
            <span>{t.emergency.printButton}</span>
          </button>
          <Link
            to="/app/profile"
            className="inline-flex min-h-[56px] items-center justify-center rounded-full border border-border-subtle bg-card px-5 type-body font-bold text-ink no-underline hover:bg-subtle"
          >
            {t.emergency.openProfileButton}
          </Link>
        </div>
      </div>

      {!isOnline && cachedSnapshot && (
        <div
          role="status"
          className="print:hidden flex items-start gap-2.5 rounded-[18px] border border-caution-fg/30 bg-caution-bg px-4 py-3 type-caption font-bold text-caution-fg"
        >
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {t.emergency.offlineCachedBanner(formatSnapshotTimestamp(cachedSnapshot.updatedAt))}
          </span>
        </div>
      )}

      <article className="space-y-6 rounded-[28px] border-2 border-danger-fg/35 bg-card p-6 sm:p-8 print:border-ink">
        {!t.safetyTranslationReviewed && language !== 'en' && (
          <div
            role="note"
            className="rounded-[16px] border border-caution-fg/30 bg-caution-bg px-4 py-2.5 type-caption font-bold text-caution-fg"
          >
            {t.draftTranslationNotice}
          </div>
        )}

        {!isSignedInMode && (
          <div className="hidden print:block rounded-[16px] border border-ink px-4 py-2 type-caption font-bold text-ink">
            {t.emergency.printDemoNotice}
          </div>
        )}

        {activeProfile.isReadOnlyShared && (
          <p className="inline-flex items-center rounded-full bg-subtle px-3.5 py-1 type-caption font-bold text-accent-text">
            {t.emergency.readOnlySharedNotice}
          </p>
        )}

        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border-subtle pb-5">
          <div>
            <p className="type-caption font-bold text-danger-fg">{t.emergency.cardHeaderTag}</p>
            <h2 className="mt-1 type-heading text-ink">
              {cardProfile.fullName}
              {cardProfile.shortName && cardProfile.shortName !== cardProfile.fullName
                ? ` (${cardProfile.shortName})`
                : ''}
            </h2>
            <p className="mt-1 type-caption text-muted">
              {[
                cardProfile.age > 0 ? t.today.ageLabel(cardProfile.age) : null,
                cardProfile.city || null,
                cardProfile.weightKg || null,
              ]
                .filter(Boolean)
                .join(' · ') || t.emergency.noNotesRecorded}
            </p>
          </div>

          <div className="inline-flex items-center rounded-full border border-danger-fg/30 bg-danger-bg px-4 py-2 type-body font-bold text-danger-fg">
            {t.emergency.bloodGroupLabel} {cardProfile.bloodGroup || t.emergency.noNotesRecorded}
          </div>
        </div>

        <div className="grid gap-6 sm:grid-cols-2">
          <div>
            <h3 className="flex items-center gap-1.5 type-heading text-danger-fg">
              <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{t.emergency.allergiesHeading}</span>
            </h3>
            {cardProfile.allergies.length > 0 ? (
              <ul className="mt-2.5 space-y-2">
                {cardProfile.allergies.map((allergy) => (
                  <li
                    key={allergy}
                    className="rounded-[16px] bg-danger-bg px-4 py-2.5 type-body font-bold text-danger-fg"
                  >
                    {allergy}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2.5 rounded-[16px] bg-unknown-bg px-4 py-2.5 type-body font-bold text-unknown-fg">
                {t.emergency.noAllergies}
              </p>
            )}
          </div>

          <div>
            <h3 className="type-heading text-ink">{t.emergency.conditionsHeading}</h3>
            {displayConditions.length > 0 ? (
              <ul className="mt-2.5 space-y-2">
                {displayConditions.map((condition) => (
                  <li
                    key={condition.id}
                    className={[
                      'rounded-[16px] px-4 py-2.5',
                      condition.isCritical
                        ? 'border border-danger-fg/35 bg-danger-bg text-danger-fg'
                        : 'border border-border-subtle bg-canvas text-ink',
                    ].join(' ')}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {condition.isCritical && (
                        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                      <span className="type-body font-bold">{condition.name}</span>
                      {condition.isCritical && (
                        <span className="inline-flex items-center rounded-full border border-danger-fg/30 bg-card px-2.5 py-0.5 text-[11px] font-bold text-danger-fg">
                          {t.emergency.criticalConditionBadge}
                        </span>
                      )}
                    </div>
                    {condition.reportTitle && (
                      <p
                        className={[
                          'mt-0.5 type-caption',
                          condition.isCritical ? 'text-danger-fg/90' : 'text-muted',
                        ].join(' ')}
                      >
                        {t.emergency.sourceReportLabel(
                          condition.reportTitle,
                          formatShortDate(condition.reportDate),
                        )}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2.5 rounded-[16px] bg-unknown-bg px-4 py-2.5 type-body font-bold text-unknown-fg">
                {t.emergency.noConditions}
              </p>
            )}
          </div>

          <div>
            <h3 className="type-heading text-ink">{t.emergency.medicinesHeading}</h3>
            {cardProfile.currentMedicines.length > 0 ? (
              <ul className="mt-2.5 list-disc space-y-1 pl-5 type-body text-ink">
                {cardProfile.currentMedicines.map((med) => (
                  <li key={med}>{med}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-2.5 type-body text-muted">{t.emergency.noMedicines}</p>
            )}
          </div>

          <div>
            <h3 className="type-heading text-ink">{t.emergency.kidneyLiverHeading}</h3>
            <p className="mt-2.5 type-body text-ink">
              <strong>{t.emergency.kidneyLabel}:</strong>{' '}
              {cardProfile.kidneyNotes || t.emergency.noNotesRecorded}
            </p>
            <p className="mt-1 type-body text-ink">
              <strong>{t.emergency.liverLabel}:</strong>{' '}
              {cardProfile.liverNotes || t.emergency.noNotesRecorded}
            </p>
          </div>
        </div>

        <div className="rounded-[20px] border border-border-subtle bg-canvas p-5">
          <h3 className="type-caption font-bold text-muted">{t.emergency.contactHeading}</h3>
          <p className="mt-1 type-body font-bold text-ink">
            {emergencyContactText || t.emergency.noEmergencyContact}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-4">
          <p className="max-w-[62ch] type-caption text-muted">{t.emergency.footerNote}</p>
          {cachedSnapshot && (
            <p className="type-caption font-bold text-primary">
              {t.emergency.offlineLastUpdated(
                formatSnapshotTimestamp(cachedSnapshot.updatedAt),
              )}
            </p>
          )}
        </div>
      </article>
    </section>
  );
}
