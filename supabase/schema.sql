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
-- =====================================================================
-- Chat v1.3.0 · QQ 核心聊天功能扩展（幂等增量脚本，可与 schema.sql 一起使用）
-- 全部对象均使用 chat_ 前缀，不影响同一数据库中的其他项目。
-- =====================================================================

-- 1. 个人自定义头像
alter table public.chat_profiles add column if not exists avatar_url text;

-- 2. 好友备注（仅本人可见/可编辑）
create table if not exists public.chat_contact_remarks (
  owner_id uuid not null references auth.users(id) on delete cascade,
  peer_id uuid not null references auth.users(id) on delete cascade,
  remark text not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id, peer_id)
);
alter table public.chat_contact_remarks enable row level security;
drop policy if exists "chat_remarks_select_own" on public.chat_contact_remarks;
create policy "chat_remarks_select_own" on public.chat_contact_remarks for select using (owner_id = auth.uid());
drop policy if exists "chat_remarks_insert_own" on public.chat_contact_remarks;
create policy "chat_remarks_insert_own" on public.chat_contact_remarks for insert with check (owner_id = auth.uid());
drop policy if exists "chat_remarks_update_own" on public.chat_contact_remarks;
create policy "chat_remarks_update_own" on public.chat_contact_remarks for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "chat_remarks_delete_own" on public.chat_contact_remarks;
create policy "chat_remarks_delete_own" on public.chat_contact_remarks for delete using (owner_id = auth.uid());

-- 3. 好友申请（status = 'accepted' 的记录同时代表双向好友关系）
create table if not exists public.chat_friend_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  addressee_id uuid not null references auth.users(id) on delete cascade,
  verify_msg text not null default '',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  created_at timestamptz not null default now(),
  handled_at timestamptz
);
create unique index if not exists chat_idx_friend_pending_pair
  on public.chat_friend_requests (least(requester_id::text, addressee_id::text), greatest(requester_id::text, addressee_id::text))
  where status = 'pending';
create index if not exists chat_idx_friend_req_addressee on public.chat_friend_requests (addressee_id, status);

alter table public.chat_friend_requests enable row level security;
drop policy if exists "chat_friend_req_select" on public.chat_friend_requests;
create policy "chat_friend_req_select" on public.chat_friend_requests for select
  using (requester_id = auth.uid() or addressee_id = auth.uid());
drop policy if exists "chat_friend_req_insert" on public.chat_friend_requests;
create policy "chat_friend_req_insert" on public.chat_friend_requests for insert
  with check (requester_id = auth.uid() and addressee_id <> auth.uid());
drop policy if exists "chat_friend_req_update" on public.chat_friend_requests;
create policy "chat_friend_req_update" on public.chat_friend_requests for update
  using (addressee_id = auth.uid()) with check (addressee_id = auth.uid());
drop policy if exists "chat_friend_req_delete" on public.chat_friend_requests;
create policy "chat_friend_req_delete" on public.chat_friend_requests for delete
  using (requester_id = auth.uid() or addressee_id = auth.uid());

