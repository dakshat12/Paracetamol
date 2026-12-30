import {
  Activity,
  BarChart3,
  BellRing,
  BookOpen,
  CalendarCheck,
  CalendarClock,
  FileCheck2,
  FileText,
  FlaskConical,
  FolderHeart,
  Home,
  IdCard,
  LayoutGrid,
  Lock,
  MessageCircle,
  Package,
  Pill,
  ScanLine,
  ShieldAlert,
  Smile,
  Stethoscope,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  homeTitle: string;
  description: string;
  icon: LucideIcon;
  end?: boolean;
}

export interface NavGroup {
  id:
    | 'daily'
    | 'safety'
    | 'family-doctors'
    | 'records'
    | 'your-data'
    | 'doctor-workspace'
    | 'doctor-shared';
  title: string;
  items: NavItem[];
}

export const HOME_NAV_ITEM: NavItem = {
  to: '/app',
  label: 'Home',
  homeTitle: 'Home',
  description: 'Search and open any screen quickly.',
  icon: Home,
  end: true,
};

export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'daily',
    title: 'Daily care',
    items: [
      {
        to: '/app/today',
        label: 'Today',
        homeTitle: 'Today',
        description: 'Morning to night doses with one-tap Undo.',
        icon: CalendarClock,
      },
      {
        to: '/app/medicines',
        label: 'Medicines',
        homeTitle: 'Medicines',
        description: 'Add medicines and see each active ingredient.',
        icon: Pill,
      },
      {
        to: '/app/scan',
        label: 'Scan a prescription',
        homeTitle: 'Scan a prescription',
        description: 'Read photos, PDFs, or text before saving.',
        icon: ScanLine,
      },
      {
        to: '/app/inventory',
        label: 'Refills and stock',
        homeTitle: 'Refills and stock',
        description: 'Track stock counts and low-stock refill levels.',
        icon: Package,
      },
      {
        to: '/app/history',
        label: 'History',
        homeTitle: 'History',
        description: 'Real dose charts, streaks, and monthly trends.',
        icon: BarChart3,
      },
    ],
  },
  {
    id: 'safety',
    title: 'Safety',
    items: [
      {
        to: '/app/safety',
        label: 'Safety check',
        homeTitle: 'Safety check',
        description: 'Fixed rules flag clashes, duplicates, and allergies.',
        icon: ShieldAlert,
      },
      {
        to: '/app/card',
        label: 'Emergency card',
        homeTitle: 'Emergency card',
        description: 'One-page allergies, medicines, and print view.',
        icon: IdCard,
      },
    ],
  },
  {
    id: 'family-doctors',
    title: 'Family and doctors',
    items: [
      {
        to: '/app/family',
        label: 'Family and caregivers',
        homeTitle: 'Family and caregivers',
        description: 'See family doses, sharing, and missed alerts.',
        icon: Users,
      },
      {
        to: '/app/child-routine',
        label: 'Child routine',
        homeTitle: 'Child routine',
        description: 'Parent-managed pictures and gentle stickers for kids.',
        icon: Smile,
      },
      {
        to: '/app/doctors',
        label: 'Find a doctor',
        homeTitle: 'Find a doctor',
        description: 'Search approved doctors by city and language.',
        icon: Stethoscope,
        end: true,
      },
      {
        to: '/app/appointments',
        label: 'My appointments',
        homeTitle: 'My appointments',
        description: 'Book clinic, online, or follow-up doctor visits.',
        icon: CalendarCheck,
        end: true,
      },
    ],
  },
  {
    id: 'records',
    title: 'Health records',
    items: [
      {
        to: '/app/vitals',
        label: 'Vitals',
        homeTitle: 'Vitals',
        description: 'Log blood pressure, sugar, weight, and trends.',
        icon: Activity,
      },
      {
        to: '/app/reports',
        label: 'Reports and PDF',
        homeTitle: 'Reports and PDF',
        description: 'Doctor summary PDF, weekly report, and exports.',
        icon: FileText,
      },
      {
        to: '/app/medical-reports',
        label: 'Medical reports vault',
        homeTitle: 'Medical reports vault',
        description: 'Upload and store private lab reports and scans.',
        icon: FolderHeart,
      },
      {
        to: '/app/insurance',
        label: 'Insurance',
        homeTitle: 'Insurance',
        description: 'Track policies, claims, and scheme eligibility links.',
        icon: FileCheck2,
      },
      {
        to: '/app/learn',
        label: 'Learn',
        homeTitle: 'Learn',
        description: 'Short health guides in English, Hindi, Marathi.',
        icon: BookOpen,
      },
    ],
  },
  {
    id: 'your-data',
    title: 'Your data',
    items: [
      {
        to: '/app/privacy',
        label: 'Privacy and my data',
        homeTitle: 'Privacy and data',
        description: 'Consent, doctor access log, export, and delete.',
        icon: Lock,
      },
      {
        to: '/app/offline',
        label: 'Reminders and offline',
        homeTitle: 'Reminders and offline',
        description: 'Dose alerts, caregiver links, and offline card.',
        icon: BellRing,
      },
      ...(import.meta.env.DEV
        ? [
            {
              to: '/app/testing',
              label: 'How we tested',
              homeTitle: 'How we tested',
              description: 'Live safety test numbers and clear limits.',
              icon: FlaskConical,
            },
          ]
        : []),
    ],
  },
];

