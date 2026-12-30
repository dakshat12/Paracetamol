-- Paracetamol 018: Medical Reports Vault, Findings, Health Conditions, and Private Storage
-- Paste and run in the Supabase SQL Editor AFTER 001 through 017.
-- Idempotent where reasonable. Safe to run on a live database with existing rows.
-- DO NOT run automatically from app code; review and execute manually in Supabase.
--
-- What this migration creates:
--   1. public.medical_reports: uploaded medical reports (PDF/JPG/PNG metadata + AI analysis status/summary).
--   2. public.report_findings: structured lab/imaging findings extracted from a report.
--   3. public.health_conditions: single source of truth for suggested, confirmed, resolved, and dismissed conditions.
--   4. Indexes on user_id, family_member_id, report_date, status, and report_id.
--   5. Row Level Security on all three tables mirroring 017_family_approval_and_roles.sql:
--      - Owner-only writes (INSERT/UPDATE/DELETE).
--      - Shared read-only SELECT for approved family members (fm.status = 'approved' and share_records/share_profile)
--        and consented doctors (active doctor_share_requests with share_profile = true).
--      - Unconfirmed ('suggested') and 'dismissed' conditions are NEVER visible to family or doctors.
--   6. Private Storage bucket 'medical-reports' (public = false, 10 MB cap, PDF/JPG/PNG only)
--      with owner-scoped folder policies ({user_id}/...) and shared read access for signed URLs.

-- =====================================================================
-- 1. public.medical_reports
-- =====================================================================
create table if not exists public.medical_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- NULL means the report belongs to the account owner (self);
  -- otherwise stores the accessible family_members.id or child_profiles.id.
  family_member_id uuid,
  title text not null check (char_length(trim(title)) between 1 and 200),
  report_type text not null default 'other'
    check (report_type in ('blood_test', 'imaging', 'discharge_summary', 'prescription', 'other')),
  report_date date not null,
  file_path text not null check (char_length(trim(file_path)) between 1 and 500),
  file_mime text not null
    check (file_mime in ('application/pdf', 'image/jpeg', 'image/png')),
  file_size bigint not null check (file_size > 0 and file_size <= 10485760),
  analysis_status text not null default 'pending'
    check (analysis_status in ('pending', 'processing', 'done', 'failed')),
  analysis_error text,
  summary text,
  raw_extraction jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_medical_reports_user_id
  on public.medical_reports (user_id);

create index if not exists idx_medical_reports_family_member_id
  on public.medical_reports (family_member_id)
  where family_member_id is not null;

create index if not exists idx_medical_reports_report_date
  on public.medical_reports (report_date desc);

create index if not exists idx_medical_reports_user_date
  on public.medical_reports (user_id, report_date desc);

create index if not exists idx_medical_reports_analysis_status
  on public.medical_reports (analysis_status);

alter table public.medical_reports enable row level security;

drop policy if exists "medical_reports_select_own_or_shared" on public.medical_reports;
create policy "medical_reports_select_own_or_shared"
  on public.medical_reports for select
  using (
    auth.uid() = user_id
    or (
      family_member_id is null
      and exists (
        select 1
        from public.family_members fm
        where fm.patient_user_id = medical_reports.user_id
          and fm.caregiver_user_id = auth.uid()
          and fm.status = 'approved'
          and fm.share_records = true
      )
    )
    or (
      family_member_id is null
      and exists (
        select 1
        from public.doctor_share_requests r
        where r.patient_user_id = medical_reports.user_id
          and r.doctor_user_id = auth.uid()
          and r.status in ('pending', 'accepted')
          and r.expires_at > now()
          and r.share_profile = true
      )
    )
  );

drop policy if exists "medical_reports_insert_own" on public.medical_reports;
create policy "medical_reports_insert_own"
  on public.medical_reports for insert
  with check (auth.uid() = user_id);

drop policy if exists "medical_reports_update_own" on public.medical_reports;
create policy "medical_reports_update_own"
  on public.medical_reports for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "medical_reports_delete_own" on public.medical_reports;
create policy "medical_reports_delete_own"
  on public.medical_reports for delete
  using (auth.uid() = user_id);

