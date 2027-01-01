import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  HelpCircle,
  ShieldAlert,
} from 'lucide-react';
import { UtilityBar } from '../components/layout/UtilityBar';
import { UtilitySheets } from '../components/layout/UtilitySheets';
import { SiteFooter } from '../components/layout/SiteFooter';
import { HeroIllustration } from '../components/landing/HeroIllustration';
import { HealthChatbotSection } from '../components/landing/HealthChatbotSection';
import {
  AddMedicinesPreview,
  HealthHistoryOverYearsSection,
  MedicineDriftAndChartBand,
  ReminderChipsPreview,
  SafetyCheckPreview,
} from '../components/landing/HowItWorksWidgets';
import { useAppSettings } from '../context/AppSettingsContext';

const FOR_DOCTORS_HIGHLIGHTS = [
  {
    title: 'How to join',
    detail:
      'Create a doctor account with your name, speciality, city, languages, consultation mode, and clinic area on the map.',
  },
  {
    title: 'What we review',
    detail:
      'A person reviews your name, speciality, and registration number before listing your profile. We do not run an automated council lookup.',
  },
  {
    title: 'What you can do',
    detail:
      'Review patient sharing requests, set weekly availability windows, block time off, and accept or decline appointments.',
  },
];

const SAFETY_FOUR_STATES = [
  {
    level: 'Avoid combining',
    title: "Don't take these together",
    detail:
      'Our rules found a serious clash or a recorded allergy. Speak to your doctor or pharmacist first.',
    dotClass: 'bg-[#B42318]',
    iconClass: 'text-[#B42318]',
    cardClass: 'p-7 lg:min-h-[296px]',
    Icon: ShieldAlert,
  },
  {
    level: 'Duplicate ingredient',
    title: 'Check first',
    detail: 'Same ingredient twice, or a caution worth one quick question to your pharmacist.',
    dotClass: 'bg-[#B54708]',
    iconClass: 'text-[#B54708]',
    cardClass: 'p-6 lg:min-h-[252px]',
    Icon: AlertTriangle,
  },
  {
    level: 'No known conflict',
    title: 'Nothing found in our list',
    detail:
      'No known problem found in our checked list. This is not a full check. Your pharmacist has the final word.',
    dotClass: 'bg-[#087F83]',
    iconClass: 'text-[#087F83]',
    cardClass: 'p-6 lg:min-h-[268px]',
    Icon: Check,
  },
  {
    level: 'Unverified',
    title: "We can't tell",
    detail:
      "We don't know this medicine, or we couldn't reach the checker. We never call this safe.",
    dotClass: 'bg-[#667085]',
    iconClass: 'text-[#667085]',
    cardClass: 'p-6 lg:min-h-[244px]',
    Icon: HelpCircle,
  },
];

function EyebrowWithArrow({
  label,
  onDark = false,
}: {
  label: string;
  onDark?: boolean;
}) {
  return (
    <div
      className={[
        'inline-flex items-center gap-2.5 text-[0.78rem] font-bold uppercase tracking-[0.14em]',
        onDark ? 'text-accent-on-dark' : 'text-accent-text',
      ].join(' ')}
    >
      <span>{label}</span>
      <svg
        width="28"
        height="14"
        viewBox="0 0 28 14"
        fill="none"
        aria-hidden="true"
        className={onDark ? 'shrink-0 text-accent-on-dark' : 'shrink-0 text-sea-green'}
      >
        <path
          d="M1 8.5C8 6.5 16 6 25 6.5M20.5 2.5C22.5 4.2 24.5 5.4 26 6.5C24 7.8 22 9.4 20.2 11.5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function useRevealOnce<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (
      typeof window === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !('IntersectionObserver' in window)
    ) {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.12 },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return { ref, visible };
}

