-- Run this in the Supabase SQL editor for a new project.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  name text not null,
  image_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.pages (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  welcome text not null default '',
  image_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.page_access (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (page_id, user_id)
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.pages (id) on delete cascade,
  visitor_name text not null,
  visitor_token text not null unique,
  user_id uuid references public.profiles (id) on delete set null,
  referred_by uuid references public.profiles (id) on delete set null,
  status text not null default 'accepted' check (status in ('pending', 'accepted')),
  admin_read_at timestamptz,
  user_read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.page_blocks (
  page_id uuid not null references public.pages (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (page_id, user_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender text not null check (sender in ('visitor', 'page')),
  body text not null,
  image_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.sessions (
  token text primary key,
  role text not null check (role in ('admin', 'user')),
  account_id uuid references public.profiles (id) on delete cascade,
  expires_at timestamptz not null
);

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

create index if not exists conversations_page_updated_idx
  on public.conversations (page_id, updated_at desc);

create index if not exists conversations_user_updated_idx
  on public.conversations (user_id, updated_at desc);

create index if not exists conversations_referred_by_idx
  on public.conversations (referred_by);

create index if not exists messages_conversation_created_idx
  on public.messages (conversation_id, created_at);

create index if not exists messages_conversation_created_desc_idx
  on public.messages (conversation_id, created_at desc);

create or replace function public.last_messages_for(ids uuid[])
returns setof public.messages
language sql
stable
as $$
  select distinct on (conversation_id) *
  from public.messages
  where conversation_id = any (ids)
  order by conversation_id, created_at desc;
$$;

revoke all on function public.last_messages_for(uuid[]) from public;
grant execute on function public.last_messages_for(uuid[]) to service_role;

create unique index if not exists conversations_page_user_idx
  on public.conversations (page_id, user_id)
  where user_id is not null;

create index if not exists page_access_user_idx
  on public.page_access (user_id);

create index if not exists page_blocks_user_idx
  on public.page_blocks (user_id);

create index if not exists sessions_expires_idx
  on public.sessions (expires_at);

create index if not exists notifications_recipient_updated_idx
  on public.notifications (recipient, updated_at desc);

create index if not exists notifications_unread_conversation_idx
  on public.notifications (conversation_id, kind)
  where read_at is null;

create index if not exists push_subscriptions_recipient_idx
  on public.push_subscriptions (recipient);

alter table public.profiles enable row level security;
alter table public.pages enable row level security;
alter table public.page_access enable row level security;
alter table public.page_blocks enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.sessions enable row level security;
alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_settings enable row level security;

revoke all on table public.profiles from anon, authenticated;
revoke all on table public.pages from anon, authenticated;
revoke all on table public.page_access from anon, authenticated;
revoke all on table public.page_blocks from anon, authenticated;
revoke all on table public.conversations from anon, authenticated;
revoke all on table public.messages from anon, authenticated;
revoke all on table public.sessions from anon, authenticated;
revoke all on table public.notifications from anon, authenticated;
revoke all on table public.push_subscriptions from anon, authenticated;
revoke all on table public.notification_settings from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  true,
  8388608,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do nothing;

update storage.buckets
set file_size_limit = 8388608
where id = 'avatars';

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();