revoke all on table public.medical_reports from public, anon, authenticated;
revoke truncate, trigger, references on table public.medical_reports from anon, authenticated;
grant select, insert, update, delete on table public.medical_reports to authenticated;

-- =====================================================================
-- 2. public.report_findings
-- =====================================================================
create table if not exists public.report_findings (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.medical_reports (id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 200),
  value text not null default '' check (char_length(value) <= 120),
  unit text not null default '' check (char_length(unit) <= 60),
  reference_range text not null default '' check (char_length(reference_range) <= 120),
  flag text not null default 'unknown'
    check (flag in ('normal', 'low', 'high', 'critical', 'unknown')),
  created_at timestamptz not null default now()
);

create index if not exists idx_report_findings_report_id
  on public.report_findings (report_id);

alter table public.report_findings enable row level security;

drop policy if exists "report_findings_select_own_or_shared" on public.report_findings;
create policy "report_findings_select_own_or_shared"
  on public.report_findings for select
  using (
    exists (
      select 1
      from public.medical_reports mr
      where mr.id = report_findings.report_id
        and (
          mr.user_id = auth.uid()
          or (
            mr.family_member_id is null
            and exists (
              select 1
              from public.family_members fm
              where fm.patient_user_id = mr.user_id
                and fm.caregiver_user_id = auth.uid()
                and fm.status = 'approved'
                and fm.share_records = true
            )
          )
          or (
            mr.family_member_id is null
            and exists (
              select 1
              from public.doctor_share_requests r
              where r.patient_user_id = mr.user_id
                and r.doctor_user_id = auth.uid()
                and r.status in ('pending', 'accepted')
                and r.expires_at > now()
                and r.share_profile = true
            )
          )
        )
    )
  );

drop policy if exists "report_findings_insert_own" on public.report_findings;
create policy "report_findings_insert_own"
  on public.report_findings for insert
  with check (
    exists (
      select 1
      from public.medical_reports mr
      where mr.id = report_findings.report_id
        and mr.user_id = auth.uid()
    )
  );

drop policy if exists "report_findings_update_own" on public.report_findings;
create policy "report_findings_update_own"
  on public.report_findings for update
  using (
    exists (
      select 1
      from public.medical_reports mr
      where mr.id = report_findings.report_id
        and mr.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1
      from public.medical_reports mr
      where mr.id = report_findings.report_id
        and mr.user_id = auth.uid()
    )
  );

drop policy if exists "report_findings_delete_own" on public.report_findings;
create policy "report_findings_delete_own"
  on public.report_findings for delete
  using (
    exists (
      select 1
      from public.medical_reports mr
      where mr.id = report_findings.report_id
        and mr.user_id = auth.uid()
    )
  );

revoke all on table public.report_findings from public, anon, authenticated;
revoke truncate, trigger, references on table public.report_findings from anon, authenticated;
grant select, insert, update, delete on table public.report_findings to authenticated;

-- =====================================================================
-- 3. public.health_conditions (single source of truth)
-- =====================================================================
create table if not exists public.health_conditions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  family_member_id uuid,
  name text not null check (char_length(trim(name)) between 1 and 200),
  source text not null default 'manual'
    check (source in ('report', 'manual', 'doctor')),
  report_id uuid references public.medical_reports (id) on delete set null,
  status text not null default 'suggested'
    check (status in ('suggested', 'confirmed', 'resolved', 'dismissed')),
  is_critical boolean not null default false,
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_health_conditions_user_id
  on public.health_conditions (user_id);

create index if not exists idx_health_conditions_family_member_id
  on public.health_conditions (family_member_id)
  where family_member_id is not null;

create index if not exists idx_health_conditions_status
  on public.health_conditions (status);

create index if not exists idx_health_conditions_user_status
  on public.health_conditions (user_id, status);

create index if not exists idx_health_conditions_report_id
  on public.health_conditions (report_id)
  where report_id is not null;

-- Integrity guard: if report_id is provided, it must belong to the same user_id
create or replace function public.enforce_health_condition_report_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.report_id is not null then
    if not exists (
      select 1
      from public.medical_reports mr
      where mr.id = new.report_id
        and mr.user_id = new.user_id
    ) then
      raise exception 'Selected medical report does not belong to your account.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists check_health_condition_report_owner on public.health_conditions;