export function LandingPage() {
  const { enterGuestDemo, openDemoChooser, announcement } = useAppSettings();
  const [motionPaused, setMotionPaused] = useState(false);

  const stepsReveal = useRevealOnce<HTMLElement>();
  const chartReveal = useRevealOnce<HTMLDivElement>();
  const safetyReveal = useRevealOnce<HTMLElement>();
  const familyReveal = useRevealOnce<HTMLElement>();
  const doctorsReveal = useRevealOnce<HTMLElement>();
  const limitsReveal = useRevealOnce<HTMLElement>();

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-primary focus:px-5 focus:py-3 type-caption font-bold text-on-primary"
      >
        Skip to main content
      </a>

      {/* Floating frosted white navbar (0.75 opacity, blur 16px, solid fallback) */}
      <UtilityBar showBrand variant="landing" />

      <main id="main-content" tabIndex={-1}>
        {/* 0. Hero — White base + full-width bright blurred photo + frosted text panel */}
        <HeroIllustration onEnterGuestDemo={openDemoChooser} />

        {/* 1. Steps (Pale Mint #F1F8F7 to Light Teal #D9EEF0) — varied-size white cards */}
        <section
          ref={stepsReveal.ref}
          data-visible={stepsReveal.visible ? 'true' : 'false'}
          aria-labelledby="how-it-works-heading"
          className="landing-reveal band-mint-to-teal border-b border-border-subtle py-20 lg:py-28"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-[54ch] space-y-3 text-left">
                <EyebrowWithArrow label="How it works" />
                <h2 id="how-it-works-heading" className="landing-section-title">
                  Add it. Check it.{' '}
                  <em className="italic text-accent-text">Remember it.</em>
                </h2>
                <p className="type-body text-muted">
                  Confirm each medicine once, check fixed rules, and follow one calm daily list.
                </p>
              </div>
              <span className="inline-flex items-center rounded-full bg-card/85 px-3.5 py-1 type-caption font-bold text-accent-text">
                Demo data
              </span>
            </div>

            {/* Varied card sizes (5 + 7 on row 1, full-width 12-col horizontal card on row 2) */}
            <ol className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-12">
              <li className="glass-card flex min-w-0 flex-col justify-between overflow-hidden p-6 text-left sm:p-8 lg:col-span-5">
                <div>
                  <p className="type-caption font-bold text-accent-text">01</p>
                  <h3 className="mt-2 font-display text-[1.65rem] font-normal leading-tight tracking-[-0.02em] text-ink">
                    Add
                  </h3>
                  <p className="mt-1.5 type-caption text-muted">
                    Type a medicine or scan a paper prescription and confirm every line.
                  </p>
                </div>
                <AddMedicinesPreview drawn={stepsReveal.visible} paused={motionPaused} />
              </li>

              <li className="glass-card flex min-w-0 flex-col justify-between overflow-hidden p-6 text-left sm:p-8 lg:col-span-7">
                <div>
                  <p className="type-caption font-bold text-accent-text">02</p>
                  <h3 className="mt-2 font-display text-[1.65rem] font-normal leading-tight tracking-[-0.02em] text-ink">
                    Check
                  </h3>
                  <p className="mt-1.5 max-w-[50ch] type-caption text-muted">
                    Fixed rules check active ingredients, duplicates, and allergies. Unknown
                    medicines always stay grey.
                  </p>
                </div>
                <SafetyCheckPreview drawn={stepsReveal.visible} paused={motionPaused} />
              </li>

              <li className="glass-card grid min-w-0 items-center gap-6 overflow-hidden p-6 text-left sm:p-8 lg:col-span-12 lg:grid-cols-12">
                <div className="space-y-2 lg:col-span-5">
                  <p className="type-caption font-bold text-accent-text">03</p>
                  <h3 className="font-display text-[1.65rem] font-normal leading-tight tracking-[-0.02em] text-ink">
                    Remind
                  </h3>
                  <p className="max-w-[44ch] type-body text-muted">
                    One tap to mark a dose taken, snooze, or skip with instant Undo.
                  </p>
                </div>
                <div className="lg:col-span-7">
                  <ReminderChipsPreview paused={motionPaused} />
                </div>
              </li>
            </ol>

            {/* Draw-once mini chart over the repositioned background ticker + Pause motion control */}
            <div ref={chartReveal.ref}>
              <MedicineDriftAndChartBand
                drawn={chartReveal.visible}
                paused={motionPaused}
                onTogglePause={() => setMotionPaused((prev) => !prev)}
              />
            </div>
          </div>
        </section>

        {/* 2. Safety Rules (Deep Teal #0B4F5C) — "Rules decide safety, not AI" + calm left-bar cards */}
        <section
          ref={safetyReveal.ref}
          data-visible={safetyReveal.visible ? 'true' : 'false'}
          aria-labelledby="safety-rules-heading"
          className="landing-reveal bg-deep-teal py-20 text-white lg:py-28"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-10">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="max-w-[54ch] space-y-3 text-left">
                <EyebrowWithArrow label="Safety checks" onDark />
                <h2 id="safety-rules-heading" className="landing-section-title-on-dark">
                  Safety rules, not{' '}
                  <em className="italic text-accent-on-dark">guesses.</em>
                </h2>
                <p className="type-body text-subtle">
                  Rules decide safety, not AI. Every result shows one of four clear colour states
                  with plain words and an icon.
                </p>
              </div>

              <Link
                to="/app/safety"
                onClick={enterGuestDemo}
                className="inline-flex min-h-[56px] items-center gap-3 rounded-full bg-card py-2 pl-6 pr-2.5 type-body font-bold text-ink no-underline transition-colors hover:bg-subtle"
              >
                <span>Open safety check</span>
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-subtle text-accent-text"
                  aria-hidden="true"
                >
                  <ArrowRight className="h-4 w-4" />
                </span>
              </Link>
            </div>

            <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {SAFETY_FOUR_STATES.map(({ level, title, detail, dotClass, iconClass, cardClass, Icon }, idx) => (
                <article
                  key={level}
                  data-drawn={safetyReveal.visible ? 'true' : 'false'}
                  style={{ '--stagger-index': idx } as CSSProperties}
                  className={`landing-card-stagger landing-card-hover flex flex-col justify-between gap-4 rounded-[28px] border border-[#E2E8E6] bg-card text-left text-[#102B2C] shadow-[0_12px_40px_rgba(11,79,92,0.18)] ${cardClass}`}
                >
                  <div className="space-y-3">
                    <span className="inline-flex items-center gap-2 rounded-full border border-[#E2E8E6] bg-card px-3.5 py-1.5 text-[13px] font-semibold text-[#102B2C]">
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
                      <Icon className={`h-4 w-4 shrink-0 ${iconClass}`} aria-hidden="true" />
                      <span>{level}</span>
                    </span>
                    <h3 className="type-heading text-[#102B2C]">{title}</h3>
                    <p className="type-caption text-[#3F5252]">{detail}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* 3. Family & Caregivers + Real Family Photos + Yearly History */}
        <section
          ref={familyReveal.ref}
          data-visible={familyReveal.visible ? 'true' : 'false'}
          aria-labelledby="family-care-heading"
          className="landing-reveal band-blue-to-mint border-b border-border-subtle py-20 lg:py-28"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-10">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="max-w-[56ch] space-y-3 text-left">
                <EyebrowWithArrow label="Family and caregivers" />
                <h2 id="family-care-heading" className="landing-section-title">
                  Who knows when a dose is{' '}
                  <em className="italic text-accent-text">missed?</em>
                </h2>
                <p className="type-body text-muted">
                  Adults choose what to share, caregivers see missed doses after 60 minutes, and
                  parents manage child profiles.
                </p>
              </div>

              <Link
                to="/app/family"
                onClick={enterGuestDemo}
                className="inline-flex min-h-[56px] items-center gap-3 rounded-full bg-primary py-2 pl-6 pr-2.5 type-body font-bold text-on-primary no-underline transition-colors hover:bg-primary-hover"
              >
                <span>Open family view</span>
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/18 text-on-primary"
                  aria-hidden="true"
                >
                  <ArrowRight className="h-4 w-4" />
                </span>
              </Link>
            </div>

            {/* Authentic family photos paired with caregiver & parent-managed child context */}
            <div className="grid gap-6 md:grid-cols-12">
              <figure
                data-drawn={familyReveal.visible ? 'true' : 'false'}
                style={{ '--stagger-index': 0 } as CSSProperties}
                className="landing-card-stagger landing-card-hover glass-card group overflow-hidden p-3 md:col-span-7"
              >
                <div className="overflow-hidden rounded-[22px]">
                  <img
                    src="/images/family-generations.jpg"
                    alt="An Indian family across three generations gathered together at home with their grandmother seated in the middle"
                    loading="lazy"
                    className="landing-img-zoom aspect-[16/10] w-full object-cover object-[center_22%]"
                  />
                </div>
                <figcaption className="px-3 pb-2 pt-4 text-left">
                  <p className="type-body font-bold text-ink">Shared care across generations</p>
                  <p className="mt-1 type-caption text-muted">
                    Each adult decides what to share and can pause or withdraw sharing anytime.
                  </p>
                </figcaption>
              </figure>

              <figure
                data-drawn={familyReveal.visible ? 'true' : 'false'}
                style={{ '--stagger-index': 1 } as CSSProperties}
                className="landing-card-stagger landing-card-hover glass-card group overflow-hidden p-3 md:col-span-5"
              >
                <div className="overflow-hidden rounded-[22px]">
                  <img
                    src="/images/family-child.jpg"
                    alt="A father holding his young child close over his shoulder"
                    loading="lazy"
                    className="landing-img-zoom aspect-[16/10] w-full object-cover object-[center_25%] md:aspect-[4/3]"
                  />
                </div>
                <figcaption className="px-3 pb-2 pt-4 text-left">
                  <p className="type-body font-bold text-ink">Parent-managed child care</p>
                  <p className="mt-1 type-caption text-muted">
                    Parents manage schedules and keep medicines locked for younger family members.
                  </p>
                </figcaption>
              </figure>
            </div>

            <HealthHistoryOverYearsSection drawn={familyReveal.visible} staggerIndex={2} />
          </div>
        </section>

        {/* 4. For Doctors Section (Sea Green Tint #E3F4EE to Light Teal #D9EEF0) */}
        <section
          ref={doctorsReveal.ref}
          data-visible={doctorsReveal.visible ? 'true' : 'false'}
          aria-labelledby="for-doctors-heading"
          className="landing-reveal band-seagreen-to-teal border-b border-border-subtle py-20 lg:py-28"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-10">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="max-w-[56ch] space-y-3 text-left">
                <EyebrowWithArrow label="For doctors" />
                <h2 id="for-doctors-heading" className="landing-section-title">
                  Join as a{' '}
                  <em className="italic text-accent-text">doctor</em>
                </h2>
                <p className="type-body text-muted">
                  Only real doctors who sign up and pass our manual review appear in the directory.
                  Patients choose what to share and can withdraw access anytime.
                </p>
              </div>

              <Link
                to="/auth"
                state={{ openDoctorSignUp: true }}
                className="inline-flex min-h-[56px] items-center gap-3 rounded-full bg-primary py-2 pl-6 pr-2.5 type-body font-bold text-on-primary no-underline transition-colors hover:bg-primary-hover"
              >
                <span>Join as a doctor</span>
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/18 text-on-primary"
                  aria-hidden="true"
                >
                  <ArrowRight className="h-4 w-4" />
                </span>
              </Link>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              {FOR_DOCTORS_HIGHLIGHTS.map((item, idx) => (
                <article
                  key={item.title}
                  data-drawn={doctorsReveal.visible ? 'true' : 'false'}
                  style={{ '--stagger-index': idx } as CSSProperties}
                  className="landing-card-stagger landing-card-hover glass-card flex flex-col justify-between gap-3 p-6 text-left"
                >
                  <h3 className="type-heading text-ink">{item.title}</h3>
                  <p className="type-caption text-muted">{item.detail}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* 5. Health Q&A Chatbot Section (Pale Mint #F1F8F7 to Soft Blue Tint #E6F0FA) — Landing only */}
        <div className="band-mint-to-blue border-b border-border-subtle py-16 lg:py-24">
          <HealthChatbotSection />
        </div>

        {/* 6. Honest Limits Section (Deep Teal #0B4F5C) */}
        <section
          ref={limitsReveal.ref}
          data-visible={limitsReveal.visible ? 'true' : 'false'}
          aria-labelledby="privacy-heading"
          className="landing-reveal bg-deep-teal py-20 text-white lg:py-28"
        >
          <div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-10">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="max-w-[54ch] space-y-3 text-left">
                <EyebrowWithArrow label="Honest limits" onDark />
                <h2 id="privacy-heading" className="landing-section-title-on-dark">
                  Clear about our{' '}
                  <em className="italic text-accent-on-dark">limits.</em>
                </h2>
                <p className="type-body text-subtle">
                  Paracetamol supports doctors and pharmacists and never replaces medical advice.
                </p>
              </div>

              {import.meta.env.DEV && (
                <Link
                  to="/app/testing#limitations"
                  onClick={enterGuestDemo}
                  className="inline-flex min-h-[56px] items-center gap-3 rounded-full bg-card py-2 pl-6 pr-2.5 type-body font-bold text-ink no-underline transition-colors hover:bg-subtle"
                >
                  <span>Read how we tested</span>
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-subtle text-accent"
                    aria-hidden="true"
                  >
                    <ArrowRight className="h-4 w-4" />
                  </span>
                </Link>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2 rounded-[24px] bg-card p-6 text-left text-ink">
                <h3 className="type-heading text-ink">Safety disclaimer</h3>
                <p className="type-caption text-muted">
                  Information only. Always confirm medicine changes with your doctor or pharmacist.
                </p>
              </div>

              <div className="space-y-2 rounded-[24px] bg-card p-6 text-left text-ink">
                <h3 className="type-heading text-ink">Small checked list</h3>
                <p className="type-caption text-muted">
                  Rules cover only our checked medicine list. Unknown medicines stay grey and scans
                  require review.
                </p>
              </div>

              <div className="space-y-2 rounded-[24px] bg-card p-6 text-left text-ink">
                <h3 className="type-heading text-ink">Your privacy</h3>
                <p className="type-caption text-muted">
                  You decide what family or doctors can see, and you can export or delete your data
                  anytime.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
      <UtilitySheets />
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
