-- Run this once to add in-app, email, and push notifications.
-- recipient is a profile id, or 'admin' for the ADMIN_EMAIL account.

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient text not null,
  kind text not null check (
    kind in ('visitor_message', 'page_message', 'join_request', 'join_accepted')
  ),
  conversation_id uuid references public.conversations (id) on delete cascade,
  title text not null,
  body text not null default '',
  url text not null,
  count integer not null default 1,
  read_at timestamptz,
  emailed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  recipient text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.notification_settings (
  recipient text primary key,
  email_enabled boolean not null default true,
  last_seen_at timestamptz
);

create index if not exists notifications_recipient_updated_idx
  on public.notifications (recipient, updated_at desc);

create index if not exists notifications_unread_conversation_idx
  on public.notifications (conversation_id, kind)
  where read_at is null;

create index if not exists push_subscriptions_recipient_idx
  on public.push_subscriptions (recipient);

alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_settings enable row level security;

revoke all on table public.notifications from anon, authenticated;
revoke all on table public.push_subscriptions from anon, authenticated;
revoke all on table public.notification_settings from anon, authenticated;