create trigger check_health_condition_report_owner
  before insert or update on public.health_conditions
  for each row execute function public.enforce_health_condition_report_owner();

alter table public.health_conditions enable row level security;

drop policy if exists "health_conditions_select_own_or_shared" on public.health_conditions;
create policy "health_conditions_select_own_or_shared"
  on public.health_conditions for select
  using (
    auth.uid() = user_id
    or (
      family_member_id is null
      and status in ('confirmed', 'resolved')
      and exists (
        select 1
        from public.family_members fm
        where fm.patient_user_id = health_conditions.user_id
          and fm.caregiver_user_id = auth.uid()
          and fm.status = 'approved'
          and (fm.share_profile = true or fm.share_records = true)
      )
    )
    or (
      family_member_id is null
      and status in ('confirmed', 'resolved')
      and exists (
        select 1
        from public.doctor_share_requests r
        where r.patient_user_id = health_conditions.user_id
          and r.doctor_user_id = auth.uid()
          and r.status in ('pending', 'accepted')
          and r.expires_at > now()
          and r.share_profile = true
      )
    )
  );

drop policy if exists "health_conditions_insert_own" on public.health_conditions;
create policy "health_conditions_insert_own"
  on public.health_conditions for insert
  with check (auth.uid() = user_id);

drop policy if exists "health_conditions_update_own" on public.health_conditions;
create policy "health_conditions_update_own"
  on public.health_conditions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "health_conditions_delete_own" on public.health_conditions;
create policy "health_conditions_delete_own"
  on public.health_conditions for delete
  using (auth.uid() = user_id);

revoke all on table public.health_conditions from public, anon, authenticated;
revoke truncate, trigger, references on table public.health_conditions from anon, authenticated;
grant select, insert, update, delete on table public.health_conditions to authenticated;

-- =====================================================================
-- 4. Private Storage bucket 'medical-reports' + folder-scoped RLS
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'medical-reports',
  'medical-reports',
  false,
  10485760,
  array['application/pdf', 'image/jpeg', 'image/png']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "medical_reports_storage_select_own_or_shared" on storage.objects;
create policy "medical_reports_storage_select_own_or_shared"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'medical-reports'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or exists (
        select 1
        from public.medical_reports mr
        where mr.file_path = storage.objects.name
          and mr.family_member_id is null
          and (
            exists (
              select 1
              from public.family_members fm
              where fm.patient_user_id = mr.user_id
                and fm.caregiver_user_id = auth.uid()
                and fm.status = 'approved'
                and fm.share_records = true
            )
            or exists (
              select 1
              from public.doctor_share_requests r
              where r.patient_user_id = mr.user_id
                and r.doctor_user_id = auth.uid()
                and r.status in ('pending', 'accepted')
                and r.expires_at > now()
                and r.share_profile = true
            )
          )
      )
    )
  );

drop policy if exists "medical_reports_storage_insert_own" on storage.objects;
create policy "medical_reports_storage_insert_own"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'medical-reports'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "medical_reports_storage_update_own" on storage.objects;
create policy "medical_reports_storage_update_own"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'medical-reports'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'medical-reports'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "medical_reports_storage_delete_own" on storage.objects;
create policy "medical_reports_storage_delete_own"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'medical-reports'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- =====================================================================
-- ROLLBACK (commented out — review before running manually)
-- =====================================================================
-- drop policy if exists "medical_reports_storage_delete_own" on storage.objects;
-- drop policy if exists "medical_reports_storage_update_own" on storage.objects;
-- drop policy if exists "medical_reports_storage_insert_own" on storage.objects;
-- drop policy if exists "medical_reports_storage_select_own_or_shared" on storage.objects;
-- delete from storage.buckets where id = 'medical-reports';
-- drop trigger if exists check_health_condition_report_owner on public.health_conditions;
-- drop function if exists public.enforce_health_condition_report_owner();
-- drop table if exists public.health_conditions;
-- drop table if exists public.report_findings;
-- drop table if exists public.medical_reports;