create or replace function public.chat_respond_friend_request(req_id uuid, accept boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  update public.chat_friend_requests
     set status = case when accept then 'accepted' else 'rejected' end,
         handled_at = now()
   where id = req_id and addressee_id = auth.uid() and status = 'pending';
  if not found then
    raise exception '申请不存在或已处理';
  end if;
end;
$$;

-- 4. 消息表情回应（每人每条消息一个回应，重复点切换或取消）
create table if not exists public.chat_message_reactions (
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  emoji text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
alter table public.chat_message_reactions enable row level security;
drop policy if exists "chat_reactions_select" on public.chat_message_reactions;
create policy "chat_reactions_select" on public.chat_message_reactions for select
  using (exists (select 1 from public.chat_messages m where m.id = message_id and public.chat_is_conversation_member(m.conversation_id)));
drop policy if exists "chat_reactions_insert" on public.chat_message_reactions;
create policy "chat_reactions_insert" on public.chat_message_reactions for insert
  with check (user_id = auth.uid() and exists (select 1 from public.chat_messages m where m.id = message_id and public.chat_is_conversation_member(m.conversation_id)));
drop policy if exists "chat_reactions_update" on public.chat_message_reactions;
create policy "chat_reactions_update" on public.chat_message_reactions for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "chat_reactions_delete" on public.chat_message_reactions;
create policy "chat_reactions_delete" on public.chat_message_reactions for delete
  using (user_id = auth.uid());

-- 5. 群聊资料 / 会话个人设置扩展
alter table public.chat_conversations add column if not exists owner_id uuid references auth.users(id) on delete set null;
alter table public.chat_conversations add column if not exists announcement text not null default '';

alter table public.chat_conversation_members add column if not exists pinned boolean not null default false;
alter table public.chat_conversation_members add column if not exists muted boolean not null default false;
alter table public.chat_conversation_members add column if not exists cleared_at timestamptz;

-- 6. 消息类型 / 附件 / 引用 / 撤回扩展
alter table public.chat_messages add column if not exists msg_type text not null default 'text';
do $$
begin
  alter table public.chat_messages add constraint chat_messages_msg_type_check check (msg_type in ('text', 'image', 'file'));
exception when duplicate_object then null;
end $$;
alter table public.chat_messages add column if not exists attachment_url text;
alter table public.chat_messages add column if not exists attachment_name text;
alter table public.chat_messages add column if not exists attachment_size bigint;
alter table public.chat_messages add column if not exists reply_to_id uuid references public.chat_messages(id) on delete set null;
alter table public.chat_messages add column if not exists recalled boolean not null default false;
create index if not exists chat_idx_messages_reply_to on public.chat_messages (reply_to_id);

-- 撤回消息：本人 + 2 分钟内，置为撤回态并清空内容
create or replace function public.chat_recall_message(msg_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.chat_messages%rowtype;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  select * into m from public.chat_messages where id = msg_id;
  if not found then raise exception '消息不存在'; end if;
  if m.sender_id <> auth.uid() then raise exception '只能撤回自己的消息'; end if;
  if m.recalled then return; end if;
  if m.created_at < now() - interval '2 minutes' then
    raise exception '超过 2 分钟的消息无法撤回';
  end if;
  update public.chat_messages
     set recalled = true, content = '', attachment_url = null
   where id = msg_id;
end;
$$;

-- 7. 群聊管理 RPC（创建群、邀请成员、改群名/公告、退群/解散）
create or replace function public.chat_create_group(group_name text, member_ids uuid[] default '{}')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  cid uuid;
  uname text;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  uname := left(trim(coalesce(group_name, '')), 40);
  if uname = '' then uname := '新建群聊'; end if;
  insert into public.chat_conversations (type, name, owner_id)
  values ('group', uname, auth.uid())
  returning id into cid;

  insert into public.chat_conversation_members (conversation_id, user_id)
  values (cid, auth.uid())
  on conflict do nothing;

  if member_ids is not null and array_length(member_ids, 1) is not null then
    insert into public.chat_conversation_members (conversation_id, user_id)
    select cid, u.id from auth.users u
    where u.id = any(member_ids) and u.id <> auth.uid()
    on conflict do nothing;
  end if;
  return cid;
end;
$$;

create or replace function public.chat_invite_group_members(conv_id uuid, member_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if not exists (
    select 1 from public.chat_conversations c
    where c.id = conv_id and c.type = 'group'
  ) then
    raise exception '群聊不存在';
  end if;
  if not public.chat_is_conversation_member(conv_id) then
    raise exception '只有群成员才能邀请好友';
  end if;
  if member_ids is not null and array_length(member_ids, 1) is not null then
    insert into public.chat_conversation_members (conversation_id, user_id)
    select conv_id, u.id from auth.users u
    where u.id = any(member_ids)
    on conflict do nothing;
  end if;
end;
$$;

create or replace function public.chat_update_group(conv_id uuid, new_name text default null, new_announcement text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  update public.chat_conversations
     set name = case when new_name is not null and trim(new_name) <> '' then left(trim(new_name), 40) else name end,
         announcement = coalesce(new_announcement, announcement)
   where id = conv_id
     and type = 'group'
     and id <> '10000000-0000-0000-0000-000000000001'::uuid
     and owner_id = auth.uid();
  if not found then
    raise exception '只有群主可以修改群名称和群公告';
  end if;
end;
$$;

create or replace function public.chat_leave_group(conv_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  own_id uuid;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  select owner_id into own_id from public.chat_conversations
   where id = conv_id and type = 'group' and id <> '10000000-0000-0000-0000-000000000001'::uuid;
  if not found then
    raise exception '该会话不可退出';
  end if;
  if own_id is not null and own_id = auth.uid() then
    delete from public.chat_conversations where id = conv_id;
  else
    delete from public.chat_conversation_members where conversation_id = conv_id and user_id = auth.uid();
  end if;
end;
$$;

-- 8. Realtime 推送范围扩展
alter table public.chat_conversations replica identity full;
alter table public.chat_friend_requests replica identity full;
alter table public.chat_message_reactions replica identity full;

do $$
begin
  alter publication supabase_realtime add table public.chat_friend_requests;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.chat_message_reactions;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.chat_conversations;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.chat_conversation_members;
exception when duplicate_object then null;
end $$;

-- 9. Supabase Storage：聊天图片/文件与个人头像（公开读取，登录用户可上传）
insert into storage.buckets (id, name, public)
values ('chat-uploads', 'chat-uploads', true)
on conflict (id) do update set public = true;

drop policy if exists "chat_uploads_public_read" on storage.objects;
create policy "chat_uploads_public_read" on storage.objects
  for select using (bucket_id = 'chat-uploads');

drop policy if exists "chat_uploads_auth_insert" on storage.objects;
create policy "chat_uploads_auth_insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'chat-uploads');

drop policy if exists "chat_uploads_owner_update" on storage.objects;
create policy "chat_uploads_owner_update" on storage.objects
  for update to authenticated using (bucket_id = 'chat-uploads' and owner = auth.uid());

drop policy if exists "chat_uploads_owner_delete" on storage.objects;
create policy "chat_uploads_owner_delete" on storage.objects
  for delete to authenticated using (bucket_id = 'chat-uploads' and owner = auth.uid());

-- 服务端时钟清除会话（避免客户端时钟与服务器消息时间偏差）

create or replace function public.chat_clear_conversation(conv_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.chat_conversation_members
     set cleared_at = now(), last_read_at = now()
   where conversation_id = conv_id and user_id = auth.uid();
end;
$$;
revoke all on function public.chat_clear_conversation(uuid) from public;
grant execute on function public.chat_clear_conversation(uuid) to authenticated;



-- 轻量会话列表同步：服务端聚合元数据、最后一条预览与未读数，避免拉取上千条完整消息
create or replace function public.chat_sync_conversations()
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  return coalesce((
    select jsonb_agg(obj)
    from (
      select jsonb_build_object(
        'id', c.id,
        'type', c.type,
        'name', c.name,
        'created_at', c.created_at,
        'owner_id', c.owner_id,
        'announcement', coalesce(c.announcement, ''),
        'last_read_at', m.last_read_at,
        'pinned', coalesce(m.pinned, false),
        'muted', coalesce(m.muted, false),
        'cleared_at', m.cleared_at,
        'peer_id', case when c.type = 'direct' then (
            select x.user_id from public.chat_conversation_members x
            where x.conversation_id = c.id and x.user_id <> uid limit 1
          ) else null end,
        'member_count', case when c.type = 'group' then (
            select count(*)::int from public.chat_conversation_members x
            where x.conversation_id = c.id
          ) else 0 end,
        'unread_count', (
            select count(*)::int from public.chat_messages um
            where um.conversation_id = c.id
              and um.sender_id <> uid
              and um.recalled = false
              and um.created_at > greatest(coalesce(m.last_read_at, '-infinity'::timestamptz), coalesce(m.cleared_at, '-infinity'::timestamptz))
        ),
        'last_message', case when lm.id is null then null else jsonb_build_object(
            'content', case when lm.recalled then '' else left(lm.content, 120) end,
            'sender_id', lm.sender_id,
            'created_at', lm.created_at,
            'recalled', lm.recalled,
            'msg_type', coalesce(lm.msg_type, 'text'),
            'attachment_name', lm.attachment_name
          ) end
      ) as obj
      from public.chat_conversation_members m
      join public.chat_conversations c on c.id = m.conversation_id
      left join lateral (
        select lm0.id, lm0.content, lm0.sender_id, lm0.created_at, lm0.msg_type, lm0.attachment_name, lm0.recalled
        from public.chat_messages lm0
        where lm0.conversation_id = c.id
          and lm0.created_at > coalesce(m.cleared_at, '-infinity'::timestamptz)
        order by lm0.created_at desc
        limit 1
      ) lm on true
      where m.user_id = uid
        and not (m.cleared_at is not null and lm.id is null and c.id <> '10000000-0000-0000-0000-000000000001'::uuid)
    ) t
  ), '[]'::jsonb);
end;
$fn$;
revoke all on function public.chat_sync_conversations() from public;
grant execute on function public.chat_sync_conversations() to authenticated;



-- =====================================================================
-- Chat v1.3.1 · 全量评审后的修复与轻量化增量脚本（幂等）
-- 1) 群成员入群时间水位 joined_at：新成员默认不可读入群前历史（QQ 默认行为）
-- 2) 私聊/群聊已清除会话水位 cleared_at 下沉到数据库 RLS：删除会话后任何 API/搜索均不可再读旧记录
-- 3) 服务端时钟已读 RPC、隐私安全搜索 RPC、群主移除群成员 RPC
-- 4) Storage 仅允许写入本人目录前缀 + 服务端 50MB 文件大小上限
-- =====================================================================

-- 1. joined_at：存量成员回填极早时间，保证现有真实用户与群历史完全不受影响；新入群行默认 now()
alter table public.chat_conversation_members add column if not exists joined_at timestamptz;
update public.chat_conversation_members set joined_at = '1970-01-01 00:00:00+00'::timestamptz where joined_at is null;
alter table public.chat_conversation_members alter column joined_at set default now();
alter table public.chat_conversation_members alter column joined_at set not null;

-- 防递归的读取权限检查函数（同时约束入群水位 joined_at 与本人清除水位 cleared_at）
create or replace function public.chat_can_read_message(conv_id uuid, msg_created_at timestamptz)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.chat_conversation_members m
    where m.conversation_id = conv_id
      and m.user_id = auth.uid()
      and msg_created_at > coalesce(m.cleared_at, '-infinity'::timestamptz)
      and msg_created_at >= coalesce(m.joined_at, '-infinity'::timestamptz)
  );
$$;
revoke all on function public.chat_can_read_message(uuid, timestamptz) from public;
grant execute on function public.chat_can_read_message(uuid, timestamptz) to authenticated;

drop policy if exists "chat_messages_select" on public.chat_messages;
create policy "chat_messages_select" on public.chat_messages
  for select using (public.chat_can_read_message(conversation_id, created_at));

-- 2. 轻量会话列表同步（加入 joined_at 水位，避免新成员预览/未读数泄露入群前消息）
create or replace function public.chat_sync_conversations()
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  return coalesce((
    select jsonb_agg(obj)
    from (
      select jsonb_build_object(
        'id', c.id,
        'type', c.type,
        'name', c.name,
        'created_at', c.created_at,
        'owner_id', c.owner_id,
        'announcement', coalesce(c.announcement, ''),
        'last_read_at', m.last_read_at,
        'pinned', coalesce(m.pinned, false),
        'muted', coalesce(m.muted, false),
        'cleared_at', m.cleared_at,
        'peer_id', case when c.type = 'direct' then (
            select x.user_id from public.chat_conversation_members x
            where x.conversation_id = c.id and x.user_id <> uid limit 1
          ) else null end,
        'member_count', case when c.type = 'group' then (
            select count(*)::int from public.chat_conversation_members x
            where x.conversation_id = c.id
          ) else 0 end,
        'unread_count', (
            select count(*)::int from public.chat_messages um
            where um.conversation_id = c.id
              and um.sender_id <> uid
              and um.recalled = false
              and um.created_at > greatest(coalesce(m.last_read_at, '-infinity'::timestamptz), coalesce(m.cleared_at, '-infinity'::timestamptz))
              and um.created_at >= coalesce(m.joined_at, '-infinity'::timestamptz)
        ),
        'last_message', case when lm.id is null then null else jsonb_build_object(
            'content', case when lm.recalled then '' else left(lm.content, 120) end,
            'sender_id', lm.sender_id,
            'created_at', lm.created_at,
            'recalled', lm.recalled,
            'msg_type', coalesce(lm.msg_type, 'text'),
            'attachment_name', lm.attachment_name
          ) end
      ) as obj
      from public.chat_conversation_members m
      join public.chat_conversations c on c.id = m.conversation_id
      left join lateral (
        select lm0.id, lm0.content, lm0.sender_id, lm0.created_at, lm0.msg_type, lm0.attachment_name, lm0.recalled
        from public.chat_messages lm0
        where lm0.conversation_id = c.id
          and lm0.created_at > coalesce(m.cleared_at, '-infinity'::timestamptz)
          and lm0.created_at >= coalesce(m.joined_at, '-infinity'::timestamptz)
        order by lm0.created_at desc
        limit 1
      ) lm on true
      where m.user_id = uid
        and not (m.cleared_at is not null and lm.id is null and c.id <> '10000000-0000-0000-0000-000000000001'::uuid)
    ) t
  ), '[]'::jsonb);
end;
$fn$;
revoke all on function public.chat_sync_conversations() from public;
grant execute on function public.chat_sync_conversations() to authenticated;

-- 3. 服务端时钟标记已读（单调递增，不受客户端时钟快慢影响）
create or replace function public.chat_mark_read(conv_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  update public.chat_conversation_members
     set last_read_at = greatest(coalesce(last_read_at, '-infinity'::timestamptz), now())
   where conversation_id = conv_id and user_id = auth.uid();
end;
$$;
revoke all on function public.chat_mark_read(uuid) from public;
grant execute on function public.chat_mark_read(uuid) to authenticated;

-- 4. 轻量隐私安全全局搜索（限定本人会话 + cleared_at/joined_at 水位 + 非撤回文本 + 子串精确匹配 + 紧凑 JSON）
create or replace function public.chat_search_messages(search_q text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  uid uuid := auth.uid();
  q text := lower(trim(coalesce(search_q, '')));
begin
  if uid is null then raise exception 'Not authenticated'; end if;
  if q = '' or char_length(q) < 1 then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id,
      'conversation_id', s.conversation_id,
      'sender_id', s.sender_id,
      'content', left(s.content, 200),
      'created_at', s.created_at,
      'msg_type', s.msg_type
    ) order by s.created_at desc)
    from (
      select m.id, m.conversation_id, m.sender_id, m.content, m.created_at, m.msg_type
      from public.chat_messages m
      join public.chat_conversation_members cm
        on cm.conversation_id = m.conversation_id and cm.user_id = uid
      where m.recalled = false
        and coalesce(m.msg_type, 'text') = 'text'
        and m.created_at > coalesce(cm.cleared_at, '-infinity'::timestamptz)
        and m.created_at >= coalesce(cm.joined_at, '-infinity'::timestamptz)
        and position(q in lower(m.content)) > 0
      order by m.created_at desc
      limit 30
    ) s
  ), '[]'::jsonb);
