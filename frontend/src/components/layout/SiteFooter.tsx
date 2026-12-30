import { Link } from 'react-router-dom';

interface SiteFooterProps {
  hasMobileTabBar?: boolean;
}

interface FooterColumn {
  heading: string;
  links: { label: string; to: string }[];
}

const FOOTER_COLUMNS: FooterColumn[] = [
  {
    heading: 'Product',
    links: [
      { label: 'Today', to: '/app/today' },
      { label: 'Medicines', to: '/app/medicines' },
      { label: 'Scan a prescription', to: '/app/scan' },
      { label: 'Family', to: '/app/family' },
      { label: 'Reports', to: '/app/reports' },
      { label: 'Medical reports vault', to: '/app/medical-reports' },
    ],
  },
  {
    heading: 'Safety',
    links: [
      { label: 'Safety check', to: '/app/safety' },
      { label: 'Emergency card', to: '/app/card' },
      ...(import.meta.env.DEV ? [{ label: 'How we tested', to: '/app/testing' }] : []),
    ],
  },
  {
    heading: 'Doctors',
    links: [
      { label: 'Find a doctor', to: '/app/doctors' },
      { label: 'My appointments', to: '/app/appointments' },
      { label: 'Doctor sign in', to: '/auth' },
    ],
  },
  {
    heading: 'Legal',
    links: [
      { label: 'Privacy', to: '/app/privacy' },
      ...(import.meta.env.DEV ? [{ label: 'Limitations', to: '/app/testing#limitations' }] : []),
      { label: 'Reminders and offline', to: '/app/offline' },
    ],
  },
];

export function SiteFooter({ hasMobileTabBar = false }: SiteFooterProps) {
  return (
    <footer
      className={[
        'band-footer-mint-teal relative overflow-hidden border-t border-border-subtle px-4 pt-14 sm:px-6 print:hidden',
        hasMobileTabBar ? 'pb-28 md:pb-6' : 'pb-20 md:pb-6',
      ].join(' ')}
    >
      <div className="relative z-10 mx-auto w-full max-w-6xl space-y-10">
        <div className="grid gap-10 lg:grid-cols-12">
          {/* Brand and plain disclaimer */}
          <div className="space-y-3 lg:col-span-4">
            <Link
              to="/"
              className="inline-flex min-h-[48px] items-center gap-2.5 font-display text-[1.375rem] font-semibold tracking-[-0.02em] text-ink no-underline"
            >
              <span
                className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-primary type-caption font-bold text-on-primary"
                aria-hidden="true"
              >
                P
              </span>
              <span>Paracetamol</span>
            </Link>
            <p className="max-w-[38ch] type-caption text-muted">
              Information only. Not medical advice. Always check with your doctor or pharmacist.
            </p>
          </div>

          {/* Four clean columns: Product, Safety, Doctors, Legal (with Limitations in Legal) */}
          <nav
            aria-label="Footer links"
            className="grid grid-cols-2 gap-8 sm:grid-cols-4 lg:col-span-8"
          >
            {FOOTER_COLUMNS.map((col) => (
              <div key={col.heading} className="space-y-2.5">
                <h2 className="font-sans text-[0.8125rem] font-bold tracking-normal text-ink">
                  {col.heading}
                </h2>
                <ul className="space-y-1">
                  {col.links.map((item) => (
                    <li key={`${col.heading}-${item.label}`}>
                      <Link
                        to={item.to}
                        className="inline-flex min-h-[44px] items-center type-caption text-muted no-underline hover:text-ink hover:underline hover:underline-offset-4"
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>

        {/* Small row above the wordmark so nothing overlaps the big decorative wordmark */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border-subtle pt-5 type-caption text-muted">
          <p>Paracetamol · Family medicine safety · Rules decide safety, not AI.</p>
          {import.meta.env.DEV && (
            <Link
              to="/app/testing#limitations"
              className="inline-flex min-h-[44px] items-center font-bold text-accent-text underline underline-offset-4 hover:text-primary-hover"
            >
              Limitations
            </Link>
          )}
        </div>
      </div>

      {/* Clearly visible decorative Paracetamol wordmark positioned cleanly below the links row so nothing overlaps it */}
      <div
        aria-hidden="true"
        className="pointer-events-none relative z-0 mt-4 select-none overflow-hidden text-center"
      >
        <p className="font-display text-[clamp(3.6rem,15vw,12.5rem)] font-light leading-[0.86] tracking-[-0.04em] text-[#0E7C86]/20">
          Paracetamol
        </p>
      </div>
    </footer>
  );
}
