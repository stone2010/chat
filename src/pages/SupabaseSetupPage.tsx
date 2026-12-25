import React, { useState } from 'react';
import schemaSql from '../../supabase/schema.sql?raw';
import type { SupabaseConfig } from '../lib/types';
import { saveSupabaseConfig, setDemoMode } from '../lib/supabaseClient';
import { testSupabaseConnection } from '../lib/chatApi';
import { Icon } from '../components/Icon';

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
    } catch {
      const ta = document.createElement('textarea');
      ta.value = schemaSql;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleConnect = async (forceSave = false) => {
    if (!url.trim().startsWith('http')) {
      setResult({ ok: false, schemaReady: false, message: '请输入以 https:// 开头的 Supabase URL。' });
      return;
    }
    if (anonKey.trim().length < 20) {
      setResult({ ok: false, schemaReady: false, message: '请输入完整的公开 API Key（anon / publishable key）。' });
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
    <div className="h-full w-full overflow-y-auto bg-md-bg pt-safe">
      <div className="sticky top-0 z-10 border-b border-md-outline-variant bg-md-surface">
        <div className="mx-auto flex h-14 max-w-xl items-center gap-3 px-4">
          {onCancel ? (
            <button onClick={onCancel} aria-label="返回" className="flex h-10 w-10 items-center justify-center rounded-full text-md-on-surface hover:bg-md-container">
              <Icon name="arrow_back" size={22} />
            </button>
          ) : (
            <span className="w-6" />
          )}
          <h1 className="flex-1 text-[17px] font-medium text-md-on-surface">服务器设置</h1>
          <Icon name="dns" size={20} className="text-md-secondary" />
        </div>
      </div>

      <div className="mx-auto max-w-xl space-y-4 px-4 py-5 pb-10">
        <p className="px-1 text-[14px] leading-relaxed text-md-secondary">
          填入 Supabase 项目的 URL 和公开的 Publishable / anon key。首次使用某个新项目时，需先在 SQL Editor 中运行建表脚本。
        </p>

        <div className="space-y-4 rounded-3xl border border-md-outline-variant bg-md-card p-5">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">Project URL</label>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://xxxx.supabase.co"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="h-12 w-full rounded-xl border border-md-outline bg-md-surface px-4 text-[15px] text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">Publishable / anon key</label>
            <textarea
              value={anonKey}
              onChange={(e) => setAnonKey(e.target.value)}
              placeholder="公开 API Key"
              rows={3}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="w-full resize-none break-all rounded-xl border border-md-outline bg-md-surface px-4 py-3 font-mono text-[13px] text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
            />
          </div>
        </div>

        {result && (
          <div
            className={`rounded-2xl px-4 py-3 text-[13px] leading-relaxed whitespace-pre-line ${
              result.ok && result.schemaReady
                ? 'bg-md-sel text-md-on-sel'
                : 'bg-md-error-container text-md-on-error-container'
            }`}
          >
            {result.message}
          </div>
        )}

        <button
          onClick={() => handleConnect(false)}
          disabled={busy}
          className="h-11 w-full rounded-full bg-md-primary-bg text-[15px] font-medium text-md-on-primary transition hover:opacity-90 disabled:opacity-60"
        >
          {busy ? '测试中…' : '测试并保存'}
        </button>

        {result && result.ok && !result.schemaReady && (
          <button
            onClick={() => handleConnect(true)}
            className="h-11 w-full rounded-full border border-md-outline bg-md-card text-[14px] font-medium text-md-primary hover:bg-md-container"
          >
            忽略提示并继续
          </button>
        )}

        <div className="divide-y divide-md-outline-variant overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card">
          <div onClick={copySql} className="flex cursor-pointer items-center justify-between px-5 py-4 transition hover:bg-md-container/60">
            <span className="flex items-center gap-3 text-[15px] font-medium text-md-on-surface">
              <Icon name="content_copy" size={20} className="text-md-secondary" />
              复制建表 SQL 脚本
            </span>
            <span className="text-[13px] font-medium text-md-primary">{copied ? '已复制' : '复制'}</span>
          </div>
          <div onClick={() => setShowSql(!showSql)} className="flex cursor-pointer items-center justify-between px-5 py-4 transition hover:bg-md-container/60">
            <span className="text-[15px] font-medium text-md-on-surface">查看 SQL 内容</span>
            <span className="flex items-center gap-1 text-[13px] text-md-secondary">
              {showSql ? '收起' : '展开'}
              <Icon name="keyboard_arrow_down" size={18} className={`transition-transform ${showSql ? 'rotate-180' : ''}`} />
            </span>
          </div>
          {showSql && (
            <pre className="max-h-60 overflow-auto border-t border-md-outline-variant bg-[#131314] p-4 text-[11px] leading-relaxed text-zinc-200">{schemaSql}</pre>
          )}
        </div>

        <div className="overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card">
          <div
            onClick={() => {
              setDemoMode(true);
              onEnterDemo();
            }}
            className="flex cursor-pointer items-center justify-between px-5 py-4 transition hover:bg-md-container/60"
          >
            <span className="text-[15px] font-medium text-md-on-surface">进入演示模式</span>
            <span className="text-[13px] text-md-secondary">不连接服务器</span>
          </div>
        </div>
      </div>
    </div>
  );
};
