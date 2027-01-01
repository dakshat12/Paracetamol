import { useDemoFamily } from '../../context/DemoFamilyContext';

interface PersonChooserProps {
  label?: string;
}

/**
 * Visible inline person chooser rendered in the page header ONLY on screens
 * about one person (Today, Medicines, Safety, Scan, Refills, Vitals, Reports,
 * Health profile). Names are always visible as buttons, never
 * hidden inside a dropdown menu.
 */
export function PersonChooser({ label = 'Person' }: PersonChooserProps) {
  const { isSignedInMode, profiles, activeProfile, setActiveProfileId } = useDemoFamily();

  if (isSignedInMode && profiles.length <= 1) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="type-caption font-bold text-muted">{label}:</span>
        <span className="inline-flex min-h-[44px] items-center rounded-[12px] bg-subtle px-3.5 type-caption font-bold text-ink">
          {activeProfile.fullName}
        </span>
      </div>
    );
  }

  return (
    <div
      className="flex flex-wrap items-center gap-2"
      role="group"
      aria-label="Choose family member"
    >
      <span className="type-caption font-bold text-muted">{label}:</span>
      {profiles.map((profile) => {
        const isActive = profile.id === activeProfile.id;
        return (
          <button
            key={profile.id}
            type="button"
            onClick={() => setActiveProfileId(profile.id)}
            aria-pressed={isActive}
            className={[
              'inline-flex min-h-[48px] items-center gap-1.5 rounded-[12px] px-4 type-caption font-bold transition-colors',
              isActive
                ? 'bg-primary text-on-primary'
                : 'bg-subtle text-ink hover:bg-card',
            ].join(' ')}
          >
            <span>{profile.shortName}</span>
            {profile.age > 0 && (
              <span
                className={
                  isActive ? 'font-normal text-on-primary/90' : 'font-normal text-muted'
                }
              >
                {profile.age}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