end;
$fn$;
revoke all on function public.chat_search_messages(text) from public;
grant execute on function public.chat_search_messages(text) to authenticated;

-- 5. 群主移除群成员（不可对公共大厅/私聊使用，不可移除自己或群主）
create or replace function public.chat_remove_group_member(conv_id uuid, target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if target_user_id = auth.uid() then raise exception '请使用退出群聊功能'; end if;
  if not exists (
    select 1 from public.chat_conversations c
    where c.id = conv_id
      and c.type = 'group'
      and c.id <> '10000000-0000-0000-0000-000000000001'::uuid
      and c.owner_id = auth.uid()
  ) then
    raise exception '只有群主可以移除群成员';
  end if;
  delete from public.chat_conversation_members
   where conversation_id = conv_id and user_id = target_user_id;
end;
$$;
revoke all on function public.chat_remove_group_member(uuid, uuid) from public;
grant execute on function public.chat_remove_group_member(uuid, uuid) to authenticated;

-- 6. Storage 路径隔离与服务端文件大小上限（50MB）
drop policy if exists "chat_uploads_auth_insert" on storage.objects;
create policy "chat_uploads_auth_insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'chat-uploads'
    and name like (auth.uid()::text || '/%')
  );

drop policy if exists "chat_uploads_owner_update" on storage.objects;
create policy "chat_uploads_owner_update" on storage.objects
  for update to authenticated using (
    bucket_id = 'chat-uploads' and owner = auth.uid() and name like (auth.uid()::text || '/%')
  ) with check (
    bucket_id = 'chat-uploads' and owner = auth.uid() and name like (auth.uid()::text || '/%')
  );

update storage.buckets set file_size_limit = 52428800 where id = 'chat-uploads';

-- ============================================================
-- v1.4.0 additions (migration-v1.4.0.sql)
-- ============================================================
-- Chat v1.4.0 migration: verified email flag, GitHub binding snapshot, contacts match & invite link RPCs.
-- Idempotent. Only touches chat_* tables/functions and auth.users -> chat_profiles sync trigger.

alter table public.chat_profiles
  add column if not exists email_verified boolean not null default false,
  add column if not exists github_id bigint,
  add column if not exists github_login text,
  add column if not exists github_data jsonb,
  add column if not exists github_bound_at timestamptz;

create unique index if not exists chat_profiles_github_id_uniq
  on public.chat_profiles (github_id)
  where github_id is not null;

create index if not exists chat_profiles_github_login_idx
  on public.chat_profiles (lower(github_login))
  where github_login is not null;

-- Backfill verified emails for already-confirmed users
update public.chat_profiles p
   set email_verified = true
  from auth.users u
 where p.id = u.id
   and u.email_confirmed_at is not null
   and p.email_verified = false;

-- Keep chat_profiles.email_verified synced with auth.users.email_confirmed_at
create or replace function public.chat_sync_email_verified()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.chat_profiles
     set email_verified = (new.email_confirmed_at is not null)
   where id = new.id;
  return new;
end;
$$;

