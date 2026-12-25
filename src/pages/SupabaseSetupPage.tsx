import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Database, ExternalLink, Loader2, Play, Sparkles } from 'lucide-react';
import schemaSql from '../../supabase/schema.sql?raw';
import type { SupabaseConfig } from '../lib/types';
import { saveSupabaseConfig, setDemoMode } from '../lib/supabaseClient';
import { testSupabaseConnection } from '../lib/chatApi';

interface Props {
  initialConfig?: SupabaseConfig | null;
  onConnected: (cfg: SupabaseConfig) => void;
  onEnterDemo: () => void;
  onCancel?: () => void;
}

export const SupabaseSetupPage: React.FC<Props> = ({ initialConfig, onConnected, onEnterDemo, onCancel }) => {
  const [url, setUrl] = useState(initialConfig?.url || '');
  const [anonKey, setAnonKey] = useState(initialConfig?.anonKey || '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; schemaReady: boolean; message: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [showSql, setShowSql] = useState(false);

  const copySql = async () => {
    try {
      await navigator.clipboard.writeText(schemaSql);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // fallback textarea copy
      const ta = document.createElement('textarea');
      ta.value = schemaSql;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  const handleConnect = async (forceSave = false) => {
    if (!url.trim().startsWith('http')) {
      setResult({ ok: false, schemaReady: false, message: '请输入以 https:// 开头的 Supabase Project URL。' });
      return;
    }
    if (anonKey.trim().length < 20) {
      setResult({ ok: false, schemaReady: false, message: '请输入完整的 anon public key（通常以 eyJ 开头的长字符串）。' });
      return;
    }
    setBusy(true);
    setResult(null);
    const r = await testSupabaseConnection({ url, anonKey });
    setResult(r);
    setBusy(false);
    if (r.ok && (r.schemaReady || forceSave)) {
      const cfg = { url: url.trim(), anonKey: anonKey.trim() };
      saveSupabaseConfig(cfg);
      setDemoMode(false);
      onConnected(cfg);
    }
  };

  return (
    <div className="relative h-full w-full overflow-y-auto bg-app">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-96"
        style={{ background: 'radial-gradient(50% 60% at 30% 0%, rgba(46,82,255,0.12) 0%, rgba(46,82,255,0) 100%)' }}
      />
      <div className="relative z-10 mx-auto grid max-w-5xl items-center gap-12 px-5 py-10 pt-safe md:py-14 lg:grid-cols-[1fr_520px] lg:py-16">
        {/* Brand hero (visible on desktop, compact on mobile) */}
        <div className="animate-fadeUp hidden lg:block">
          <div className="inline-flex items-center gap-2 rounded-full border border-hairline bg-surface px-3.5 py-1.5 text-xs font-medium text-secondary">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Supabase Realtime · Web & Android
          </div>
          <h1 className="mt-6 text-[44px] font-bold leading-[1.15] tracking-tight text-primary">
            简洁，
            <br />
            即刻连接。
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-relaxed text-secondary">
            没有冗余的社交噪音，只有纯粹的对话。连接你自己的 Supabase 数据库，数据由你完全掌控，网页与安卓手机实时同步。
          </p>
          <div className="mt-9 space-y-4">
            {[
              ['实时长连接与在线状态', '消息秒级送达，支持在线绿点与未读提醒'],
              ['类 QQ 安卓后台保活', '自启动引导、电池白名单与常驻连接服务'],
              ['隐私与数据自主', '自建数据库、完整 RLS 权限隔离'],
            ].map(([t, d]) => (
              <div key={t} className="flex items-start gap-3">
                <div className="mt-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-brand-500/10 text-brand-500">
                  <Check size={12} strokeWidth={3} />
                </div>
                <div>
                  <div className="text-sm font-semibold text-primary">{t}</div>
                  <div className="mt-0.5 text-xs text-secondary">{d}</div>
                </div>
              </div>
            ))}
          </div>
          <a
            href="https://github.com/stone2010/chat/releases/latest/download/Chat.apk"
            target="_blank"
            rel="noreferrer"
            className="mt-10 inline-flex items-center gap-2 rounded-2xl bg-[#18181B] px-5 py-3 text-xs font-semibold text-white transition hover:opacity-90 dark:bg-white dark:text-black"
          >
            下载 Android APK
            <ExternalLink size={13} />
          </a>
        </div>

        <div className="animate-fadeUp">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-500 text-white shadow-lg shadow-brand-500/25">
                <Database size={20} />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-primary">连接 Supabase 后端</h1>
                <p className="text-xs text-secondary">数据完全存储在你自己的 Supabase 项目中</p>
              </div>
            </div>
            {onCancel && (
              <button onClick={onCancel} className="rounded-full px-3 py-1.5 text-xs text-secondary hover:bg-surface-2">
                返回
              </button>
            )}
          </div>

          {/* 3-step guide */}
          <div className="mt-7 space-y-2.5 rounded-3xl border border-hairline bg-surface p-5">
            <div className="text-xs font-semibold uppercase tracking-wider text-brand-500">三步完成配置（免费 · 约 2 分钟）</div>
            <StepRow
              n={1}
              title="创建免费的 Supabase 项目"
              extra={
                <a
                  href="https://supabase.com/dashboard/new"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand-500 hover:underline"
                >
                  去创建 <ExternalLink size={11} />
                </a>
              }
            />
            <StepRow
              n={2}
              title="运行建表 SQL，开启实时消息"
              extra={
                <div className="flex items-center gap-2">
                  <button
                    onClick={copySql}
                    className="inline-flex items-center gap-1 rounded-full bg-brand-500/10 px-3 py-1 text-xs font-medium text-brand-500 transition hover:bg-brand-500/20"
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    {copied ? '已复制 SQL' : '一键复制 SQL'}
                  </button>
                </div>
              }
            />
            <StepRow
              n={3}
              title="粘贴下方 Project URL 和 anon public key"
              desc="可在 Supabase 控制台 Project Settings → API 中找到（使用 anon public，不要用 service_role）"
            />
            <div className="pt-1 pl-9">
              <button
                onClick={() => setShowSql(!showSql)}
                className="inline-flex items-center gap-1 text-xs text-secondary transition hover:text-primary"
              >
                {showSql ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                {showSql ? '收起 SQL 脚本预览' : '预览完整 SQL 建表脚本'}
              </button>
              {showSql && (
                <pre className="mt-2 max-h-52 overflow-auto rounded-xl bg-[#111114] p-3 text-[11px] leading-relaxed text-zinc-200">
                  {schemaSql}
                </pre>
              )}
            </div>
          </div>

          {/* Inputs */}
          <div className="mt-4 space-y-3.5 rounded-3xl border border-hairline bg-surface p-5">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-primary">Project URL</label>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://xxxxxxxxxxxx.supabase.co"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="w-full rounded-xl border border-hairline bg-surface-2 px-3.5 py-3 text-sm text-primary placeholder:text-tertiary focus:border-brand-500"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-primary">anon public key</label>
              <textarea
                value={anonKey}
                onChange={(e) => setAnonKey(e.target.value)}
                placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                rows={3}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="w-full resize-none break-all rounded-xl border border-hairline bg-surface-2 px-3.5 py-3 font-mono text-xs text-primary placeholder:text-tertiary focus:border-brand-500"
              />
            </div>

            {result && (
              <div
                className={`rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-line ${
                  result.ok && result.schemaReady
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : result.ok
                      ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-300'
                }`}
              >
                {result.message}
              </div>
            )}

            <button
              onClick={() => handleConnect(false)}
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-500 py-3.5 text-sm font-semibold text-white transition hover:bg-brand-600 active:scale-[0.99] disabled:opacity-60"
            >
              {busy && <Loader2 size={16} className="animate-spin" />}
              测试连接并保存
            </button>

            {result && result.ok && !result.schemaReady && (
              <button
                onClick={() => handleConnect(true)}
                className="w-full rounded-2xl border border-hairline py-3 text-xs font-medium text-secondary transition hover:text-primary"
              >
                我已运行过 SQL（忽略提示，仍然继续）
              </button>
            )}
          </div>

          {/* Demo mode */}
          <div className="mt-4 rounded-3xl border border-hairline bg-surface p-5 text-center">
            <div className="text-xs text-secondary">想先看看界面效果，稍后再配数据库？</div>
            <button
              onClick={() => {
                setDemoMode(true);
                onEnterDemo();
              }}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-[#18181B] px-5 py-2.5 text-xs font-semibold text-white transition hover:opacity-90 dark:bg-white dark:text-black"
            >
              <Play size={12} fill="currentColor" />
              进入 Demo 演示模式
              <Sparkles size={12} className="text-amber-400" />
            </button>
          </div>

          <p className="mt-6 text-center text-[11px] leading-relaxed text-tertiary">
            小贴士：如需邮箱注册后直接登录而无需邮箱验证，请在 Supabase 控制台 Authentication → Sign In / Up 中关闭 Confirm email。
          </p>
        </div>
      </div>
    </div>
  );
};

const StepRow: React.FC<{ n: number; title: string; desc?: string; extra?: React.ReactNode }> = ({ n, title, desc, extra }) => (
  <div className="flex items-start gap-3">
    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs font-bold text-primary ring-1 ring-[var(--border)]">
      {n}
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-primary">{title}</span>
        {extra}
      </div>
      {desc && <p className="mt-1 text-[11px] leading-relaxed text-secondary">{desc}</p>}
    </div>
  </div>
);
