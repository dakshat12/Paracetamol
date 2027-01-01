-- Paracetamol: Web Push subscriptions, idempotent reminder delivery log, and snooze queue.
-- Supports per-user, per-device push subscriptions with timezone (default Asia/Kolkata)
-- and lock-screen privacy toggle (hide_medicine_names = true by default).

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  device_id text not null,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  timezone text not null default 'Asia/Kolkata',
  hide_medicine_names boolean not null default true,
  enabled boolean not null default true,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint)
);

create index if not exists idx_push_subscriptions_user
  on public.push_subscriptions (user_id);

create index if not exists idx_push_subscriptions_enabled
  on public.push_subscriptions (enabled)
  where enabled = true;

-- Idempotent delivery log: prevents duplicate notifications and survives server restarts.
create table if not exists public.reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  dose_key text not null,
  scheduled_date date not null,
  scheduled_time text not null, -- HH:MM in user's local timezone
  kind text not null check (kind in ('dose', 'snooze')),
  sent_at timestamptz not null default now(),
  unique (user_id, dose_key, scheduled_date, scheduled_time, kind)
);

create index if not exists idx_reminder_deliveries_lookup
  on public.reminder_deliveries (user_id, scheduled_date);

-- Server-side snooze queue so "Snooze 10 min" fires even if the browser tab is closed.
create table if not exists public.dose_snoozes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  dose_id text not null,
  medicine_name text not null,
  time_label text not null default '',
  snooze_until timestamptz not null,
  sent boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_dose_snoozes_due
  on public.dose_snoozes (sent, snooze_until)
  where sent = false;

-- Enable Row Level Security
alter table public.push_subscriptions enable row level security;
alter table public.reminder_deliveries enable row level security;
alter table public.dose_snoozes enable row level security;

-- Users can manage their own push subscriptions
drop policy if exists "push_subscriptions_select_own" on public.push_subscriptions;
create policy "push_subscriptions_select_own"
  on public.push_subscriptions for select
  using (auth.uid() = user_id);

drop policy if exists "push_subscriptions_insert_own" on public.push_subscriptions;
create policy "push_subscriptions_insert_own"
  on public.push_subscriptions for insert
  with check (auth.uid() = user_id);

drop policy if exists "push_subscriptions_update_own" on public.push_subscriptions;
create policy "push_subscriptions_update_own"
  on public.push_subscriptions for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "push_subscriptions_delete_own" on public.push_subscriptions;
create policy "push_subscriptions_delete_own"
  on public.push_subscriptions for delete
  using (auth.uid() = user_id);

-- Users can view their own delivery history and create snoozes
drop policy if exists "reminder_deliveries_select_own" on public.reminder_deliveries;
create policy "reminder_deliveries_select_own"
  on public.reminder_deliveries for select
  using (auth.uid() = user_id);

drop policy if exists "dose_snoozes_select_own" on public.dose_snoozes;
create policy "dose_snoozes_select_own"
  on public.dose_snoozes for select
  using (auth.uid() = user_id);

drop policy if exists "dose_snoozes_insert_own" on public.dose_snoozes;
create policy "dose_snoozes_insert_own"
  on public.dose_snoozes for insert
  with check (auth.uid() = user_id);

drop policy if exists "dose_snoozes_delete_own" on public.dose_snoozes;
create policy "dose_snoozes_delete_own"
  on public.dose_snoozes for delete
  using (auth.uid() = user_id);