drop trigger if exists chat_on_auth_email_verified on auth.users;
create trigger chat_on_auth_email_verified
  after insert or update of email_confirmed_at on auth.users
  for each row execute function public.chat_sync_email_verified();

-- Make sure a profile row created after auth.users insert also gets correct flag
create or replace function public.chat_set_profile_email_verified()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from auth.users u where u.id = new.id and u.email_confirmed_at is not null) then
    new.email_verified := true;
  end if;
  return new;
end;
$$;

drop trigger if exists chat_profiles_set_email_verified on public.chat_profiles;
create trigger chat_profiles_set_email_verified
  before insert on public.chat_profiles
  for each row execute function public.chat_set_profile_email_verified();

-- Prevent client (authenticated role via PostgREST) from forging GitHub binding or email_verified.
-- Only Edge Function / SQL service_role (role claim = 'service_role') or postgres superuser can change them.
create or replace function public.chat_guard_profile_system_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  jwt_role text := '';
  claims text := current_setting('request.jwt.claims', true);
begin
  if claims is not null and claims <> '' then
    begin
      jwt_role := coalesce((claims::jsonb) ->> 'role', '');
    exception when others then
      jwt_role := '';
    end;
  end if;

  if jwt_role = 'authenticated' then
    new.github_id := old.github_id;
    new.github_login := old.github_login;
    new.github_data := old.github_data;
    new.github_bound_at := old.github_bound_at;
    new.email_verified := old.email_verified;
  end if;
  return new;
end;
$$;

drop trigger if exists chat_profiles_guard_system_fields on public.chat_profiles;
create trigger chat_profiles_guard_system_fields
  before update on public.chat_profiles
  for each row execute function public.chat_guard_profile_system_fields();

-- Lightweight RPC: match email address book against registered + email-verified Chat users.
-- Input: array of email strings (max 500 processed). Output: compact jsonb array of matched users.
create or replace function public.chat_match_contacts(emails text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  cleaned text[];
  result jsonb;
begin
  if me is null then
    raise exception 'Not authenticated';
  end if;

  select array_agg(distinct lower(trim(e))) into cleaned
    from unnest(coalesce(emails[1:500], '{}'::text[])) as e
   where trim(coalesce(e, '')) ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$';

  if cleaned is null or array_length(cleaned, 1) is null then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.username), '[]'::jsonb)
    into result
    from (
      select
        lower(u.email) as email,
        p.id,
        p.username,
        p.avatar_url,
        p.avatar_color,
        exists (
          select 1 from public.chat_friend_requests f
          where f.status = 'accepted'
            and ((f.requester_id = me and f.addressee_id = p.id)
              or (f.requester_id = p.id and f.addressee_id = me))
        ) as is_friend
      from auth.users u
      join public.chat_profiles p on p.id = u.id
      where lower(u.email) = any(cleaned)
        and u.email_confirmed_at is not null
        and u.email is not null
        and u.id <> me
    ) t;

  return result;
end;
$$;

revoke all on function public.chat_match_contacts(text[]) from public, anon;
grant execute on function public.chat_match_contacts(text[]) to authenticated;

-- RPC: apply personal invite link (?invite=<uid>) -> sends or auto-accepts friend request.
create or replace function public.chat_apply_invite(inviter_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  reverse_id uuid;
  already_pending boolean;
begin
  if me is null then
    raise exception 'Not authenticated';
  end if;
  if inviter_uid is null or inviter_uid = me then
    return jsonb_build_object('status', 'self');
  end if;
  if not exists (select 1 from public.chat_profiles where id = inviter_uid) then
    return jsonb_build_object('status', 'not_found');
  end if;

  if exists (
    select 1 from public.chat_friend_requests
     where status = 'accepted'
       and ((requester_id = me and addressee_id = inviter_uid)
         or (requester_id = inviter_uid and addressee_id = me))
  ) then
    return jsonb_build_object('status', 'already_friend');
  end if;

  -- If inviter already has a pending request to me, auto-accept it so we become friends immediately
  select id into reverse_id
    from public.chat_friend_requests
   where requester_id = inviter_uid and addressee_id = me and status = 'pending'
   limit 1;

  if reverse_id is not null then
    update public.chat_friend_requests
       set status = 'accepted', handled_at = now()
     where id = reverse_id;
    return jsonb_build_object('status', 'auto_accepted');
  end if;

  select exists (
    select 1 from public.chat_friend_requests
     where requester_id = me and addressee_id = inviter_uid and status = 'pending'
  ) into already_pending;

  if already_pending then
    return jsonb_build_object('status', 'already_sent');
  end if;

  -- Clean old rejected records so re-adding never piles up duplicates
  delete from public.chat_friend_requests
   where status = 'rejected'
     and ((requester_id = me and addressee_id = inviter_uid)
       or (requester_id = inviter_uid and addressee_id = me));

  insert into public.chat_friend_requests (requester_id, addressee_id, verify_msg)
  values (me, inviter_uid, '通过好友邀请链接添加');

  return jsonb_build_object('status', 'sent');
exception when unique_violation then
  return jsonb_build_object('status', 'already_sent');
end;
$$;

revoke all on function public.chat_apply_invite(uuid) from public, anon;
grant execute on function public.chat_apply_invite(uuid) to authenticated;

-- =====================================================================
-- v1.6.0 桌面机器人（赛博太白 / 小智）轻量接入，见 migration-v1.6.0.sql
-- =====================================================================
-- =====================================================================
-- Chat v1.6.0 · 桌面机器人（赛博太白 / 小智 2.0.1）轻量接入
-- 设计红线：少字段、短文本、限量/分页、无富媒体依赖、全部 chat_ 前缀
-- 旧的 public.profiles / public.messages 与 xiaozhi-* / device-pair 等
-- Edge Function 一律不动。
-- 运行方式：Supabase 控制台 -> SQL Editor -> 新建查询 -> 粘贴全部并 Run
-- =====================================================================

create extension if not exists "pgcrypto";

-- 1. 设备绑定表：一个 Chat 用户可绑定多台机器人，token 只存 SHA-256 哈希
create table if not exists public.chat_devices (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  label text not null default '桌面机器人',
  pair_code text not null unique,
  token_hash text not null unique,
  status text not null default 'active' check (status in ('active', 'revoked')),
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists chat_idx_devices_owner on public.chat_devices (owner_id, created_at desc);

alter table public.chat_devices enable row level security;

drop policy if exists "chat_devices_owner_select" on public.chat_devices;
create policy "chat_devices_owner_select" on public.chat_devices
  for select to authenticated using (owner_id = auth.uid());

drop policy if exists "chat_devices_owner_delete" on public.chat_devices;
create policy "chat_devices_owner_delete" on public.chat_devices
  for delete to authenticated using (owner_id = auth.uid());

-- 2. 创建设备绑定（仅返回一次明文 token，数据库仅存哈希）
create or replace function public.chat_device_create(p_label text default '桌面机器人')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_token text;
  v_code text;
  v_id uuid;
  v_label text := left(coalesce(nullif(trim(p_label), ''), '桌面机器人'), 40);
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  loop
    v_code := lpad(floor(random() * 1000000)::text, 6, '0');
    exit when not exists (select 1 from public.chat_devices where pair_code = v_code);
  end loop;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.chat_devices (owner_id, label, pair_code, token_hash)
  values (v_uid, v_label, v_code, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'))
  returning id into v_id;
  return jsonb_build_object(
    'id', v_id, 'label', v_label, 'pair_code', v_code,
    'token', v_token, 'created_at', now()
  );
end;
$$;

-- 3. 列出我的设备（不含 token / 哈希）
create or replace function public.chat_device_list()
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'label', label, 'status', status,
    'last_seen_at', last_seen_at, 'created_at', created_at
  ) order by created_at desc), '[]'::jsonb)
  from public.chat_devices where owner_id = auth.uid();
