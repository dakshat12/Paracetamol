import type { ConfirmedConditionItem } from '../lib/confirmedHealthProfile';

export interface ProfileMedicine {
  id: string;
  name: string;
  scheduleNote: string;
  resolvedIngredient?: string | null;
  purpose?: string;
}

export interface PatientProfile {
  id: string;
  shortName: string;
  fullName: string;
  age: number;
  roleLabel: string;
  isChildManaged: boolean;
  isMinor?: boolean;
  city: string;
  bloodGroup: string;
  weightKg: string;
  allergies: string[];
  conditions: string[];
  confirmedConditions?: ConfirmedConditionItem[];
  kidneyNotes: string;
  liverNotes: string;
  medicines: ProfileMedicine[];
  currentMedicines: string[];
  emergencyContactName: string;
  emergencyContactRelation: string;
  emergencyContactPhone: string;
  /** Signed-in metadata: true when viewing an approved family member's shared profile (read-only). */
  isReadOnlyShared?: boolean;
  /** Underlying Supabase user_id owning this profile's rows. */
  ownerUserId?: string;
  /** Non-null when this profile represents one of the user's child_profiles. */
  childProfileId?: string | null;
  /** Granular sharing flags for read-only family profiles. */
  shareProfile?: boolean;
  shareRecords?: boolean;
}

export const INITIAL_DEMO_PROFILES: PatientProfile[] = [
  {
    id: 'aaji',
    shortName: 'Aaji',
    fullName: 'Sunita Deshmukh',
    age: 68,
    roleLabel: 'Patient',
    isChildManaged: false,
    isMinor: false,
    city: 'Pune',
    bloodGroup: 'B+',
    weightKg: '58 kg',
    allergies: ['Penicillin (causes rash and swelling)'],
    conditions: ['Atrial fibrillation', 'High blood pressure', 'Knee pain'],
    kidneyNotes: 'Mild reduced kidney function (eGFR 58, checked Jan 2026)',
    liverNotes: 'No known liver condition',
    medicines: [
      {
        id: 'aaji-med-1',
        name: 'Warfarin',
        scheduleNote: '2 mg · Night after dinner',
        resolvedIngredient: 'warfarin',
        purpose: 'blood clot prevention',
      },
      {
        id: 'aaji-med-2',
        name: 'Dolo 650',
        scheduleNote: 'Afternoon as needed for knee pain',
        resolvedIngredient: 'paracetamol',
        purpose: 'fever and knee pain',
      },
    ],
    currentMedicines: [
      'Warfarin — 2 mg · Night after dinner',
      'Dolo 650 — Afternoon as needed for knee pain',
    ],
    emergencyContactName: 'Rohan Deshmukh',
    emergencyContactRelation: 'Son',
    emergencyContactPhone: '+91 98200 00000 (Demo)',
  },
  {
    id: 'rohan',
    shortName: 'Rohan',
    fullName: 'Rohan Deshmukh',
    age: 41,
    roleLabel: 'Caregiver',
    isChildManaged: false,
    isMinor: false,
    city: 'Pune',
    bloodGroup: 'O+',
    weightKg: '74 kg',
    allergies: [],
    conditions: ['Seasonal allergic rhinitis'],
    kidneyNotes: 'No known kidney condition',
    liverNotes: 'No known liver condition',
    medicines: [
      {
        id: 'rohan-med-1',
        name: 'Calpol',
        scheduleNote: 'As needed for fever',
        resolvedIngredient: 'paracetamol',
        purpose: 'fever and pain',
      },
    ],
    currentMedicines: ['Calpol — As needed for fever'],
    emergencyContactName: 'Meera Deshmukh',
    emergencyContactRelation: 'Spouse',
    emergencyContactPhone: '+91 98200 00001 (Demo)',
  },
  {
    id: 'aarav',
    shortName: 'Aarav',
    fullName: 'Aarav Deshmukh',
    age: 10,
    roleLabel: 'Child (parent-managed)',
    isChildManaged: true,
    isMinor: true,
    city: 'Pune',
    bloodGroup: 'B+',
    weightKg: '31 kg',
    allergies: ['Sulfa medicines (causes hives)'],
    conditions: ['Mild seasonal asthma'],
    kidneyNotes: 'No known kidney condition',
    liverNotes: 'No known liver condition',
    medicines: [
      {
        id: 'aarav-med-1',
        name: 'Calpol',
        scheduleNote: 'With parent, as needed for fever',
        resolvedIngredient: 'paracetamol',
        purpose: 'fever and pain',
      },
    ],
    currentMedicines: ['Calpol — With parent, as needed for fever'],
    emergencyContactName: 'Rohan Deshmukh',
    emergencyContactRelation: 'Father',
    emergencyContactPhone: '+91 98200 00000 (Demo)',
  },
];
