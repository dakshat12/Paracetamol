-- Paracetamol 017: Family Member Approval, Roles, Invite Use Caps & Approved-Only Shared RLS
-- Paste and run in the Supabase SQL Editor AFTER 001 through 016.
-- Safe to run once on a live database with existing rows.
-- DO NOT run automatically; review and execute manually in Supabase.
--
-- What this migration changes:
--   1. public.family_members: adds status ('pending'|'approved'|'rejected'|'removed', default 'approved'
--      so existing rows remain approved), approved_by, approved_at, and member_role
--      ('owner'|'self_managed'|'viewer', default 'self_managed'). Backfills families.created_by rows as 'owner'.
--   2. public.family_invites: adds max_uses (default 5) and use_count (default 0).
--   3. public.accept_family_invite: enforces revoked/expired/max_uses checks, prevents duplicates and
--      joining your own family, increments use_count, and inserts both family_members edges as 'pending'.
--   4. Adds owner-only SECURITY DEFINER RPCs:
--        - public.approve_family_member(p_member_id uuid)
--        - public.reject_family_member(p_member_id uuid)
--        - public.remove_family_member(p_member_id uuid)
--   5. Updates shared-read RLS policies on patient_profiles, medicines, dose_logs, vitals_logs,
--      medicine_inventory, and family_alerts to require fm.status = 'approved' and the matching
--      share_* flag = true, without requiring is_caregiver(). All write policies remain owner-only.
--   6. Tightens family_members_update_by_patient so patients can update only their share_* flags
--      and cannot self-approve or alter status/member_role/approved_by/approved_at.
--   7. Leaves public.profiles.role check constraint unchanged ('patient','caregiver','doctor','admin').

-- =====================================================================
-- 1. Extend public.family_members with approval status & member_role
-- =====================================================================
alter table public.family_members
  add column if not exists status text not null default 'approved';

alter table public.family_members
  drop constraint if exists family_members_status_check;

alter table public.family_members
  add constraint family_members_status_check
  check (status in ('pending', 'approved', 'rejected', 'removed'));

alter table public.family_members
  add column if not exists approved_by uuid references auth.users (id) on delete set null;

alter table public.family_members
  add column if not exists approved_at timestamptz;

alter table public.family_members
  add column if not exists member_role text not null default 'self_managed';

alter table public.family_members
  drop constraint if exists family_members_member_role_check;

alter table public.family_members
  add constraint family_members_member_role_check
  check (member_role in ('owner', 'self_managed', 'viewer'));

-- Backfill: any row whose patient_user_id is the family creator becomes 'owner'
update public.family_members fm
set member_role = 'owner'
from public.families f
where fm.family_id = f.id
  and fm.patient_user_id = f.created_by
  and fm.member_role <> 'owner';

create index if not exists idx_family_members_family_status
  on public.family_members (family_id, status);

-- =====================================================================
-- 2. Extend public.family_invites with max_uses & use_count
-- =====================================================================
alter table public.family_invites
  add column if not exists max_uses int not null default 5;

alter table public.family_invites
  drop constraint if exists family_invites_max_uses_check;

alter table public.family_invites
  add constraint family_invites_max_uses_check
  check (max_uses >= 1);

alter table public.family_invites
  add column if not exists use_count int not null default 0;

alter table public.family_invites
  drop constraint if exists family_invites_use_count_check;

alter table public.family_invites
  add constraint family_invites_use_count_check
  check (use_count >= 0);