$$;

-- 4. 撤销设备绑定
create or replace function public.chat_device_revoke(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_count int;
begin
  update public.chat_devices set status = 'revoked', pair_code = 'R' || replace(gen_random_uuid()::text, '-', '')
  where id = p_id and owner_id = auth.uid();
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- 5. 纯 SQL 轻量设备桥（无需 Edge Function，直接 POST /rest/v1/rpc/chat_device_bridge）
--    鉴权：p_token 明文传入，内部校验 SHA-256 哈希与 active 状态；以绑定用户身份限量读写。
--    动作：status / conversations / messages / send / mark_read / recall
create or replace function public.chat_device_bridge(
  p_token text,
  p_action text default 'status',
  p_args jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dev public.chat_devices%rowtype;
  v_owner uuid;
  v_conv_id uuid;
  v_conv_name text;
  v_target text;
  v_text text;
  v_limit int;
  v_ids uuid[];
  v_msg_id uuid;
  v_hint text;
  v_marked int;
begin
  if p_token is null or length(trim(p_token)) < 16 then
    return jsonb_build_object('ok', false, 'error', '缺少设备 Token');
  end if;
  select * into v_dev from public.chat_devices
    where token_hash = encode(sha256(convert_to(trim(p_token), 'UTF8')), 'hex') and status = 'active'
    limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', '设备未绑定或已撤销');
  end if;
  v_owner := v_dev.owner_id;
  update public.chat_devices set last_seen_at = now() where id = v_dev.id;

  select coalesce(array_agg(conversation_id), '{}'::uuid[]) into v_ids
    from public.chat_conversation_members where user_id = v_owner;

  if p_action = 'status' then
    return jsonb_build_object(
      'ok', true, 'label', v_dev.label, 'conversations', coalesce(array_length(v_ids, 1), 0),
      'unread', (
        select count(*) from public.chat_messages m
        join public.chat_conversation_members cm
          on cm.conversation_id = m.conversation_id and cm.user_id = v_owner
        where m.conversation_id = any(v_ids)
          and m.sender_id <> v_owner and m.recalled = false
          and not coalesce(cm.muted, false)
          and (cm.cleared_at is null or m.created_at > cm.cleared_at)
          and m.created_at > coalesce(cm.last_read_at, '1970-01-01'::timestamptz)
      )
    );
  end if;

  if p_action = 'conversations' then
    return jsonb_build_object('ok', true, 'conversations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'name', coalesce(c.name, case when c.type = 'group' then '群聊' else '私聊' end),
        'type', c.type,
        'preview', left(coalesce((
          select m.content from public.chat_messages m
          where m.conversation_id = c.id and m.recalled = false
          order by m.created_at desc limit 1
        ), ''), 60)
      ) order by c.created_at desc)
      from public.chat_conversations c where c.id = any(v_ids) limit 12
    ), '[]'::jsonb));
  end if;

  -- 标记已读：不带 conversation 时标记设备持有人全部会话；带 conversation 时落到下方精确解析
  if p_action = 'mark_read' then
    v_hint := nullif(btrim(coalesce(p_args->>'conversation', p_args->>'conversation_id', '')), '');
    if v_hint is null then
      update public.chat_conversation_members
         set last_read_at = greatest(coalesce(last_read_at, '-infinity'::timestamptz), now())
       where user_id = v_owner and conversation_id = any(v_ids);
      get diagnostics v_marked = row_count;
      return jsonb_build_object('ok', true, 'marked', v_marked, 'scope', 'all');
    end if;
  end if;

  -- 撤回：仅本人 5 分钟内发出的未撤回消息；可指定 message_id 或 conversation，缺省全会话最近一条
  if p_action = 'recall' then
    v_hint := nullif(btrim(coalesce(p_args->>'message_id', '')), '');
    if v_hint is not null then
      update public.chat_messages
         set recalled = true, content = '', attachment_url = null
       where id::text = v_hint and conversation_id = any(v_ids)
         and sender_id = v_owner and recalled = false
         and created_at >= now() - interval '5 minutes'
      returning id into v_msg_id;
      if v_msg_id is null then
        return jsonb_build_object('ok', false, 'error', '找不到可撤回的消息（仅可撤回本人 5 分钟内发出的消息）');
      end if;
      return jsonb_build_object('ok', true, 'message_id', v_msg_id, 'recalled', true);
    end if;
    v_hint := nullif(btrim(coalesce(p_args->>'conversation', p_args->>'conversation_id', '')), '');
    if v_hint is not null then
      select c.id into v_conv_id
        from public.chat_conversations c
       where c.id = any(v_ids)
         and (c.id::text = v_hint or lower(coalesce(c.name, '')) like '%' || lower(v_hint) || '%')
       order by (c.id::text = v_hint) desc, (lower(coalesce(c.name, '')) = lower(v_hint)) desc
       limit 1;
      if v_conv_id is null then
        return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
      end if;
      update public.chat_messages
         set recalled = true, content = '', attachment_url = null
       where id = (
         select m.id from public.chat_messages m
          where m.conversation_id = v_conv_id and m.sender_id = v_owner and m.recalled = false
            and m.created_at >= now() - interval '5 minutes'
          order by m.created_at desc limit 1
       )
      returning id into v_msg_id;
    else
      update public.chat_messages
         set recalled = true, content = '', attachment_url = null
       where id = (
         select m.id from public.chat_messages m
          where m.conversation_id = any(v_ids) and m.sender_id = v_owner and m.recalled = false
            and m.created_at >= now() - interval '5 minutes'
          order by m.created_at desc limit 1
       )
      returning id into v_msg_id;
    end if;
    if v_msg_id is null then
      return jsonb_build_object('ok', false, 'error', '没有 5 分钟内可撤回的消息');
    end if;
    return jsonb_build_object('ok', true, 'message_id', v_msg_id, 'recalled', true);
  end if;

  -- 解析会话目标（名称或 ID，缺省公共大厅）
  v_target := nullif(btrim(coalesce(p_args->>'conversation', p_args->>'conversation_id', '')), '');
  if v_target is null then v_target := '公共大厅'; end if;
  select c.id, coalesce(c.name, '会话') into v_conv_id, v_conv_name
    from public.chat_conversations c
    where c.id = any(v_ids)
      and (c.id::text = v_target or lower(coalesce(c.name, '')) like '%' || lower(v_target) || '%')
    order by (c.id::text = v_target) desc, (lower(coalesce(c.name, '')) = lower(v_target)) desc
    limit 1;
  if v_conv_id is null and lower(v_target) = '公共大厅' then
    select c.id, coalesce(c.name, '公共大厅') into v_conv_id, v_conv_name
      from public.chat_conversations c
      where c.id = '10000000-0000-0000-0000-000000000001'::uuid and c.id = any(v_ids);
  end if;

  if p_action = 'mark_read' then
    if v_conv_id is null then
      return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
    end if;
    update public.chat_conversation_members
       set last_read_at = greatest(coalesce(last_read_at, '-infinity'::timestamptz), now())
     where user_id = v_owner and conversation_id = v_conv_id;
    get diagnostics v_marked = row_count;
    return jsonb_build_object('ok', true, 'conversation', v_conv_name, 'marked', v_marked);
  end if;

  if p_action = 'messages' then
    if v_conv_id is null then
      return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
    end if;
    v_limit := least(8, greatest(1, coalesce((p_args->>'limit')::int, 8)));
    return jsonb_build_object('ok', true, 'conversation', v_conv_name, 'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'from', case when m.sender_id = v_owner then '我' else '对方' end,
        'text', left(m.content, 120),
        'at', m.created_at
      ) order by m.created_at asc)
      from (
        select sender_id, content, created_at from public.chat_messages
        where conversation_id = v_conv_id and recalled = false
        order by created_at desc limit v_limit
      ) m
    ), '[]'::jsonb));
  end if;

  if p_action = 'send' then
    v_text := left(btrim(coalesce(p_args->>'text', '')), 200);
    if v_text = '' then
      return jsonb_build_object('ok', false, 'error', '消息内容为空');
    end if;
    if v_conv_id is null then
      return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
    end if;
    insert into public.chat_messages (conversation_id, sender_id, content, msg_type)
    values (v_conv_id, v_owner, v_text, 'text')
    returning id into v_msg_id;
    return jsonb_build_object('ok', true, 'conversation', v_conv_name, 'message_id', v_msg_id, 'text', v_text);
  end if;

  return jsonb_build_object('ok', false, 'error', '未知动作: ' || p_action);
