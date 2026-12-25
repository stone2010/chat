-- =====================================================================
-- Chat · Supabase 一键初始化脚本（并行共存安全版：全部对象使用 chat_ 前缀）
-- 说明：表/函数/触发器均带 chat_ 前缀，即使同一个 Supabase 项目里已有其他聊天项目
--       （例如同名 profiles / messages 表或其他 on_auth_user_created 触发器），
--       也不会互相覆盖或影响，无需删除旧项目数据。
-- 使用方法：Supabase 控制台 -> SQL Editor -> 新建查询 -> 粘贴全部内容并运行 (Run)
-- =====================================================================

create extension if not exists "pgcrypto";

-- 1. 用户资料表
create table if not exists public.chat_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  bio text not null default '',
  avatar_color text not null default '#2E52FF',
  created_at timestamptz not null default now()
);

-- 2. 会话表（group 群聊 / direct 单聊）
create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  type text not null default 'group' check (type in ('group', 'direct')),
  name text,
  direct_key text unique,
  created_at timestamptz not null default now()
);

-- 3. 会话成员表
create table if not exists public.chat_conversation_members (
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

-- 4. 消息表
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists chat_idx_messages_conversation_created
  on public.chat_messages (conversation_id, created_at desc);
create index if not exists chat_idx_members_user on public.chat_conversation_members (user_id);

-- 5. 默认「公共大厅」会话
insert into public.chat_conversations (id, type, name)
values ('10000000-0000-0000-0000-000000000001'::uuid, 'group', '公共大厅')
on conflict (id) do nothing;

-- 6. 防递归的成员检查函数（Security Definer，独立命名避免冲突）
create or replace function public.chat_is_conversation_member(conv_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.chat_conversation_members m
    where m.conversation_id = conv_id and m.user_id = auth.uid()
  );
$$;

-- 7. 新用户注册后自动创建资料并加入公共大厅（独立触发器名，不影响旧项目触发器）
create or replace function public.chat_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  uname text;
  colors text[] := array['#5E7A94', '#7B6C87', '#5B8A72', '#AC7A60', '#7C8170', '#4E808A', '#936C78', '#6E7787'];
  pick_color text;
begin
  uname := coalesce(
    nullif(trim(new.raw_user_meta_data->>'username'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    '用户_' || left(new.id::text, 4)
  );
  pick_color := colors[1 + floor(random() * array_length(colors, 1))::int];

  insert into public.chat_profiles (id, username, avatar_color)
  values (new.id, uname, pick_color)
  on conflict (id) do nothing;

  insert into public.chat_conversations (id, type, name)
  values ('10000000-0000-0000-0000-000000000001'::uuid, 'group', '公共大厅')
  on conflict (id) do nothing;

  insert into public.chat_conversation_members (conversation_id, user_id)
  values ('10000000-0000-0000-0000-000000000001'::uuid, new.id)
  on conflict do nothing;

  return new;
end;
$$;

drop trigger if exists chat_on_auth_user_created on auth.users;
create trigger chat_on_auth_user_created
  after insert on auth.users
  for each row execute function public.chat_handle_new_user();

-- 兼容已存在的用户：补建缺失的资料并加入公共大厅
insert into public.chat_profiles (id, username)
select u.id, coalesce(nullif(split_part(coalesce(u.email, ''), '@', 1), ''), '用户_' || left(u.id::text, 4))
from auth.users u
where not exists (select 1 from public.chat_profiles p where p.id = u.id);

insert into public.chat_conversation_members (conversation_id, user_id)
select '10000000-0000-0000-0000-000000000001'::uuid, p.id
from public.chat_profiles p
on conflict do nothing;

-- 8. 开启单聊会话（自动查找或创建两人会话，并加入双方）
create or replace function public.chat_open_direct_chat(peer_id uuid)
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

  insert into public.chat_conversations (type, name, direct_key)
  values ('direct', null, dkey)
  on conflict (direct_key) do update set name = excluded.name
  returning id into conv_id;

  insert into public.chat_conversation_members (conversation_id, user_id)
  values (conv_id, auth.uid()), (conv_id, peer_id)
  on conflict do nothing;

  return conv_id;
end;
$$;

-- 9. 确保当前用户在公共大厅中（兜底）
create or replace function public.chat_join_lobby()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  lid uuid := '10000000-0000-0000-0000-000000000001'::uuid;
begin
  insert into public.chat_conversation_members (conversation_id, user_id)
  values (lid, auth.uid())
  on conflict do nothing;
  return lid;
end;
$$;

-- 10. 启用行级安全 (RLS)
alter table public.chat_profiles enable row level security;
alter table public.chat_conversations enable row level security;
alter table public.chat_conversation_members enable row level security;
alter table public.chat_messages enable row level security;

drop policy if exists "chat_profiles_select" on public.chat_profiles;
create policy "chat_profiles_select" on public.chat_profiles
  for select using (true);

drop policy if exists "chat_profiles_insert_own" on public.chat_profiles;
create policy "chat_profiles_insert_own" on public.chat_profiles
  for insert with check (auth.uid() = id);

drop policy if exists "chat_profiles_update_own" on public.chat_profiles;
create policy "chat_profiles_update_own" on public.chat_profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists "chat_conversations_select_member" on public.chat_conversations;
create policy "chat_conversations_select_member" on public.chat_conversations
  for select using (public.chat_is_conversation_member(id));

drop policy if exists "chat_members_select" on public.chat_conversation_members;
create policy "chat_members_select" on public.chat_conversation_members
  for select using (
    user_id = auth.uid() or public.chat_is_conversation_member(conversation_id)
  );

drop policy if exists "chat_members_update_own" on public.chat_conversation_members;
create policy "chat_members_update_own" on public.chat_conversation_members
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "chat_members_insert_lobby" on public.chat_conversation_members;
create policy "chat_members_insert_lobby" on public.chat_conversation_members
  for insert with check (
    user_id = auth.uid() and
    conversation_id = '10000000-0000-0000-0000-000000000001'::uuid
  );

drop policy if exists "chat_messages_select" on public.chat_messages;
create policy "chat_messages_select" on public.chat_messages
  for select using (public.chat_is_conversation_member(conversation_id));

drop policy if exists "chat_messages_insert" on public.chat_messages;
create policy "chat_messages_insert" on public.chat_messages
  for insert with check (sender_id = auth.uid() and public.chat_is_conversation_member(conversation_id));

-- 11. 开启 Realtime 实时推送
alter table public.chat_messages replica identity full;
do $$
begin
  alter publication supabase_realtime add table public.chat_messages;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.chat_profiles;
exception when duplicate_object then null;
end $$;
