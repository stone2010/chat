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