end;
$$;

revoke all on function public.chat_device_bridge(text, text, jsonb) from public;
grant execute on function public.chat_device_bridge(text, text, jsonb) to anon, authenticated;

-- =====================================================================
-- =====================================================================
-- v1.7.0 增量（与 migration-v1.7.0.sql 相同）
-- =====================================================================

-- =====================================================================
-- Chat v1.7.0 数据库增量
-- 1) 好友才能私聊（chat_open_direct_chat + chat_messages INSERT RLS + 建群/邀请仅好友）
-- 2) 取消公共大厅（chat_join_lobby 空操作、清空大厅成员、同步会话排除大厅）
-- 3) 语音消息：msg_type 允许 audio
-- 4) 搜索新朋友：chat_search_users
-- 5) 设备桥升级：会话显示好友昵称/按最近消息排序/缺省发给最近私聊；语音消息读取；好友校验
-- =====================================================================

-- 1. 好友判定 ---------------------------------------------------------
create or replace function public.chat_are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select a is not null and b is not null and a <> b and exists (
    select 1 from public.chat_friend_requests r
     where r.status = 'accepted'
       and ((r.requester_id = a and r.addressee_id = b)
         or (r.requester_id = b and r.addressee_id = a))
  );
$$;
grant execute on function public.chat_are_friends(uuid, uuid) to authenticated, anon;

-- 会话展示名（群名 / 私聊对方昵称）
create or replace function public.chat_conv_display_name(p_conv uuid, p_viewer uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select nullif(trim(c.name), '') from public.chat_conversations c where c.id = p_conv),
    (select p.username from public.chat_conversation_members m
       join public.chat_profiles p on p.id = m.user_id
      where m.conversation_id = p_conv and m.user_id <> p_viewer
      order by m.joined_at nulls last limit 1),
    (select case when c.type = 'group' then '群聊' else '私聊' end from public.chat_conversations c where c.id = p_conv),
    '会话'
  );
$$;
grant execute on function public.chat_conv_display_name(uuid, uuid) to authenticated, anon;

-- 2. 私聊必须互为好友 -------------------------------------------------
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
  if not public.chat_are_friends(auth.uid(), peer_id) then
    raise exception '你们还不是好友，请先发送好友申请并等待对方同意';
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

-- 3. 发送消息 RLS：单聊必须双方是好友（群聊保持成员即可） ---------------
drop policy if exists "chat_messages_insert" on public.chat_messages;
create policy "chat_messages_insert" on public.chat_messages
  for insert with check (
    sender_id = auth.uid()
    and public.chat_is_conversation_member(conversation_id)
    and (
      exists (
        select 1 from public.chat_conversations c
         where c.id = chat_messages.conversation_id and c.type = 'group'
      )
      or exists (
        select 1 from public.chat_conversation_members m
         where m.conversation_id = chat_messages.conversation_id
           and m.user_id <> auth.uid()
           and public.chat_are_friends(auth.uid(), m.user_id)
      )
    )
  );

-- 4. 建群 / 邀请成员仅限好友 -------------------------------------------
create or replace function public.chat_create_group(group_name text, member_ids uuid[] default '{}')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  cid uuid;
  uname text;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  uname := left(trim(coalesce(group_name, '')), 40);
  if uname = '' then uname := '新建群聊'; end if;
  insert into public.chat_conversations (type, name, owner_id)
  values ('group', uname, auth.uid())
  returning id into cid;

  insert into public.chat_conversation_members (conversation_id, user_id)
  values (cid, auth.uid())
  on conflict do nothing;

  if member_ids is not null and array_length(member_ids, 1) is not null then
    insert into public.chat_conversation_members (conversation_id, user_id)
    select cid, u.id from auth.users u
    where u.id = any(member_ids) and u.id <> auth.uid()
      and public.chat_are_friends(auth.uid(), u.id)
    on conflict do nothing;
  end if;
  return cid;
end;
$$;

create or replace function public.chat_invite_group_members(conv_id uuid, member_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if not exists (
    select 1 from public.chat_conversations c
    where c.id = conv_id and c.type = 'group'
  ) then
    raise exception '群聊不存在';
  end if;
  if not public.chat_is_conversation_member(conv_id) then
    raise exception '只有群成员才能邀请好友';
  end if;
  if member_ids is not null and array_length(member_ids, 1) is not null then
    insert into public.chat_conversation_members (conversation_id, user_id)
    select conv_id, u.id from auth.users u
    where u.id = any(member_ids)
      and public.chat_are_friends(auth.uid(), u.id)
    on conflict do nothing;
  end if;
end;
$$;

-- 5. 取消公共大厅 -----------------------------------------------------
delete from public.chat_conversation_members
 where conversation_id = '10000000-0000-0000-0000-000000000001'::uuid;

create or replace function public.chat_join_lobby()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 公共大厅已取消：保留函数名兼容旧客户端，不再自动加入任何会话
  return null;
end;
$$;

create or replace function public.chat_sync_conversations()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  return coalesce((
    select jsonb_agg(obj)
    from (
      select jsonb_build_object(
        'id', c.id,
        'type', c.type,
        'name', c.name,
        'created_at', c.created_at,
        'owner_id', c.owner_id,
        'announcement', coalesce(c.announcement, ''),
        'last_read_at', m.last_read_at,
        'pinned', coalesce(m.pinned, false),
        'muted', coalesce(m.muted, false),
        'cleared_at', m.cleared_at,
        'peer_id', case when c.type = 'direct' then (
            select x.user_id from public.chat_conversation_members x
            where x.conversation_id = c.id and x.user_id <> uid limit 1
          ) else null end,
        'member_count', case when c.type = 'group' then (
            select count(*)::int from public.chat_conversation_members x
            where x.conversation_id = c.id
          ) else 0 end,
        'unread_count', (
            select count(*)::int from public.chat_messages um
            where um.conversation_id = c.id
              and um.sender_id <> uid
              and um.recalled = false
              and um.created_at > greatest(coalesce(m.last_read_at, '-infinity'::timestamptz), coalesce(m.cleared_at, '-infinity'::timestamptz))
              and um.created_at >= coalesce(m.joined_at, '-infinity'::timestamptz)
        ),
        'last_message', case when lm.id is null then null else jsonb_build_object(
            'content', case when lm.recalled then '' else left(lm.content, 120) end,
            'sender_id', lm.sender_id,
            'created_at', lm.created_at,
            'recalled', lm.recalled,
            'msg_type', coalesce(lm.msg_type, 'text'),
            'attachment_name', lm.attachment_name
          ) end
      ) as obj
      from public.chat_conversation_members m
      join public.chat_conversations c on c.id = m.conversation_id
      left join lateral (
        select lm0.id, lm0.content, lm0.sender_id, lm0.created_at, lm0.msg_type, lm0.attachment_name, lm0.recalled
        from public.chat_messages lm0
        where lm0.conversation_id = c.id
          and lm0.created_at > coalesce(m.cleared_at, '-infinity'::timestamptz)
          and lm0.created_at >= coalesce(m.joined_at, '-infinity'::timestamptz)
        order by lm0.created_at desc
        limit 1
      ) lm on true
      where m.user_id = uid
        and c.id <> '10000000-0000-0000-0000-000000000001'::uuid
        and not (m.cleared_at is not null and lm.id is null)
    ) t
  ), '[]'::jsonb);
end;
$function$;

-- 6. 语音消息 ---------------------------------------------------------
alter table public.chat_messages drop constraint if exists chat_messages_msg_type_check;
alter table public.chat_messages
  add constraint chat_messages_msg_type_check check (msg_type in ('text', 'image', 'file', 'audio'));

-- 7. 搜索新朋友 -------------------------------------------------------
create or replace function public.chat_search_users(search_q text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  q text := replace(replace(trim(coalesce(search_q, '')), '%', ''), '_', '');
begin
  if uid is null then raise exception 'not authenticated'; end if;
  if length(q) < 1 then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'bio', p.bio,
      'avatar_color', p.avatar_color,
      'avatar_url', p.avatar_url,
      'email_verified', coalesce(p.email_verified, false)
    ) order by (lower(p.username) = lower(q)) desc, p.username)
    from (
      select * from public.chat_profiles
      where id <> uid
        and (username ilike '%' || q || '%' or bio ilike '%' || q || '%')
      order by (lower(username) = lower(q)) desc, username
      limit 20
    ) p
  ), '[]'::jsonb);
