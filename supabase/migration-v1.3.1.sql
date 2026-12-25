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
