-- Add is_minor flag to patient_profiles with safe default false for existing users.
alter table public.patient_profiles
  add column if not exists is_minor boolean not null default false;