end;
$$;
grant execute on function public.chat_search_users(text) to authenticated;

-- 8. 设备桥升级 -------------------------------------------------------
create or replace function public.chat_device_bridge(p_token text, p_action text default 'status', p_args jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_dev public.chat_devices%rowtype;
  v_owner uuid;
  v_conv_id uuid;
  v_conv_name text;
  v_target text;
  v_text text;
  v_limit int;
  v_ids uuid[];
  v_msg_id uuid;
  v_hint text;
  v_marked int;
  v_peer uuid;
begin
  if p_token is null or length(trim(p_token)) < 16 then
    return jsonb_build_object('ok', false, 'error', '缺少设备 Token');
  end if;
  select * into v_dev from public.chat_devices
    where token_hash = encode(sha256(convert_to(trim(p_token), 'UTF8')), 'hex') and status = 'active'
    limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'error', '设备未绑定或已撤销');
  end if;
  v_owner := v_dev.owner_id;
  update public.chat_devices set last_seen_at = now() where id = v_dev.id;

  select coalesce(array_agg(conversation_id), '{}'::uuid[]) into v_ids
    from public.chat_conversation_members where user_id = v_owner;

  if p_action = 'status' then
    return jsonb_build_object(
      'ok', true, 'label', v_dev.label, 'conversations', coalesce(array_length(v_ids, 1), 0),
      'unread', (
        select count(*) from public.chat_messages m
        join public.chat_conversation_members cm
          on cm.conversation_id = m.conversation_id and cm.user_id = v_owner
        where m.conversation_id = any(v_ids)
          and m.sender_id <> v_owner and m.recalled = false
          and not coalesce(cm.muted, false)
          and (cm.cleared_at is null or m.created_at > cm.cleared_at)
          and m.created_at > coalesce(cm.last_read_at, '1970-01-01'::timestamptz)
      )
    );
  end if;

  if p_action = 'conversations' then
    return jsonb_build_object('ok', true, 'conversations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'name', public.chat_conv_display_name(c.id, v_owner),
        'type', c.type,
        'unread', (
          select count(*)::int from public.chat_messages um
           join public.chat_conversation_members cm
             on cm.conversation_id = um.conversation_id and cm.user_id = v_owner
           where um.conversation_id = c.id and um.sender_id <> v_owner and um.recalled = false
             and not coalesce(cm.muted, false)
             and (cm.cleared_at is null or um.created_at > cm.cleared_at)
             and um.created_at > coalesce(cm.last_read_at, '1970-01-01'::timestamptz)
        ),
        'preview', left(coalesce((
          select case when m.msg_type = 'audio' then '[语音]' else m.content end
            from public.chat_messages m
           where m.conversation_id = c.id and m.recalled = false
           order by m.created_at desc limit 1
        ), ''), 60),
        'last_at', coalesce((
          select max(m.created_at) from public.chat_messages m where m.conversation_id = c.id
        ), c.created_at)
      ) order by coalesce((
          select max(m.created_at) from public.chat_messages m where m.conversation_id = c.id
        ), c.created_at) desc)
      from public.chat_conversations c where c.id = any(v_ids) limit 12
    ), '[]'::jsonb));
  end if;

  -- 标记已读：不带 conversation 时标记设备持有人全部会话；带 conversation 时落到下方精确解析
  if p_action = 'mark_read' then
    v_hint := nullif(btrim(coalesce(p_args->>'conversation', p_args->>'conversation_id', '')), '');
    if v_hint is null then
      update public.chat_conversation_members
         set last_read_at = greatest(coalesce(last_read_at, '-infinity'::timestamptz), now())
       where user_id = v_owner and conversation_id = any(v_ids);
      get diagnostics v_marked = row_count;
      return jsonb_build_object('ok', true, 'marked', v_marked, 'scope', 'all');
    end if;
  end if;

  -- 撤回：仅本人 5 分钟内发出的未撤回消息；可指定 message_id 或 conversation，缺省全会话最近一条
  if p_action = 'recall' then
    v_hint := nullif(btrim(coalesce(p_args->>'message_id', '')), '');
    if v_hint is not null then
      update public.chat_messages
         set recalled = true, content = '', attachment_url = null
       where id::text = v_hint and conversation_id = any(v_ids)
         and sender_id = v_owner and recalled = false
         and created_at >= now() - interval '5 minutes'
      returning id into v_msg_id;
      if v_msg_id is null then
        return jsonb_build_object('ok', false, 'error', '找不到可撤回的消息（仅可撤回本人 5 分钟内发出的消息）');
      end if;
      return jsonb_build_object('ok', true, 'message_id', v_msg_id, 'recalled', true);
    end if;
    v_hint := nullif(btrim(coalesce(p_args->>'conversation', p_args->>'conversation_id', '')), '');
    if v_hint is not null then
      select c.id into v_conv_id
        from public.chat_conversations c
       where c.id = any(v_ids)
         and (c.id::text = v_hint or lower(public.chat_conv_display_name(c.id, v_owner)) like '%' || lower(v_hint) || '%')
       order by (c.id::text = v_hint) desc, (lower(public.chat_conv_display_name(c.id, v_owner)) = lower(v_hint)) desc
       limit 1;
      if v_conv_id is null then
        return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
      end if;
      update public.chat_messages
         set recalled = true, content = '', attachment_url = null
       where id = (
         select m.id from public.chat_messages m
          where m.conversation_id = v_conv_id and m.sender_id = v_owner and m.recalled = false
            and m.created_at >= now() - interval '5 minutes'
          order by m.created_at desc limit 1
       )
      returning id into v_msg_id;
    else
      update public.chat_messages
         set recalled = true, content = '', attachment_url = null
       where id = (
         select m.id from public.chat_messages m
          where m.conversation_id = any(v_ids) and m.sender_id = v_owner and m.recalled = false
            and m.created_at >= now() - interval '5 minutes'
          order by m.created_at desc limit 1
       )
      returning id into v_msg_id;
    end if;
    if v_msg_id is null then
      return jsonb_build_object('ok', false, 'error', '没有 5 分钟内可撤回的消息');
    end if;
    return jsonb_build_object('ok', true, 'message_id', v_msg_id, 'recalled', true);
  end if;

  -- 解析会话目标：名称（群名 / 好友昵称）或 ID；缺省取最近有消息的私聊会话
  v_target := nullif(btrim(coalesce(p_args->>'conversation', p_args->>'conversation_id', '')), '');
  if v_target is null then
    select c.id into v_conv_id
      from public.chat_conversations c
     where c.id = any(v_ids)
     order by (c.type = 'direct') desc, coalesce((
       select max(m.created_at) from public.chat_messages m where m.conversation_id = c.id
     ), c.created_at) desc
     limit 1;
    if v_conv_id is not null then
      v_conv_name := public.chat_conv_display_name(v_conv_id, v_owner);
    end if;
  else
    select c.id, public.chat_conv_display_name(c.id, v_owner) into v_conv_id, v_conv_name
      from public.chat_conversations c
      where c.id = any(v_ids)
        and (c.id::text = v_target
             or lower(public.chat_conv_display_name(c.id, v_owner)) = lower(v_target)
             or lower(public.chat_conv_display_name(c.id, v_owner)) like '%' || lower(v_target) || '%')
      order by (c.id::text = v_target) desc,
               (lower(public.chat_conv_display_name(c.id, v_owner)) = lower(v_target)) desc,
               coalesce((select max(m.created_at) from public.chat_messages m where m.conversation_id = c.id), c.created_at) desc
      limit 1;
  end if;

  if p_action = 'mark_read' then
    if v_conv_id is null then
      return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
    end if;
    update public.chat_conversation_members
       set last_read_at = greatest(coalesce(last_read_at, '-infinity'::timestamptz), now())
     where user_id = v_owner and conversation_id = v_conv_id;
    get diagnostics v_marked = row_count;
    return jsonb_build_object('ok', true, 'conversation', v_conv_name, 'marked', v_marked);
  end if;

  if p_action = 'messages' then
    if v_conv_id is null then
      return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
    end if;
    v_limit := least(8, greatest(1, coalesce((p_args->>'limit')::int, 8)));
    return jsonb_build_object('ok', true, 'conversation', v_conv_name, 'conversation_id', v_conv_id, 'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'from', case when m.sender_id = v_owner then '我' else coalesce(m.from_name, '对方') end,
        'text', case when m.msg_type = 'audio' then coalesce(nullif(m.content, ''), '[语音消息]') else left(m.content, 120) end,
        'type', m.msg_type,
        'url', case when m.msg_type = 'audio' then m.attachment_url else null end,
        'at', m.created_at
      ) order by m.created_at asc)
      from (
        select m0.id, m0.sender_id, m0.content, m0.created_at, m0.msg_type, m0.attachment_url,
               (select p.username from public.chat_profiles p where p.id = m0.sender_id) as from_name
          from public.chat_messages m0
         where m0.conversation_id = v_conv_id and m0.recalled = false
         order by m0.created_at desc limit v_limit
      ) m
    ), '[]'::jsonb));
  end if;

  if p_action = 'set_transcript' then
    -- 语音消息补写转写文字（仅会话成员；只改 audio 消息）
    update public.chat_messages m
       set content = left(btrim(coalesce(p_args->>'text', '')), 400)
     where m.id::text = coalesce(p_args->>'message_id', '')
       and m.msg_type = 'audio' and m.recalled = false
       and m.conversation_id = any(v_ids);
    get diagnostics v_marked = row_count;
    return jsonb_build_object('ok', v_marked > 0, 'updated', v_marked);
  end if;

  if p_action = 'send' then
    v_text := left(btrim(coalesce(p_args->>'text', '')), 200);
    if v_text = '' then
      return jsonb_build_object('ok', false, 'error', '消息内容为空');
    end if;
    if v_conv_id is null then
      return jsonb_build_object('ok', false, 'error', '找不到会话或未加入该会话');
    end if;
    -- 单聊必须是好友才能发（群聊只需是群成员）
    if exists (select 1 from public.chat_conversations c where c.id = v_conv_id and c.type = 'direct') then
      select m.user_id into v_peer
        from public.chat_conversation_members m
       where m.conversation_id = v_conv_id and m.user_id <> v_owner
       limit 1;
      if v_peer is not null and not public.chat_are_friends(v_owner, v_peer) then
        return jsonb_build_object('ok', false, 'error', '你们还不是好友，不能给「' || v_conv_name || '」发消息');
      end if;
    end if;
    insert into public.chat_messages (conversation_id, sender_id, content, msg_type)
    values (v_conv_id, v_owner, v_text, 'text')
    returning id into v_msg_id;
    return jsonb_build_object('ok', true, 'conversation', v_conv_name, 'message_id', v_msg_id, 'text', v_text);
  end if;

  return jsonb_build_object('ok', false, 'error', '未知动作: ' || p_action);
