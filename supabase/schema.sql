-- =====================================================================
-- Chat · Supabase 一键初始化脚本
-- 使用方法：打开 Supabase 控制台 -> SQL Editor -> 新建查询 -> 粘贴全部内容并运行 (Run)
-- 然后到 Authentication -> Providers 开启 Email（可选：开启 Anonymous Sign-ins 支持匿名登录）
-- 提示：如果希望邮箱注册后无需点邮件确认即可直接登录，可在 Authentication -> Sign In / Providers
--       中关闭 "Confirm email"。
-- =====================================================================

create extension if not exists "pgcrypto";

-- 1. 用户资料表
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  bio text not null default '',
  avatar_color text not null default '#2E52FF',
  created_at timestamptz not null default now()
);

-- 2. 会话表（group 群聊 / direct 单聊）
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  type text not null default 'group' check (type in ('group', 'direct')),
  name text,
  direct_key text unique,
  created_at timestamptz not null default now()
);

-- 3. 会话成员表
create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

-- 4. 消息表
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_conversation_created
  on public.messages (conversation_id, created_at desc);
create index if not exists idx_members_user on public.conversation_members (user_id);

-- 5. 默认「公共大厅」会话
insert into public.conversations (id, type, name)
values ('10000000-0000-0000-0000-000000000001'::uuid, 'group', '公共大厅')
on conflict (id) do nothing;

-- 6. 防递归的成员检查函数（Security Definer）
create or replace function public.is_conversation_member(conv_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.conversation_members m
    where m.conversation_id = conv_id and m.user_id = auth.uid()
  );
$$;

-- 7. 新用户注册后自动创建 Profile 并加入公共大厅
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  uname text;
  colors text[] := array['#2E52FF', '#7C3AED', '#059669', '#D97706', '#DB2777', '#0891B2', '#DC2626'];
  pick_color text;
begin
  uname := coalesce(
    nullif(trim(new.raw_user_meta_data->>'username'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    '用户_' || left(new.id::text, 4)
  );
  pick_color := colors[1 + floor(random() * array_length(colors, 1))::int];

  insert into public.profiles (id, username, avatar_color)
  values (new.id, uname, pick_color)
  on conflict (id) do nothing;

  insert into public.conversations (id, type, name)
  values ('10000000-0000-0000-0000-000000000001'::uuid, 'group', '公共大厅')
  on conflict (id) do nothing;

  insert into public.conversation_members (conversation_id, user_id)
  values ('10000000-0000-0000-0000-000000000001'::uuid, new.id)
  on conflict do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 兼容已有用户：补建缺失的 profile，并把所有人加入公共大厅
insert into public.profiles (id, username)
select u.id, coalesce(nullif(split_part(coalesce(u.email, ''), '@', 1), ''), '用户_' || left(u.id::text, 4))
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

insert into public.conversation_members (conversation_id, user_id)
select '10000000-0000-0000-0000-000000000001'::uuid, p.id
from public.profiles p
on conflict do nothing;

-- 8. 开启单聊会话（自动查找或创建两人会话，并加入双方）
create or replace function public.open_direct_chat(peer_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  conv_id uuid;
  dkey text;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if peer_id is null or peer_id = auth.uid() then
    raise exception 'Invalid peer id';
  end if;

  dkey := least(auth.uid()::text, peer_id::text) || ':' || greatest(auth.uid()::text, peer_id::text);

  insert into public.conversations (type, name, direct_key)
  values ('direct', null, dkey)
  on conflict (direct_key) do update set name = excluded.name
  returning id into conv_id;

  insert into public.conversation_members (conversation_id, user_id)
  values (conv_id, auth.uid()), (conv_id, peer_id)
  on conflict do nothing;

  return conv_id;
end;
$$;

-- 9. 确保当前用户在公共大厅中（兜底）
create or replace function public.join_lobby()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  lid uuid := '10000000-0000-0000-0000-000000000001'::uuid;
begin
  insert into public.conversation_members (conversation_id, user_id)
  values (lid, auth.uid())
  on conflict do nothing;
  return lid;
end;
$$;

-- 10. 启用行级安全 (RLS)
alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;

drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select using (true);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "conversations_select_member" on public.conversations;
create policy "conversations_select_member" on public.conversations
  for select using (public.is_conversation_member(id));

drop policy if exists "members_select" on public.conversation_members;
create policy "members_select" on public.conversation_members
  for select using (
    user_id = auth.uid() or public.is_conversation_member(conversation_id)
  );

drop policy if exists "members_update_own" on public.conversation_members;
create policy "members_update_own" on public.conversation_members
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "members_insert_via_rpc_or_lobby" on public.conversation_members;
create policy "members_insert_via_rpc_or_lobby" on public.conversation_members
  for insert with check (
    user_id = auth.uid() and
    conversation_id = '10000000-0000-0000-0000-000000000001'::uuid
  );

drop policy if exists "messages_select" on public.messages;
create policy "messages_select" on public.messages
  for select using (public.is_conversation_member(conversation_id));

drop policy if exists "messages_insert" on public.messages;
create policy "messages_insert" on public.messages
  for insert with check (sender_id = auth.uid() and public.is_conversation_member(conversation_id));

-- 11. 开启 Realtime 实时推送
alter table public.messages replica identity full;
do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.profiles;
exception when duplicate_object then null;
end $$;
