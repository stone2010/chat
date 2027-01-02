-- Chat v1.6.2 · 自建 GitHub OAuth 2.0（不依赖 Supabase 内置 GitHub provider）
-- 流程：
--   1) 前端调 chat_github_oauth_config() 拿 client_id / redirect_uri，跳转
--      https://github.com/login/oauth/authorize?client_id=...&redirect_uri=...&scope=read:user user:email&state=...
--   2) GitHub 回调前端 ?code=...&state=...，前端校验 state 后调 chat_github_oauth_exchange(code, redirect_uri)
--   3) RPC 服务端用 client_secret 换 access_token -> 拉 GitHub 用户与验证邮箱 -> 查找/创建 Supabase 用户
--      -> 写 github_* 资料 -> 调 admin generate_link 生成一次性 token_hash 返回
--   4) 前端 supabase.auth.verifyOtp({ token_hash, type: 'magiclink' }) 换取真实登录会话
-- 凭据全部存 supabase_vault（加密），前端只拿得到公开 client_id / redirect_uri；
-- 需要安装 http 扩展：create extension if not exists http with schema extensions;

create extension if not exists http with schema extensions;

-- 1. 公开配置（不含任何密钥）：client_id 与允许回调白名单
create table if not exists public.chat_oauth_config (
  id integer primary key default 1 check (id = 1),
  provider text not null default 'github',
  client_id text not null default '',
  redirect_uris text[] not null default '{}',
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
revoke all on public.chat_oauth_config from public, anon, authenticated;

-- 2. 前端读取公开配置（可匿名调用，只暴露非敏感字段）
create or replace function public.chat_github_oauth_config()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.chat_oauth_config%rowtype;
begin
  select * into c from public.chat_oauth_config where id = 1;
  if not found or not c.enabled or c.client_id = '' then
    return jsonb_build_object('ok', false, 'enabled', false, 'error', 'GitHub OAuth 尚未配置');
  end if;
  return jsonb_build_object(
    'ok', true, 'enabled', true,
    'client_id', c.client_id, 'redirect_uris', to_jsonb(c.redirect_uris)
  );
end;
$$;
revoke all on function public.chat_github_oauth_config() from public;
grant execute on function public.chat_github_oauth_config() to anon, authenticated;

-- 3. 服务端 code 交换 + 用户建立/登录态签发
create or replace function public.chat_github_oauth_exchange(
  p_code text,
  p_redirect_uri text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.chat_oauth_config%rowtype;
  v_client_secret text;
  v_service_key text;
  v_supabase_url text := 'https://bbfxexlojtsnbzlidnvg.supabase.co';
  v_req extensions.http_request;
  v_resp extensions.http_response;
  v_body text;
  v_token text;
  v_gh jsonb;
  v_emails jsonb;
  v_email text;
  v_gh_id text;
  v_login text;
  v_name text;
  v_avatar text;
  v_uid uuid;
  v_is_new boolean := false;
  v_user_resp extensions.http_response;
  v_link_resp extensions.http_response;
  v_link jsonb;
begin
  if p_code is null or length(trim(p_code)) < 8 then
    return jsonb_build_object('ok', false, 'error', '缺少授权码');
  end if;
  select * into c from public.chat_oauth_config where id = 1;
  if not found or not c.enabled or c.client_id = '' then
    return jsonb_build_object('ok', false, 'error', 'GitHub OAuth 尚未配置');
  end if;
  if coalesce(p_redirect_uri, '') <> all(c.redirect_uris) then
    return jsonb_build_object('ok', false, 'error', '回调地址不在白名单');
  end if;

  select decomposed into v_client_secret from (
    select decrypted_secret as decomposed from vault.decrypted_secrets
    where name = 'chat_github_client_secret' limit 1
  ) s;
  select decomposed into v_service_key from (
    select decrypted_secret as decomposed from vault.decrypted_secrets
    where name = 'chat_service_role_key' limit 1
  ) s;
  if coalesce(v_client_secret, '') = '' or coalesce(v_service_key, '') = '' then
    return jsonb_build_object('ok', false, 'error', '服务端 OAuth 凭据缺失');
  end if;

  -- 1) code -> access_token（GitHub 要求 form-urlencoded + Accept: application/json）
  v_req := row(
    'POST'::extensions.http_method,
    'https://github.com/login/oauth/access_token'::varchar,
    array[
      extensions.http_header('Accept', 'application/json'),
      extensions.http_header('User-Agent', 'chat-oauth')
    ]::extensions.http_header[],
    'application/x-www-form-urlencoded'::varchar,
    ('client_id=' || c.client_id
      || '&client_secret=' || v_client_secret
      || '&code=' || p_code
      || '&redirect_uri=' || p_redirect_uri)::varchar
  )::extensions.http_request;
  v_resp := extensions.http(v_req);
  v_body := coalesce(v_resp.content, '');
  begin
    v_token := (v_body::jsonb) ->> 'access_token';
  exception when others then
    v_token := null;
  end;
  -- 兼容 form-urlencoded 返回
  if coalesce(v_token, '') = '' and v_body like '%access_token=%' then
    v_token := split_part(split_part(v_body, 'access_token=', 2), '&', 1);
  end if;
  if coalesce(v_token, '') = '' then
    return jsonb_build_object('ok', false, 'error', 'GitHub 授权码交换失败：' || left(v_body, 160));
  end if;

  -- 2) 拉取 GitHub 用户资料
  v_req := row(
    'GET'::extensions.http_method,
    'https://api.github.com/user'::varchar,
    array[
      extensions.http_header('Authorization', 'Bearer ' || v_token),
      extensions.http_header('Accept', 'application/vnd.github+json'),
      extensions.http_header('User-Agent', 'chat-oauth')
    ]::extensions.http_header[],
    null::varchar, null::varchar
  )::extensions.http_request;
  v_resp := extensions.http(v_req);
  begin
    v_gh := v_resp.content::jsonb;
  exception when others then
    return jsonb_build_object('ok', false, 'error', 'GitHub 用户资料读取失败');
  end;
  v_gh_id := v_gh ->> 'id';
  v_login := v_gh ->> 'login';
  v_name := v_gh ->> 'name';
  v_avatar := v_gh ->> 'avatar_url';
  v_email := v_gh ->> 'email';
  if coalesce(v_gh_id, '') = '' or coalesce(v_login, '') = '' then
    return jsonb_build_object('ok', false, 'error', 'GitHub 用户资料不完整');
  end if;

  -- 3) 无公开邮箱时拉主验证邮箱
  if coalesce(v_email, '') = '' then
    v_req := row(
      'GET'::extensions.http_method,
      'https://api.github.com/user/emails'::varchar,
      array[
        extensions.http_header('Authorization', 'Bearer ' || v_token),
        extensions.http_header('Accept', 'application/vnd.github+json'),
        extensions.http_header('User-Agent', 'chat-oauth')
      ]::extensions.http_header[],
      null::varchar, null::varchar
    )::extensions.http_request;
    v_resp := extensions.http(v_req);
    begin
      v_emails := v_resp.content::jsonb;
      select e ->> 'email' into v_email
        from jsonb_array_elements(v_emails) e
       where (e ->> 'primary')::boolean is true
         and (e ->> 'verified')::boolean is true
       limit 1;
    exception when others then
      v_email := null;
    end;
  end if;
  if coalesce(v_email, '') = '' then
    return jsonb_build_object('ok', false, 'error', '无法获取 GitHub 验证邮箱，请在 GitHub 公开或验证一个邮箱');
  end if;
  v_email := lower(trim(v_email));

  -- 4) 查找或创建 Supabase Auth 用户（admin API，service_role）
  select id into v_uid from auth.users where lower(coalesce(email, '')) = v_email limit 1;
  if v_uid is null then
    v_is_new := true;
    v_req := row(
      'POST'::extensions.http_method,
      (v_supabase_url || '/auth/v1/admin/users')::varchar,
      array[
        extensions.http_header('apikey', v_service_key),
        extensions.http_header('Authorization', 'Bearer ' || v_service_key),
        extensions.http_header('Content-Type', 'application/json')
      ]::extensions.http_header[],
      'application/json'::varchar,
      jsonb_build_object(
        'email', v_email, 'email_confirm', true,
        'app_metadata', jsonb_build_object('provider', 'github', 'providers', jsonb_build_array('github')),
        'user_metadata', jsonb_build_object(
          'username', coalesce(v_login, split_part(v_email, '@', 1)),
          'full_name', coalesce(v_name, v_login),
          'avatar_url', v_avatar,
          'email_verified', true, 'github_id', v_gh_id, 'github_login', v_login
        )
      )::text::varchar
    )::extensions.http_request;
    v_user_resp := extensions.http(v_req);
    begin
      v_uid := (v_user_resp.content::jsonb ->> 'id')::uuid;
    exception when others then
      v_uid := null;
    end;
    if v_uid is null then
      return jsonb_build_object('ok', false, 'error', '创建用户失败：' || left(coalesce(v_user_resp.content, ''), 160));
    end if;
  else
    -- 已存在用户：同步头像等 GitHub 元数据
    v_req := row(
      'PUT'::extensions.http_method,
      (v_supabase_url || '/auth/v1/admin/users/' || v_uid::text)::varchar,
      array[
        extensions.http_header('apikey', v_service_key),
        extensions.http_header('Authorization', 'Bearer ' || v_service_key),
        extensions.http_header('Content-Type', 'application/json')
      ]::extensions.http_header[],
      'application/json'::varchar,
      jsonb_build_object('user_metadata', jsonb_build_object(
        'avatar_url', v_avatar, 'github_id', v_gh_id, 'github_login', v_login
      ))::text::varchar
    )::extensions.http_request;
    perform extensions.http(v_req);
  end if;

  -- 5) 写公开资料的 GitHub 绑定字段（security definer 绕过 authenticated 伪造保护）
  update public.chat_profiles
     set github_id = v_gh_id, github_login = lower(v_login),
         github_data = jsonb_build_object('id', v_gh_id, 'login', v_login, 'name', v_name, 'avatar_url', v_avatar),
         github_bound_at = now(),
         avatar_url = coalesce(avatar_url, v_avatar),
         email_verified = true
   where id = v_uid;

  -- 6) 生成一次性 token_hash，前端 verifyOtp 换取真实登录会话
  v_req := row(
    'POST'::extensions.http_method,
    (v_supabase_url || '/auth/v1/admin/generate_link')::varchar,
    array[
      extensions.http_header('apikey', v_service_key),
      extensions.http_header('Authorization', 'Bearer ' || v_service_key),
      extensions.http_header('Content-Type', 'application/json')
    ]::extensions.http_header[],
    'application/json'::varchar,
    jsonb_build_object('type', 'magiclink', 'email', v_email)::text::varchar
  )::extensions.http_request;
  v_link_resp := extensions.http(v_req);
  begin
    v_link := v_link_resp.content::jsonb;
  exception when others then
    return jsonb_build_object('ok', false, 'error', '登录态签发失败');
  end;
  if coalesce(v_link ->> 'hashed_token', '') = '' then
    return jsonb_build_object('ok', false, 'error', '登录态签发失败：' || left(coalesce(v_link_resp.content, ''), 160));
  end if;

  return jsonb_build_object(
    'ok', true, 'token_hash', v_link ->> 'hashed_token',
    'email', v_email, 'user_id', v_uid, 'is_new', v_is_new,
    'username', coalesce(v_name, v_login)
  );
end;
$$;
revoke all on function public.chat_github_oauth_exchange(text, text) from public;
grant execute on function public.chat_github_oauth_exchange(text, text) to anon, authenticated;