end;
$function$;

revoke all on function public.chat_device_bridge(text, text, jsonb) from public;
grant execute on function public.chat_device_bridge(text, text, jsonb) to anon, authenticated;

-- 8b. 语音消息转写文字（网页端 / 语音助手共用） -------------------------
create or replace function public.chat_set_audio_transcript(p_message_id uuid, p_text text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv uuid;
  v_uid uuid := auth.uid();
  v_text text := left(btrim(coalesce(p_text, '')), 400);
  v_updated int := 0;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if v_text = '' then return jsonb_build_object('ok', false, 'error', '转写文字为空'); end if;
  select m.conversation_id into v_conv from public.chat_messages m where m.id = p_message_id;
  if v_conv is null or not public.chat_is_conversation_member(v_conv) then
    return jsonb_build_object('ok', false, 'error', '消息不存在或无权访问');
  end if;
  update public.chat_messages
     set content = v_text
   where id = p_message_id and msg_type = 'audio' and recalled = false;
  get diagnostics v_updated = row_count;
  return jsonb_build_object('ok', v_updated > 0);
end;
$$;
revoke all on function public.chat_set_audio_transcript(uuid, text) from public;
grant execute on function public.chat_set_audio_transcript(uuid, text) to authenticated;

-- 9. 让两位真实用户互为好友（保留既有私聊可用；如已存在则跳过）
insert into public.chat_friend_requests (requester_id, addressee_id, status, verify_msg, handled_at)
select '793a9654-34a6-49ec-92f3-da2f6d191b28'::uuid,
       '5159a9b6-7499-4ce7-a1e5-fe08b5b6ab57'::uuid,
       'accepted', '历史好友', now()
where not exists (
  select 1 from public.chat_friend_requests r
   where r.status = 'accepted'
     and ((r.requester_id = '793a9654-34a6-49ec-92f3-da2f6d191b28'::uuid and r.addressee_id = '5159a9b6-7499-4ce7-a1e5-fe08b5b6ab57'::uuid)
       or (r.requester_id = '5159a9b6-7499-4ce7-a1e5-fe08b5b6ab57'::uuid and r.addressee_id = '793a9654-34a6-49ec-92f3-da2f6d191b28'::uuid))
);
