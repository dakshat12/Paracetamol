import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(frontendDir, rel), 'utf8');

test('desktop sidebar is viewport-sticky with all 5 labelled groups and 17 screens, no hamburger menu', () => {
  const sidebarSrc = read('src/components/layout/SidebarNav.tsx');
  const navSrc = read('src/components/layout/navItems.ts');
  const shellSrc = read('src/components/layout/AppShell.tsx');

  assert.ok(sidebarSrc.includes('md:sticky'));
  assert.ok(sidebarSrc.includes('md:top-0'));
  assert.ok(sidebarSrc.includes('md:h-screen'));
  assert.ok(sidebarSrc.includes('md:overflow-y-auto'));
  assert.ok(shellSrc.includes('Skip to main content'));
  assert.ok(!/hamburger/i.test(sidebarSrc));

  const expectedGroups = [
    'Daily care',
    'Safety',
    'Family and doctors',
    'Health records',
    'Your data',
  ];
  for (const group of expectedGroups) {
    assert.ok(navSrc.includes(`title: '${group}'`), `Missing nav group: ${group}`);
  }

  const expectedLabels = [
    'Today',
    'Medicines',
    'Scan a prescription',
    'Refills and stock',
    'History',
    'Safety check',
    'Emergency card',
    'Family and caregivers',
    'Find a doctor',
    'My appointments',
    'Vitals',
    'Reports and PDF',
    'Insurance',
    'Learn',
    'Privacy and my data',
    'Reminders and offline',
    'How we tested',
  ];
  for (const label of expectedLabels) {
    assert.ok(navSrc.includes(`label: '${label}'`), `Missing sidebar item: ${label}`);
  }
});

test('phone bottom bar has 4 tabs (Today, Medicines, Safety, Family) plus All pointing to /app/all, and shell supports collapsible sidebar + local search overlay', () => {
  const navSrc = read('src/components/layout/navItems.ts');
  const tabBarSrc = read('src/components/layout/BottomTabBar.tsx');
  const sidebarSrc = read('src/components/layout/SidebarNav.tsx');
  const shellSrc = read('src/components/layout/AppShell.tsx');
  const utilitySrc = read('src/components/layout/UtilityBar.tsx');
  const searchSrc = read('src/components/layout/CommandSearchOverlay.tsx');

  assert.ok(tabBarSrc.includes('MOBILE_BOTTOM_TABS'));
  assert.ok(navSrc.includes("{ to: '/app/today', label: 'Today'"));
  assert.ok(navSrc.includes("{ to: '/app/medicines', label: 'Medicines'"));
  assert.ok(navSrc.includes("{ to: '/app/safety', label: 'Safety'"));
  assert.ok(navSrc.includes("{ to: '/app/family', label: 'Family'"));
  assert.ok(navSrc.includes("{ to: '/app/all', label: 'All'"));

  // Collapsible sidebar with aria-expanded, tooltips on hover & focus, remembered choice
  assert.ok(sidebarSrc.includes('aria-expanded={!collapsed}'));
  assert.ok(sidebarSrc.includes('paracetamol.sidebarCollapsed'));
  assert.ok(sidebarSrc.includes('role="tooltip"'));
  assert.ok(sidebarSrc.includes('group-focus-within:opacity-100'));

  // Header controls + local Ctrl/Cmd+K and "/" command search overlay
  assert.ok(utilitySrc.includes('Search'));
  assert.ok(utilitySrc.includes('to="/app/profile"'));
  assert.ok(shellSrc.includes("event.key.toLowerCase() === 'k'"));
  assert.ok(shellSrc.includes("event.key === '/'"));
  assert.ok(searchSrc.includes('role="dialog"'));
  assert.ok(searchSrc.includes('aria-modal="true"'));
  assert.ok(searchSrc.includes("event.key === 'Escape'"));
  assert.ok(searchSrc.includes("event.key === 'Tab'"));
  assert.ok(!searchSrc.includes('supabase'), 'Command search must stay 100% local');
});