-- =====================================================================
-- 3. Update accept_family_invite: pending status + max_uses + duplicate guard
-- =====================================================================
create or replace function public.accept_family_invite(
  p_invite_code text,
  p_share_medicines boolean default false,
  p_share_doses boolean default false,
  p_share_profile boolean default false,
  p_share_records boolean default false,
  p_share_vitals boolean default false,
  p_share_alerts boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv record;
  v_caller_id uuid := auth.uid();
  v_caller_role text;
  v_updated_id uuid;
begin
  if v_caller_id is null then
    raise exception 'You must be signed in to accept an invite.';
  end if;

  select p.role into v_caller_role
  from public.profiles p
  where p.id = v_caller_id;

  if v_caller_role not in ('patient', 'caregiver') then
    raise exception 'Only patients and caregivers can join a family group.';
  end if;

  select
    fi.id,
    fi.family_id,
    fi.created_by,
    fi.expires_at,
    fi.revoked,
    fi.max_uses,
    fi.use_count,
    f.name as family_name
  into v_inv
  from public.family_invites fi
  join public.families f on f.id = fi.family_id
  where upper(fi.code) = upper(trim(coalesce(p_invite_code, '')))
  limit 1;

  if not found then
    raise exception 'Invite code not found.';
  end if;

  if v_inv.revoked or v_inv.expires_at <= now() then
    raise exception 'This invite code has expired or been revoked.';
  end if;

  if v_inv.use_count >= v_inv.max_uses then
    raise exception 'This invite code has reached its maximum number of uses.';
  end if;

  if v_inv.created_by = v_caller_id then
    raise exception 'You created this invite code and are already in this family.';
  end if;

  -- Prevent duplicate pending or approved membership in the same family
  if exists (
    select 1
    from public.family_members fm
    where fm.family_id = v_inv.family_id
      and (
        (fm.patient_user_id = v_caller_id and fm.caregiver_user_id = v_inv.created_by)
        or (fm.patient_user_id = v_inv.created_by and fm.caregiver_user_id = v_caller_id)
      )
      and fm.status in ('pending', 'approved')
  ) then
    raise exception 'You have already joined or requested to join this family.';
  end if;

  -- Atomically increment use_count while enforcing max_uses under concurrency
  update public.family_invites fi
  set use_count = fi.use_count + 1
  where fi.id = v_inv.id
    and fi.revoked = false
    and fi.expires_at > now()
    and fi.use_count < fi.max_uses
  returning fi.id into v_updated_id;

  if v_updated_id is null then
    raise exception 'This invite code is no longer valid.';
  end if;

  -- Link caller -> owner as 'pending' with caller's chosen sharing flags
  insert into public.family_members (
    family_id,
    patient_user_id,
    caregiver_user_id,
    share_profile,
    share_medicines,
    share_dose_logs,
    share_records,
    share_vitals,
    share_alerts,
    status,
    approved_by,
    approved_at,
    member_role
  )
  values (
    v_inv.family_id,
    v_caller_id,
    v_inv.created_by,
    coalesce(p_share_profile, false),
    coalesce(p_share_medicines, false),
    coalesce(p_share_doses, false),
    coalesce(p_share_records, false),
    coalesce(p_share_vitals, false),
    coalesce(p_share_alerts, false),
    'pending',
    null,
    null,
    'self_managed'
  )
  on conflict (family_id, patient_user_id, caregiver_user_id) do update
  set share_profile = excluded.share_profile,
      share_medicines = excluded.share_medicines,
      share_dose_logs = excluded.share_dose_logs,
      share_records = excluded.share_records,
      share_vitals = excluded.share_vitals,
      share_alerts = excluded.share_alerts,
      status = 'pending',
      approved_by = null,
      approved_at = null;

  -- Reverse edge owner -> caller as 'pending' with ALL sharing flags FALSE
  insert into public.family_members (
    family_id,
    patient_user_id,
    caregiver_user_id,
    share_profile,
    share_medicines,
    share_dose_logs,
    share_records,
    share_vitals,
    share_alerts,
    status,
    approved_by,
    approved_at,
    member_role
  )
  values (
    v_inv.family_id,
    v_inv.created_by,
    v_caller_id,
    false,
    false,
    false,
    false,
    false,
    false,
    'pending',
    null,
    null,
    'owner'
  )
  on conflict (family_id, patient_user_id, caregiver_user_id) do update
  set share_profile = false,
      share_medicines = false,
      share_dose_logs = false,
      share_records = false,
      share_vitals = false,
      share_alerts = false,
      status = 'pending',
      approved_by = null,
      approved_at = null,
      member_role = 'owner';

  return jsonb_build_object(
    'family_id', v_inv.family_id,
    'family_name', v_inv.family_name,
    'status', 'pending'
  );
end;
$$;

revoke execute on function public.accept_family_invite(text, boolean, boolean, boolean, boolean, boolean, boolean) from public, anon;
grant execute on function public.accept_family_invite(text, boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;

-- =====================================================================
-- 4. Owner-only SECURITY DEFINER RPCs: approve, reject, remove member
-- =====================================================================
create or replace function public.approve_family_member(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  select fm.id, fm.family_id, fm.patient_user_id, fm.caregiver_user_id, fm.status, f.created_by
  into v_row
  from public.family_members fm
  join public.families f on f.id = fm.family_id
  where fm.id = p_member_id;

  if not found then
    raise exception 'Family member link not found.';
  end if;

  if v_row.created_by <> v_uid then
    raise exception 'Only the family owner can approve members.';
  end if;

  if v_row.status <> 'pending' then
    raise exception 'Only pending member requests can be approved.';
  end if;

  update public.family_members fm
  set status = 'approved',
      approved_by = v_uid,
      approved_at = v_now
  where fm.family_id = v_row.family_id
    and (
      (fm.patient_user_id = v_row.patient_user_id and fm.caregiver_user_id = v_row.caregiver_user_id)
      or (fm.patient_user_id = v_row.caregiver_user_id and fm.caregiver_user_id = v_row.patient_user_id)
    );

  return jsonb_build_object(
    'family_id', v_row.family_id,
    'status', 'approved',
    'approved_by', v_uid,
    'approved_at', v_now
  );
end;
$$;

revoke execute on function public.approve_family_member(uuid) from public, anon;
grant execute on function public.approve_family_member(uuid) to authenticated;

create or replace function public.reject_family_member(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  select fm.id, fm.family_id, fm.patient_user_id, fm.caregiver_user_id, fm.status, f.created_by
  into v_row
  from public.family_members fm
  join public.families f on f.id = fm.family_id
  where fm.id = p_member_id;

  if not found then
    raise exception 'Family member link not found.';
  end if;

  if v_row.created_by <> v_uid then
    raise exception 'Only the family owner can reject member requests.';
  end if;

  if v_row.status <> 'pending' then
    raise exception 'Only pending member requests can be rejected.';
  end if;

  update public.family_members fm
  set status = 'rejected',
      approved_by = v_uid,
      approved_at = v_now,
      share_profile = false,
      share_medicines = false,
      share_dose_logs = false,
      share_records = false,
      share_vitals = false,
      share_alerts = false
  where fm.family_id = v_row.family_id
    and (
      (fm.patient_user_id = v_row.patient_user_id and fm.caregiver_user_id = v_row.caregiver_user_id)
      or (fm.patient_user_id = v_row.caregiver_user_id and fm.caregiver_user_id = v_row.patient_user_id)
    );

  return jsonb_build_object(
    'family_id', v_row.family_id,
    'status', 'rejected'
  );
end;
$$;

revoke execute on function public.reject_family_member(uuid) from public, anon;
grant execute on function public.reject_family_member(uuid) to authenticated;

create or replace function public.remove_family_member(p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row record;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'You must be signed in.';
  end if;

  select fm.id, fm.family_id, fm.patient_user_id, fm.caregiver_user_id, fm.status, f.created_by
  into v_row
  from public.family_members fm
  join public.families f on f.id = fm.family_id
  where fm.id = p_member_id;

  if not found then
    raise exception 'Family member link not found.';
  end if;

  if v_row.created_by <> v_uid then
    raise exception 'Only the family owner can remove members.';
  end if;

  update public.family_members fm
  set status = 'removed',
      approved_by = v_uid,
      approved_at = v_now,
      share_profile = false,
      share_medicines = false,
      share_dose_logs = false,
      share_records = false,
      share_vitals = false,
      share_alerts = false
  where fm.family_id = v_row.family_id
    and (
      (fm.patient_user_id = v_row.patient_user_id and fm.caregiver_user_id = v_row.caregiver_user_id)
      or (fm.patient_user_id = v_row.caregiver_user_id and fm.caregiver_user_id = v_row.patient_user_id)
    );

  return jsonb_build_object(
    'family_id', v_row.family_id,
    'status', 'removed'
  );
end;
$$;

revoke execute on function public.remove_family_member(uuid) from public, anon;
grant execute on function public.remove_family_member(uuid) to authenticated;

-- =====================================================================
-- 5. RLS updates: require fm.status = 'approved' + share_* = true,
--    no is_caregiver() requirement, write policies unchanged
-- =====================================================================

-- 5a. Prevent patients from self-approving or altering status/member_role/approved_* directly
drop policy if exists "family_members_update_by_patient" on public.family_members;
create policy "family_members_update_by_patient"
  on public.family_members for update
  using (auth.uid() = patient_user_id)
  with check (
    auth.uid() = patient_user_id
    and status = (select cur.status from public.family_members cur where cur.id = family_members.id)
    and member_role = (select cur.member_role from public.family_members cur where cur.id = family_members.id)
    and approved_by is not distinct from (select cur.approved_by from public.family_members cur where cur.id = family_members.id)
    and approved_at is not distinct from (select cur.approved_at from public.family_members cur where cur.id = family_members.id)
  );

-- 5b. patient_profiles (no is_caregiver(); requires fm.status = 'approved')
drop policy if exists "patient_profiles_select_own_or_shared" on public.patient_profiles;
create policy "patient_profiles_select_own_or_shared"
  on public.patient_profiles for select
  using (
    auth.uid() = user_id
    or exists (
      select 1 from public.family_members fm
      where fm.patient_user_id = patient_profiles.user_id
        and fm.caregiver_user_id = auth.uid()
        and fm.status = 'approved'
        and (fm.share_profile = true or fm.share_records = true)
    )
    or exists (
      select 1 from public.doctor_share_requests r
      where r.patient_user_id = patient_profiles.user_id
        and r.doctor_user_id = auth.uid()
        and r.status in ('pending', 'accepted')
        and r.expires_at > now()
        and r.share_profile = true
    )
  );

-- 5c. medicines (no is_caregiver(); requires fm.status = 'approved')
drop policy if exists "medicines_select_own_or_shared" on public.medicines;
create policy "medicines_select_own_or_shared"
  on public.medicines for select
  using (
    auth.uid() = patient_user_id
    or exists (
      select 1 from public.family_members fm
      where fm.patient_user_id = medicines.patient_user_id
        and fm.caregiver_user_id = auth.uid()
        and fm.status = 'approved'
        and fm.share_medicines = true
    )
    or exists (
      select 1 from public.doctor_share_requests r
      where r.patient_user_id = medicines.patient_user_id
        and r.doctor_user_id = auth.uid()
        and r.status in ('pending', 'accepted')
        and r.expires_at > now()
        and r.share_medicines = true
    )
  );

-- 5d. dose_logs (no is_caregiver(); requires fm.status = 'approved')
drop policy if exists "dose_logs_select_own_or_shared" on public.dose_logs;
create policy "dose_logs_select_own_or_shared"
  on public.dose_logs for select
  using (
    auth.uid() = patient_user_id
    or exists (
      select 1 from public.family_members fm
      where fm.patient_user_id = dose_logs.patient_user_id
        and fm.caregiver_user_id = auth.uid()
        and fm.status = 'approved'
        and fm.share_dose_logs = true
    )
    or exists (
      select 1 from public.doctor_share_requests r
      where r.patient_user_id = dose_logs.patient_user_id
        and r.doctor_user_id = auth.uid()
        and r.status in ('pending', 'accepted')
        and r.expires_at > now()
        and r.share_dose_logs = true
    )
  );

-- 5e. vitals_logs (from 014; requires fm.status = 'approved')
drop policy if exists "vitals_logs_select_own_or_shared" on public.vitals_logs;
create policy "vitals_logs_select_own_or_shared"
  on public.vitals_logs for select
  using (
    auth.uid() = patient_user_id
    or (
      member_type = 'self'
      and exists (
        select 1
        from public.family_members fm
        where fm.patient_user_id = vitals_logs.patient_user_id
          and fm.caregiver_user_id = auth.uid()
          and fm.status = 'approved'
          and fm.share_vitals = true
      )
    )
  );

-- 5f. medicine_inventory (from 014; requires fm.status = 'approved')
drop policy if exists "medicine_inventory_select_own_or_low_stock_alert" on public.medicine_inventory;
create policy "medicine_inventory_select_own_or_low_stock_alert"
  on public.medicine_inventory for select
  using (
    auth.uid() = patient_user_id
    or (
      quantity_on_hand <= refill_threshold
      and exists (
        select 1
        from public.family_members fm
        where fm.patient_user_id = medicine_inventory.patient_user_id
          and fm.caregiver_user_id = auth.uid()
          and fm.status = 'approved'
          and fm.share_alerts = true
      )
    )
  );

-- 5g. family_alerts (from 014; requires fm.status = 'approved')
drop policy if exists "family_alerts_select_own_or_shared" on public.family_alerts;
create policy "family_alerts_select_own_or_shared"
  on public.family_alerts for select
  using (
    auth.uid() = patient_user_id
    or exists (
      select 1
      from public.family_members fm
      where fm.patient_user_id = family_alerts.patient_user_id
        and fm.caregiver_user_id = auth.uid()
        and fm.status = 'approved'
        and fm.share_alerts = true
    )
  );

-- =====================================================================
-- ROLLBACK (commented out — review before running manually)
-- =====================================================================
-- drop function if exists public.approve_family_member(uuid);
-- drop function if exists public.reject_family_member(uuid);
-- drop function if exists public.remove_family_member(uuid);
--
-- -- Restore pre-017 RLS policies (without fm.status = 'approved' check) from 002 and 014,
-- -- and restore accept_family_invite() from 014_phase8_extras.sql before dropping columns:
-- drop index if exists public.idx_family_members_family_status;
-- alter table public.family_members
--   drop constraint if exists family_members_status_check,
--   drop constraint if exists family_members_member_role_check,
--   drop column if exists status,
--   drop column if exists approved_by,
--   drop column if exists approved_at,
--   drop column if exists member_role;
--
-- alter table public.family_invites
--   drop constraint if exists family_invites_max_uses_check,
--   drop constraint if exists family_invites_use_count_check,
--   drop column if exists max_uses,
--   drop column if exists use_count;
