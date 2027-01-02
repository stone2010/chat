# -*- coding: utf-8 -*-
"""配置自建 GitHub OAuth 2.0（写入 Supabase Vault + chat_oauth_config）。

用法（在项目根目录运行）：
  GITHUB_CLIENT_ID=Iv1.xxx GITHUB_CLIENT_SECRET=xxx python chat/scripts/github-oauth-setup.py

可选环境变量：
  PG_HOST / PG_PORT / PG_USER / PG_PASSWORD / PG_DB  —— 默认连线上 Supabase Postgres
  GITHUB_REDIRECT_URIS —— 逗号分隔回调白名单，默认线上 Pages + 本地开发
  SUPABASE_SERVICE_ROLE_KEY —— 若不传则沿用当前已写入 vault 的值

凭据只写入 Supabase Vault（加密），不落前端 bundle、不进 git 仓库。
"""
import os
import ssl
import pg8000

HOST = os.environ.get('PG_HOST', 'aws-1-eu-west-1.pooler.supabase.com')
PORT = int(os.environ.get('PG_PORT', '5432'))
USER = os.environ.get('PG_USER', 'postgres.bbfxexlojtsnbzlidnvg')
PASSWORD = os.environ.get('PG_PASSWORD', '')
DB = os.environ.get('PG_DB', 'postgres')

DEFAULT_REDIRECTS = [
    'https://stone2010.github.io/chat/?app=1',
    'http://localhost:5173/?app=1',
    'http://127.0.0.1:5173/?app=1',
]


def connect():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return pg8000.connect(host=HOST, port=PORT, user=USER, password=PASSWORD,
                          database=DB, ssl_context=ctx)


def upsert_secret(cur, name, value):
    cur.execute('select id from vault.decrypted_secrets where name = %s limit 1', (name,))
    row = cur.fetchone()
    if row:
        cur.execute('select vault.update_secret(%s::uuid, %s, %s)', (row[0], name, value))
    else:
        cur.execute('select vault.create_secret(%s, %s)', (value, name))


def main():
    cid = os.environ.get('GITHUB_CLIENT_ID', '').strip()
    secret = os.environ.get('GITHUB_CLIENT_SECRET', '').strip()
    service_key = os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '').strip()
    redirects = [r.strip() for r in os.environ.get('GITHUB_REDIRECT_URIS', '').split(',') if r.strip()] or DEFAULT_REDIRECTS
    if not cid:
        raise SystemExit('缺少 GITHUB_CLIENT_ID')
    con = connect()
    cur = con.cursor()
    if secret:
        upsert_secret(cur, 'chat_github_client_secret', secret)
    if service_key:
        upsert_secret(cur, 'chat_service_role_key', service_key)
    cur.execute("""insert into public.chat_oauth_config (id, provider, client_id, redirect_uris, enabled, updated_at)
                   values (1, 'github', %s, %s::text[], true, now())
                   on conflict (id) do update set client_id = excluded.client_id,
                     redirect_uris = excluded.redirect_uris, enabled = true, updated_at = now()""",
                (cid, redirects))
    con.commit()
    cur.execute("select client_id, redirect_uris, enabled from public.chat_oauth_config where id=1")
    print('CONFIGURED:', cur.fetchone())
    cur.execute("select name from vault.decrypted_secrets where name like 'chat_%'")
    print('VAULT SECRETS:', [r[0] for r in cur.fetchall()])
    con.close()


if __name__ == '__main__':
    main()