test('HomePage at /app renders real-data dashboard cards and navItems enforces max 3 words per tile title and max 8 words per description', () => {
  const appSrc = read('src/App.tsx');
  const homeSrc = read('src/pages/HomePage.tsx');
  const cardsSrc = read('src/components/home/HomeDashboardCards.tsx');
  const navSrc = read('src/components/layout/navItems.ts');

  assert.ok(appSrc.includes('<Route index element={<HomePage />} />'));
  assert.ok(homeSrc.includes('HomeNextDoseCard'));
  assert.ok(homeSrc.includes('HomeSafetyStatusCard'));
  assert.ok(homeSrc.includes('HomeCompactTimelineCard'));
  assert.ok(homeSrc.includes('HomeQuickActionsCard'));
  assert.ok(homeSrc.includes('HomeUpcomingAppointmentCard'));
  assert.ok(homeSrc.includes('HomeWeeklyStreakCard'));
  assert.ok(homeSrc.includes('HomeFamilyCaregiverCard'));
  assert.ok(homeSrc.includes('HomeLowStockCard'));
  assert.ok(homeSrc.includes('More to explore'));
  assert.ok(cardsSrc.includes('isWithinJoinWindow'));
  assert.ok(cardsSrc.includes('aria-busy='));
  assert.ok(cardsSrc.includes('Add medicine'));
  assert.ok(cardsSrc.includes('Emergency card'));

  const titleMatches = [...navSrc.matchAll(/homeTitle:\s*'([^']+)'/g)].map((m) => m[1]);
  const descMatches = [...navSrc.matchAll(/description:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(titleMatches.length >= 17, 'Expected at least 17 home tiles');
  assert.ok(descMatches.length >= 17, 'Expected at least 17 home descriptions');

  for (const title of titleMatches) {
    const words = title.trim().split(/\s+/).filter(Boolean);
    assert.ok(words.length <= 3, `Tile title exceeds 3 words (${words.length}): "${title}"`);
  }
  for (const desc of descMatches) {
    const words = desc.trim().split(/\s+/).filter(Boolean);
    assert.ok(words.length <= 8, `Tile description exceeds 8 words (${words.length}): "${desc}"`);
  }
});

test('global Viewing for bar is removed and PersonChooser appears ONLY on the 9 single-person screens', () => {
  const shellSrc = read('src/components/layout/AppShell.tsx');
  assert.ok(!shellSrc.includes('ProfileSwitcherBar'));
  assert.ok(shellSrc.includes('GuestSampleBanner'));

  const withChooser = [
    'src/pages/TodayPage.tsx',
    'src/pages/HistoryPage.tsx',
    'src/pages/MedicinesPage.tsx',
    'src/pages/SafetyPage.tsx',
    'src/pages/PrescriptionScanPage.tsx',
    'src/pages/InventoryPage.tsx',
    'src/pages/VitalsPage.tsx',
    'src/pages/ReportsPage.tsx',
    'src/pages/HealthProfilePage.tsx',
  ];
  for (const file of withChooser) {
    const src = read(file);
    assert.ok(src.includes('<PersonChooser'), `Expected PersonChooser in ${file}`);
  }

  const withoutChooser = [
    'src/pages/HomePage.tsx',
    'src/pages/DoctorsPage.tsx',
    'src/pages/InsurancePage.tsx',
    'src/pages/PrivacyPage.tsx',
    'src/pages/EducationHubPage.tsx',
    'src/pages/OfflineAndRemindersPage.tsx',
    'src/pages/TestingPage.tsx',
  ];
  for (const file of withoutChooser) {
    const src = read(file);
    assert.ok(!src.includes('PersonChooser'), `PersonChooser must NOT appear in ${file}`);
  }
});

test('FamilyPage renders member cards (not switcher) opening Today, and GuestSampleBanner replaces per-screen Demo pills', () => {
  const familySrc = read('src/pages/FamilyPage.tsx');
  const bannerSrc = read('src/components/layout/GuestSampleBanner.tsx');
  const reportsSrc = read('src/pages/ReportsPage.tsx');
  const offlineSrc = read('src/pages/OfflineAndRemindersPage.tsx');

  assert.ok(familySrc.includes('Family members'));
  assert.ok(familySrc.includes('Last dose status'));
  assert.ok(familySrc.includes("navigate('/app/today')"));
  assert.ok(!familySrc.includes('(Demo data)'));

  assert.ok(bannerSrc.includes('You are viewing sample data'));
  assert.ok(bannerSrc.includes('Dismiss'));

  assert.ok(!offlineSrc.includes('>Demo data<'));
  // Screen-level Demo data pill removed from ReportsPage header (print-only disclaimer stays)
  assert.ok(!reportsSrc.includes('rounded-full border border-border-subtle bg-subtle px-3.5 py-1 type-caption font-bold text-muted'));
  assert.ok(reportsSrc.includes('yearly-history'));
});

test('Landing & app use real family photos, depth blobs, frosted glass cards, tabular numerals, calm safety cards, zero continuous motion, and clean bug fixes', async () => {
  const heroSrc = read('src/components/landing/HeroIllustration.tsx');
  const landingSrc = read('src/pages/LandingPage.tsx');
  const utilitySrc = read('src/components/layout/UtilityBar.tsx');
  const widgetsSrc = read('src/components/landing/HowItWorksWidgets.tsx');
  const footerSrc = read('src/components/layout/SiteFooter.tsx');
  const shellSrc = read('src/components/layout/AppShell.tsx');
  const patientCardSrc = read('src/components/today/PatientSummaryCard.tsx');
  const cssSrc = read('src/index.css');

  // Authentic uploaded photos present; AI-made hero-family.webp removed
  assert.ok(heroSrc.includes('/images/hero-family.jpg'));
  assert.ok(heroSrc.includes('hero-frosted-panel'));
  assert.ok(heroSrc.includes('hero-fallback-gradient'));
  assert.ok(!heroSrc.includes('hero-white-scrim'));
  assert.ok(fs.existsSync(path.join(frontendDir, 'public/images/hero-family.jpg')));
  assert.ok(fs.existsSync(path.join(frontendDir, 'public/images/family-generations.jpg')));
  assert.ok(fs.existsSync(path.join(frontendDir, 'public/images/family-child.jpg')));
  assert.ok(!fs.existsSync(path.join(frontendDir, 'public/images/hero-family.webp')));
  assert.ok(landingSrc.includes('/images/family-generations.jpg'));
  assert.ok(landingSrc.includes('/images/family-child.jpg'));

  // Soft depth app background, blobs, frosted glass cards, and lining tabular numerals
  assert.ok(shellSrc.includes('app-depth-shell'));
  assert.ok(shellSrc.includes('app-depth-blobs'));
  assert.ok(utilitySrc.includes('frosted-floating-nav'));
  assert.ok(cssSrc.includes('rgba(255, 255, 255, 0.72)'));
  assert.ok(cssSrc.includes('blur(18px) saturate(1.3)'));
  assert.ok(cssSrc.includes('0 12px 40px rgba(11, 79, 92, 0.12)'));
  assert.ok(cssSrc.includes('ParacetamolNumerals'));
  assert.ok(cssSrc.includes('lining-nums tabular-nums'));
  assert.ok(cssSrc.includes('prefers-reduced-transparency: reduce'));
  assert.ok(cssSrc.includes('@supports (backdrop-filter: blur(1px))'));

  // Calm landing-page-only motion + polish: hero top padding, interactive Dolo 650 card + UndoToast,
  // Framer Motion activePill in Remind, 1.2s chart draw + 3-pulse + table, staggered cards, background 60s ticker with mask-image,
  // Pause motion control, hover/focus pause, reduced-motion disable, and ZERO continuous motion on /app
  assert.ok(heroSrc.includes('clamp(124px,12.5vw,140px)'));
  assert.ok(heroSrc.includes('Dose logged: Dolo 650'));
  assert.ok(heroSrc.includes('UndoToast'));
  assert.ok(heroSrc.includes('hero-pill-pulse'));
  assert.ok(heroSrc.includes('hero-next-med-row'));
  assert.ok(widgetsSrc.includes('layoutId="activePill"'));
  assert.ok(widgetsSrc.includes('ArrowRight'));
  assert.ok(widgetsSrc.includes('aria-pressed={isSelected}'));
  assert.ok(widgetsSrc.includes('landing-ticker-mask'));
  assert.ok(widgetsSrc.includes('landing-chart-pulse-three'));
  assert.ok(widgetsSrc.includes('On-time rate'));
  assert.ok(cssSrc.includes('landingMarqueeLeft 60s linear infinite'));
  assert.ok(cssSrc.includes('landingMarqueeRight 60s linear infinite'));
  assert.ok(cssSrc.includes('chartDrawOnce 1200ms cubic-bezier(0.25, 1, 0.5, 1)'));
  assert.ok(cssSrc.includes('landingPulseThree 1.4s cubic-bezier(0.25, 1, 0.5, 1) 1200ms 3 forwards'));
  assert.ok(cssSrc.includes('landing-card-stagger'));
  assert.ok(cssSrc.includes('landing-card-hover'));
  assert.ok(cssSrc.includes('landing-add-confirm'));
  assert.ok(cssSrc.includes('landing-safety-cycle'));
  assert.ok(cssSrc.includes("data-motion-paused='true'"));
  assert.ok(cssSrc.includes('.landing-motion-zone:focus-within'));
  assert.ok(widgetsSrc.includes('Pause motion'));
  assert.ok(widgetsSrc.includes('Resume motion'));
  assert.ok(landingSrc.includes('MedicineDriftAndChartBand'));
  assert.ok(!shellSrc.includes('landing-ticker'));
  assert.ok(!read('src/pages/HomePage.tsx').includes('landing-ticker'));
  assert.ok(!read('src/pages/TodayPage.tsx').includes('landing-ticker'));

  // Calm clinical safety cards (uniform 1px #E2E8E6 borders + 6px status dots) and exact demo rows
  assert.ok(widgetsSrc.includes("Warfarin and ibuprofen: don't combine"));
  assert.ok(widgetsSrc.includes('Crocin and Dolo 650: same ingredient'));
  assert.ok(widgetsSrc.includes('Calpol: nothing found in our list'));
  assert.ok(widgetsSrc.includes("Unknown name: we can't tell"));
  assert.ok(widgetsSrc.includes('Avoid combining'));
  assert.ok(widgetsSrc.includes('Duplicate ingredient'));
  assert.ok(widgetsSrc.includes('No known conflict'));
  assert.ok(widgetsSrc.includes('Unverified'));
  assert.ok(widgetsSrc.includes('border-[#E2E8E6]'));
  assert.ok(landingSrc.includes('Rules decide safety, not AI'));
  assert.ok(landingSrc.includes("Don't take these together"));
  assert.ok(landingSrc.includes('Check first'));
  assert.ok(landingSrc.includes('Nothing found in our list'));
  assert.ok(landingSrc.includes('No known problem found in our checked list'));
  assert.ok(landingSrc.includes("We can't tell"));
  assert.ok(landingSrc.includes('border-[#E2E8E6]'));
  assert.ok(!/empower|seamless|journey|unlock|revolutionize/i.test(landingSrc));
  assert.ok(!/[A-Za-z]!/.test(landingSrc));

  // Footer columns & wordmark below links row
  for (const col of ['Product', 'Safety', 'Doctors', 'Legal']) {
    assert.ok(footerSrc.includes(`heading: '${col}'`), `Missing footer column: ${col}`);
  }
  assert.ok(footerSrc.includes('text-[#0E7C86]/20'));
  assert.ok(footerSrc.includes('band-footer-mint-teal'));
  assert.ok(
    footerSrc.indexOf('to="/app/testing#limitations"') < footerSrc.indexOf('text-[#0E7C86]/20'),
    'Limitations row must sit above the decorative wordmark',
  );

  // Unknown age hidden + medicine line text formatter fixes
  assert.ok(patientCardSrc.includes('activeProfile.age > 0'));
  const { formatMedicineLineText } = await import('../src/lib/formatMedicineText.ts');
  assert.equal(formatMedicineLineText('For 2daya a week'), 'For 2 days a week');
  assert.equal(formatMedicineLineText('500mg · 2days'), '500 mg · 2 days');
  assert.equal(formatMedicineLineText('10ml for 1days'), '10 ml for 1 day');

  for (const twoColPage of [
    'src/pages/TodayPage.tsx',
    'src/pages/MedicinesPage.tsx',
    'src/pages/SafetyPage.tsx',
    'src/pages/FamilyPage.tsx',
    'src/pages/VitalsPage.tsx',
    'src/pages/ReportsPage.tsx',
  ]) {
    const src = read(twoColPage);
    assert.ok(src.includes('two-col-layout'), `Expected two-col-layout in ${twoColPage}`);
    assert.ok(src.includes('summaryItems={headerSummary}'), `Expected header summaryItems in ${twoColPage}`);
  }
});
