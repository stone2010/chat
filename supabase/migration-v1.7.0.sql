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
