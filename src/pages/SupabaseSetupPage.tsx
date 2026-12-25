import React, { useState } from 'react';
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
    <div className="h-full w-full overflow-y-auto bg-app">
      <div className="border-b border-hairline bg-surface pt-safe">
        <div className="mx-auto flex h-12 max-w-xl items-center justify-between px-4">
          {onCancel ? (
            <button onClick={onCancel} className="text-[14px] text-secondary">
              返回
            </button>
          ) : (
            <span />
          )}
          <h1 className="text-[16px] font-medium text-primary">服务器设置</h1>
          <span className="w-8" />
        </div>
      </div>

      <div className="mx-auto max-w-xl space-y-4 px-4 py-5 pb-10">
        <p className="px-1 text-[13px] leading-relaxed text-secondary">
          填入 Supabase 项目的 URL 和公开的 Publishable / anon key。首次使用某个新项目时，需先在 SQL Editor 中运行建表脚本。
        </p>

        <div className="overflow-hidden rounded-[10px] bg-surface">
          <div className="border-b border-hairline px-4 py-3">
            <label className="block text-xs text-secondary">Project URL</label>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://xxxx.supabase.co"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="mt-1 w-full bg-transparent text-[15px] text-primary placeholder:text-tertiary"
            />
          </div>
          <div className="px-4 py-3">
            <label className="block text-xs text-secondary">Publishable / anon key</label>
            <textarea
              value={anonKey}
              onChange={(e) => setAnonKey(e.target.value)}
              placeholder="公开 API Key"
              rows={3}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="mt-1 w-full resize-none break-all bg-transparent font-mono text-[13px] text-primary placeholder:text-tertiary"
            />
          </div>
        </div>

        {result && (
          <div
            className={`rounded-[8px] px-3.5 py-3 text-[13px] leading-relaxed whitespace-pre-line ${
              result.ok && result.schemaReady
                ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-100'
                : 'bg-[#D94343]/10 text-[#D94343]'
            }`}
          >
            {result.message}
          </div>
        )}

        <button
          onClick={() => handleConnect(false)}
          disabled={busy}
          className="h-12 w-full rounded-[8px] bg-brand-500 text-[15px] font-medium text-white active:bg-brand-600 disabled:opacity-60"
        >
          {busy ? '测试中…' : '测试并保存'}
        </button>

        {result && result.ok && !result.schemaReady && (
          <button
            onClick={() => handleConnect(true)}
            className="w-full rounded-[8px] border border-strong py-3 text-[13px] text-primary"
          >
            忽略提示并继续
          </button>
        )}

        <div className="overflow-hidden rounded-[10px] bg-surface">
          <div onClick={copySql} className="flex cursor-pointer items-center justify-between border-b border-hairline px-4 py-3.5 active:bg-surface-2">
            <span className="text-[15px] text-primary">复制建表 SQL 脚本</span>
            <span className="text-[13px] text-secondary">{copied ? '已复制' : '复制'}</span>
          </div>
          <div onClick={() => setShowSql(!showSql)} className="flex cursor-pointer items-center justify-between px-4 py-3.5 active:bg-surface-2">
            <span className="text-[15px] text-primary">查看 SQL 内容</span>
            <span className="text-[13px] text-secondary">{showSql ? '收起' : '展开'}</span>
          </div>
          {showSql && (
            <pre className="max-h-60 overflow-auto border-t border-hairline bg-[#18181B] p-3 text-[11px] leading-relaxed text-zinc-200">{schemaSql}</pre>
          )}
        </div>

        <div className="overflow-hidden rounded-[10px] bg-surface">
          <div
            onClick={() => {
              setDemoMode(true);
              onEnterDemo();
            }}
            className="flex cursor-pointer items-center justify-between px-4 py-3.5 active:bg-surface-2"
          >
            <span className="text-[15px] text-primary">进入演示模式</span>
            <span className="text-[13px] text-secondary">不连接服务器</span>
          </div>
        </div>
      </div>
    </div>
  );
};