export const HOME_QUICK_ACTIONS: NavItem[] = [
  NAV_GROUPS[0].items[0], // Today
  NAV_GROUPS[1].items[0], // Safety check
  NAV_GROUPS[0].items[2], // Scan a prescription
  NAV_GROUPS[2].items[2], // Find a doctor
];

export interface MobileTabItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

export const MOBILE_BOTTOM_TABS: MobileTabItem[] = [
  { to: '/app/today', label: 'Today', icon: CalendarClock },
  { to: '/app/medicines', label: 'Medicines', icon: Pill },
  { to: '/app/safety', label: 'Safety', icon: ShieldAlert },
  { to: '/app/family', label: 'Family', icon: Users },
  { to: '/app/all', label: 'All', icon: LayoutGrid },
];

export const DOCTOR_HOME_NAV_ITEM: NavItem = {
  to: '/doctor',
  label: 'Home',
  homeTitle: 'Home',
  description: 'Doctor overview and today’s schedule.',
  icon: Home,
  end: true,
};

export const DOCTOR_NAV_GROUPS: NavGroup[] = [
  {
    id: 'doctor-workspace',
    title: 'Doctor workspace',
    items: [
      {
        to: '/doctor/requests',
        label: 'Requests',
        homeTitle: 'Requests',
        description: 'Accept or decline patient appointment requests.',
        icon: CalendarCheck,
      },
      {
        to: '/doctor/availability',
        label: 'Availability',
        homeTitle: 'Availability',
        description: 'Set weekly hours, date overrides, and leave.',
        icon: CalendarClock,
      },
      {
        to: '/doctor/profile',
        label: 'Profile',
        homeTitle: 'Profile',
        description: 'Edit bio, languages, and booking status.',
        icon: User,
      },
    ],
  },
  {
    id: 'doctor-shared',
    title: 'Clinical tools',
    items: [
      {
        to: '/doctor/chat',
        label: 'Chat',
        homeTitle: 'Chat',
        description: 'Health and medicine information assistant.',
        icon: MessageCircle,
      },
      {
        to: '/doctor/safety',
        label: 'Safety check',
        homeTitle: 'Safety check',
        description: 'Fixed rules flag clashes and allergies.',
        icon: ShieldAlert,
      },
      {
        to: '/doctor/medicines',
        label: 'Medicines',
        homeTitle: 'Medicines',
        description: 'Check medicine names and active ingredients.',
        icon: Pill,
      },
      {
        to: '/doctor/reports',
        label: 'Reports and PDF',
        homeTitle: 'Reports and PDF',
        description: 'Doctor summary PDF and weekly exports.',
        icon: FileText,
      },
      {
        to: '/doctor/card',
        label: 'Emergency card',
        homeTitle: 'Emergency card',
        description: 'One-page allergies, medicines, and print view.',
        icon: IdCard,
      },
    ],
  },
];

export const DOCTOR_MOBILE_BOTTOM_TABS: MobileTabItem[] = [
  { to: '/doctor', label: 'Home', icon: Home, end: true },
  { to: '/doctor/requests', label: 'Requests', icon: CalendarCheck },
  { to: '/doctor/availability', label: 'Availability', icon: CalendarClock },
  { to: '/doctor/chat', label: 'Chat', icon: MessageCircle },
  { to: '/doctor/all', label: 'All', icon: LayoutGrid },
];

// Keep backwards-compatible export name if referenced elsewhere
export const PRIMARY_NAV_ITEMS = MOBILE_BOTTOM_TABS;
