-- Chat v1.6.1 · 设备桥增量：修复「已读」一致性 + 增加「撤回」
-- 直接在 Supabase SQL Editor 运行即可（幂等，仅替换 chat_device_bridge 函数）
-- 新增动作：
--   mark_read : 标记设备持有人已读（缺省全部会话；可传 conversation / conversation_id）
--   recall    : 撤回设备持有人 5 分钟内发出的最后一条消息（可传 conversation / message_id）
-- 现有动作 status / conversations / messages / send 语义保持不变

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
