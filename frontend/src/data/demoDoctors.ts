import type {
  BookedSlotRange,
  DoctorGender,
  WeeklyAvailabilityRule,
} from '../lib/appointmentsExport';

export interface DemoDirectoryDoctor {
  id: string;
  name: string;
  speciality: string;
  clinicName: string;
  city: string;
  languages: string[];
  consultation_mode: 'in_person' | 'online' | 'both';
  gender: DoctorGender;
  slot_length_minutes: number;
  summary: string;
  availability: WeeklyAvailabilityRule[];
}

function makeWeeklyRules(
  days: number[],
  windows: Array<[string, string]>,
  slotLengthMinutes = 30,
): WeeklyAvailabilityRule[] {
  const rules: WeeklyAvailabilityRule[] = [];
  for (const day_of_week of days) {
    for (const [start_time, end_time] of windows) {
      rules.push({
        day_of_week,
        start_time,
        end_time,
        slot_length_minutes: slotLengthMinutes,
        is_active: true,
      });
    }
  }
  return rules;
}

export const DEMO_DOCTORS: DemoDirectoryDoctor[] = [
  {
    id: 'demo-doc-meera',
    name: 'Dr. Meera Kulkarni',
    speciality: 'General Physician',
    clinicName: 'Shivajinagar Family Clinic',
    city: 'Pune',
    languages: ['English', 'Hindi', 'Marathi'],
    consultation_mode: 'both',
    gender: 'female',
    slot_length_minutes: 30,
    summary:
      'Dr. Meera Kulkarni is a general physician with 12 years of experience in fever, blood pressure, and everyday family care. She consults in English, Hindi, and Marathi and focuses on clear medicine schedules and steady follow-ups.',
    availability: makeWeeklyRules(
      [1, 2, 3, 4, 5, 6],
      [
        ['10:00:00', '13:00:00'],
        ['16:00:00', '19:00:00'],
      ],
      30,
    ),
  },
  {
    id: 'demo-doc-arvind',
    name: 'Dr. Arvind Deshpande',
    speciality: 'Cardiologist',
    clinicName: 'Deccan Heart Care',
    city: 'Pune',
    languages: ['English', 'Marathi', 'Hindi'],
    consultation_mode: 'both',
    gender: 'male',
    slot_length_minutes: 30,
    summary:
      'Dr. Arvind Deshpande is a cardiologist with 15 years of experience in hypertension, heart rhythm care, and senior medication reviews. He speaks English, Marathi, and Hindi and helps families keep blood-thinner routines safe.',
    availability: makeWeeklyRules(
      [1, 2, 3, 4, 5],
      [
        ['09:30:00', '12:30:00'],
        ['17:00:00', '19:30:00'],
      ],
      30,
    ),
  },
  {
    id: 'demo-doc-snehal',
    name: 'Dr. Snehal Joshi',
    speciality: 'Diabetologist',
    clinicName: 'Dadar Metabolic Clinic',
    city: 'Mumbai',
    languages: ['English', 'Marathi', 'Hindi'],
    consultation_mode: 'online',
    gender: 'female',
    slot_length_minutes: 20,
    summary:
      'Dr. Snehal Joshi is a diabetologist with 10 years of experience managing type 2 diabetes, thyroid health, and daily insulin or tablet routines. She consults in English, Marathi, and Hindi with practical meal-time guidance.',
    availability: makeWeeklyRules(
      [1, 2, 3, 4, 5, 6],
      [
        ['10:00:00', '13:00:00'],
        ['18:00:00', '20:00:00'],
      ],
      20,
    ),
  },
  {
    id: 'demo-doc-farhan',
    name: 'Dr. Farhan Qureshi',
    speciality: 'Pediatrician',
    clinicName: 'Kothrud Child Health Clinic',
    city: 'Pune',
    languages: ['English', 'Hindi', 'Marathi'],
    consultation_mode: 'in_person',
    gender: 'male',
    slot_length_minutes: 30,
    summary:
      'Dr. Farhan Qureshi is a pediatrician with 11 years of experience in childhood fevers, asthma inhalers, and routine vaccinations. He consults in English, Hindi, and Marathi and works closely with parents on safe child dosing.',
    availability: makeWeeklyRules(
      [1, 2, 3, 4, 5, 6],
      [
        ['10:30:00', '13:30:00'],
        ['16:30:00', '19:00:00'],
      ],
      30,
    ),
  },
];

// In-memory booked slots for Guest Demo sample doctors (never written to Supabase)
const demoBookedSlotsByDoctor = new Map<string, BookedSlotRange[]>();

export function getDemoBookedSlotsForDoctor(doctorId: string): BookedSlotRange[] {
  return demoBookedSlotsByDoctor.get(doctorId) ?? [];
}

export function addDemoBookedSlotForDoctor(doctorId: string, range: BookedSlotRange): void {
  const existing = demoBookedSlotsByDoctor.get(doctorId) ?? [];
  demoBookedSlotsByDoctor.set(doctorId, [...existing, range]);
}
