-- Run once in the Supabase SQL editor to speed up chat list/thread loads.

-- Needed for join-approval + the status index below (safe if already present).
alter table public.conversations
  add column if not exists status text;

update public.conversations
set status = 'accepted'
where status is null;

alter table public.conversations
  alter column status set default 'accepted';

alter table public.conversations
  drop constraint if exists conversations_status_check;

alter table public.conversations
  add constraint conversations_status_check
  check (status in ('pending', 'accepted'));

create index if not exists messages_conversation_created_desc_idx
  on public.messages (conversation_id, created_at desc);

create index if not exists conversations_page_status_updated_idx
  on public.conversations (page_id, status, updated_at desc);

-- One round-trip for “latest message per conversation” instead of N queries.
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
