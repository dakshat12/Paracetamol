import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { useDemoFamily } from '../context/DemoFamilyContext';
import { useAppSettings } from '../context/AppSettingsContext';
import { PersonChooser } from '../components/layout/PersonChooser';
import { PageHeaderBand } from '../components/layout/PageHeaderBand';
import { getTranslation } from '../i18n';

export function HealthProfilePage() {
  const { activeProfile, updateActiveProfile } = useDemoFamily();
  const { language } = useAppSettings();
  const t = getTranslation(language);
  const [isEditing, setIsEditing] = useState(false);

  const [bloodGroup, setBloodGroup] = useState(activeProfile.bloodGroup);
  const [weightKg, setWeightKg] = useState(activeProfile.weightKg);
  const [allergiesText, setAllergiesText] = useState(activeProfile.allergies.join(', '));
  const [conditionsText, setConditionsText] = useState(activeProfile.conditions.join(', '));
  const [kidneyNotes, setKidneyNotes] = useState(activeProfile.kidneyNotes);
  const [liverNotes, setLiverNotes] = useState(activeProfile.liverNotes);
  const [contactName, setContactName] = useState(activeProfile.emergencyContactName);
  const [contactRelation, setContactRelation] = useState(activeProfile.emergencyContactRelation);
  const [contactPhone, setContactPhone] = useState(activeProfile.emergencyContactPhone);

  useEffect(() => {
    setIsEditing(false);
    setBloodGroup(activeProfile.bloodGroup);
    setWeightKg(activeProfile.weightKg);
    setAllergiesText(activeProfile.allergies.join(', '));
    setConditionsText(activeProfile.conditions.join(', '));
    setKidneyNotes(activeProfile.kidneyNotes);
    setLiverNotes(activeProfile.liverNotes);
    setContactName(activeProfile.emergencyContactName);
    setContactRelation(activeProfile.emergencyContactRelation);
    setContactPhone(activeProfile.emergencyContactPhone);
  }, [activeProfile]);

  const handleSave = (event: FormEvent) => {
    event.preventDefault();
    const parseList = (raw: string) =>
      raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

    updateActiveProfile({
      bloodGroup: bloodGroup.trim() || 'Not recorded',
      weightKg: weightKg.trim() || 'Not recorded',
      allergies: parseList(allergiesText),
      conditions: parseList(conditionsText),
      kidneyNotes: kidneyNotes.trim() || 'No known kidney condition',
      liverNotes: liverNotes.trim() || 'No known liver condition',
      emergencyContactName: contactName.trim() || activeProfile.emergencyContactName,
      emergencyContactRelation: contactRelation.trim() || activeProfile.emergencyContactRelation,
      emergencyContactPhone: contactPhone.trim() || activeProfile.emergencyContactPhone,
    });
    setIsEditing(false);
  };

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
        <form
          onSubmit={handleSave}
          className="space-y-5 rounded-[28px] border border-border-subtle bg-card p-6 sm:p-8"
        >
          <h2 className="type-heading text-ink">Update demo profile details</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="field-blood" className="block type-caption font-bold text-ink">
                Blood group
              </label>
              <input
                id="field-blood"
                type="text"
                value={bloodGroup}
                onChange={(e) => setBloodGroup(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="field-weight" className="block type-caption font-bold text-ink">
                Weight
              </label>
              <input
                id="field-weight"
                type="text"
                value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>
          </div>

          <div>
            <label htmlFor="field-allergies" className="block type-caption font-bold text-ink">
              Allergies (separated by commas)
            </label>
            <input
              id="field-allergies"
              type="text"
              value={allergiesText}
              onChange={(e) => setAllergiesText(e.target.value)}
              placeholder="Penicillin (rash)"
              className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
            />
          </div>

          <div>
            <label htmlFor="field-conditions" className="block type-caption font-bold text-ink">
              Health conditions (separated by commas)
            </label>
            <input
              id="field-conditions"
              type="text"
              value={conditionsText}
              onChange={(e) => setConditionsText(e.target.value)}
              className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="field-kidney" className="block type-caption font-bold text-ink">
                Kidney notes
              </label>
              <textarea
                id="field-kidney"
                rows={2}
                value={kidneyNotes}
                onChange={(e) => setKidneyNotes(e.target.value)}
                className="mt-1.5 w-full rounded-[16px] border border-border-subtle bg-canvas p-3.5 type-body text-ink"
              />
            </div>

            <div>
              <label htmlFor="field-liver" className="block type-caption font-bold text-ink">
                Liver notes
              </label>
              <textarea
                id="field-liver"
                rows={2}
                value={liverNotes}
                onChange={(e) => setLiverNotes(e.target.value)}
                className="mt-1.5 w-full rounded-[16px] border border-border-subtle bg-canvas p-3.5 type-body text-ink"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="field-contact-name" className="block type-caption font-bold text-ink">
                Emergency contact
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
              <label htmlFor="field-contact-rel" className="block type-caption font-bold text-ink">
                Relationship
              </label>
              <input
                id="field-contact-rel"
                type="text"
                value={contactRelation}
                onChange={(e) => setContactRelation(e.target.value)}
                className="mt-1.5 min-h-[48px] w-full rounded-[16px] border border-border-subtle bg-canvas px-4 type-body text-ink"
              />
            </div>
            <div>
              <label htmlFor="field-contact-phone" className="block type-caption font-bold text-ink">
                Phone number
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
              className="inline-flex min-h-[56px] items-center justify-center rounded-full bg-primary px-6 type-body font-bold text-on-primary hover:bg-primary-hover"
            >
              Save profile
            </button>
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              className="inline-flex min-h-[48px] items-center justify-center rounded-full border border-border-subtle bg-canvas px-6 type-body font-bold text-ink hover:bg-subtle"
            >
              Cancel
            </button>
          </div>
        </form>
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
                <dd className="mt-1 type-heading text-ink">{activeProfile.bloodGroup}</dd>
              </div>
              <div className="rounded-[20px] border border-border-subtle bg-card p-4">
                <dt className="type-caption font-bold text-muted">Weight</dt>
                <dd className="mt-1 type-heading text-ink">{activeProfile.weightKg}</dd>
              </div>
            </dl>

            <div className="border-t border-border-subtle pt-4">
              <h3 className="type-caption font-bold text-muted">Emergency contact</h3>
              <p className="mt-1 type-body font-bold text-ink">
                {activeProfile.emergencyContactName} ({activeProfile.emergencyContactRelation})
              </p>
              <p className="type-caption text-muted">{activeProfile.emergencyContactPhone}</p>
            </div>
          </div>

          <div className="rounded-[28px] border border-border-subtle bg-card p-6 lg:col-span-12">
            <h2 className="type-heading text-ink">Kidney and liver notes</h2>
            <dl className="mt-4 grid gap-4 sm:grid-cols-2">
              <div className="rounded-[20px] border border-border-subtle bg-canvas p-4">
                <dt className="type-caption font-bold text-muted">Kidney</dt>
                <dd className="mt-1 max-w-[60ch] type-body text-ink">{activeProfile.kidneyNotes}</dd>
              </div>
              <div className="rounded-[20px] border border-border-subtle bg-canvas p-4">
                <dt className="type-caption font-bold text-muted">Liver</dt>
                <dd className="mt-1 max-w-[60ch] type-body text-ink">{activeProfile.liverNotes}</dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </section>
  );
}
