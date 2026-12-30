-- Paracetamol 019: Tighten Medical Reports & Health Conditions Doctor RLS to 'accepted' Only
-- Paste and run in the Supabase SQL Editor AFTER 018_medical_reports.sql.
-- Idempotent (drop policy if exists, then create). Do not modify 018 (already applied).
-- DO NOT run automatically from app code; review and execute manually in Supabase.
--
-- Changes doctor_share_requests access from status in ('pending', 'accepted')
-- to status = 'accepted' (along with expires_at > now() and share_profile = true) on:
--   1. public.medical_reports (medical_reports_select_own_or_shared)
--   2. public.report_findings (report_findings_select_own_or_shared)
--   3. public.health_conditions (health_conditions_select_own_or_shared)
--   4. storage.objects (medical_reports_storage_select_own_or_shared)
-- Owner and approved-family branches remain unchanged.

-- =====================================================================
-- 1. public.medical_reports
-- =====================================================================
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
          and r.status = 'accepted'
          and r.expires_at > now()
          and r.share_profile = true
      )
    )
  );

-- =====================================================================
-- 2. public.report_findings
-- =====================================================================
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
                and r.status = 'accepted'
                and r.expires_at > now()
                and r.share_profile = true
            )
          )
        )
    )
  );

-- =====================================================================
-- 3. public.health_conditions
-- =====================================================================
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
          and r.status = 'accepted'
          and r.expires_at > now()
          and r.share_profile = true
      )
    )
  );

-- =====================================================================
-- 4. storage.objects (medical-reports bucket)
-- =====================================================================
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
                and r.status = 'accepted'
                and r.expires_at > now()
                and r.share_profile = true
            )
          )
      )
    )
  );
