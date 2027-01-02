import React, { useCallback, useEffect, useState } from 'react';
import type { ChatBackend } from '../lib/chatApi';
import type { ChatDeviceItem } from '../lib/types';
import { Icon } from './Icon';

interface Props {
  open: boolean;
  onClose: () => void;
  backend: ChatBackend;
  onToast: (msg: string) => void;
}

const MCP_ENDPOINT = 'https://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/chat-device';
const REST_BRIDGE = 'https://bbfxexlojtsnbzlidnvg.supabase.co/rest/v1/rpc/chat_device_bridge';

type FreshDevice = { id: string; label: string; pair_code: string; token: string; created_at: string };

export const RobotSettingsModal: React.FC<Props> = ({ open, onClose, backend, onToast }) => {
  const [devices, setDevices] = useState<ChatDeviceItem[]>([]);
  const [fresh, setFresh] = useState<FreshDevice | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setDevices(await backend.deviceList());
    } catch (e: any) {
      onToast(e?.message || '读取设备列表失败');
    }
  }, [backend, onToast]);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  if (!open) return null;

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      onToast('已复制');
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      onToast('复制失败，请手动选择文本');
    }
  };

  const createDevice = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const created = await backend.deviceCreate('赛博太白桌面机器人');
      setFresh(created);
      await refresh();
      onToast('已生成设备凭据，请妥善保存 Token（仅显示一次）');
    } catch (e: any) {
      onToast(e?.message || '创建设备失败');
    } finally {
      setLoading(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await backend.deviceRevoke(id);
      await refresh();
      onToast('已解绑该设备');
    } catch (e: any) {
      onToast(e?.message || '解绑失败');
    }
  };

  const mcpConfig = fresh
    ? JSON.stringify(
        {
          mcpServers: {
            chat: {
              type: 'sse',
              url: MCP_ENDPOINT,
              headers: { Authorization: `Bearer ${fresh.token}` },
            },
          },
        },
        null,
        2,
      )
    : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88vh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-md-outline-variant bg-md-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-md-outline-variant px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-md-sel text-md-primary">
              <Icon name="devices" size={19} />
            </span>
            <div>
              <h3 className="text-[15px] font-semibold text-md-on-surface">桌面机器人接入</h3>
              <p className="text-[11.5px] text-md-tertiary">赛博太白 / 小智 2.0.1 · 云端 MCP</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="关闭弹窗" className="flex h-8 w-8 items-center justify-center rounded-lg text-md-tertiary hover:bg-md-container hover:text-md-on-surface">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[13px] text-md-on-surface">
          <p className="rounded-xl bg-md-container/70 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-md-secondary">
            机器人无需键盘或触屏：以你的 Chat 账号身份，通过语音把识别结果发到会话，或朗读最新消息。
            仅传短文本（≤200 字），会话/消息均限量返回，不传图片与附件。
          </p>

          {/* 新生成的凭据（仅显示一次） */}
          {fresh && (
            <div className="space-y-2.5 rounded-xl border border-emerald-300/60 bg-emerald-50/70 p-3.5 dark:border-emerald-800/60 dark:bg-emerald-950/30">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300">
                <Icon name="check_circle" size={17} /> 新设备凭据（关闭后不再显示 Token）
              </div>
              <div className="space-y-1.5 text-[12px]">
                <div className="flex items-center justify-between gap-2 rounded-lg bg-md-surface px-2.5 py-1.5">
                  <span className="truncate font-mono text-md-secondary">配对码：{fresh.pair_code}</span>
                  <button onClick={() => copy('code', fresh.pair_code)} className="shrink-0 text-brand-500 hover:underline">
                    {copied === 'code' ? '已复制 ✓' : '复制'}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-md-surface px-2.5 py-1.5">
                  <span className="truncate font-mono text-md-secondary">Token：{fresh.token.slice(0, 14)}…</span>
                  <button onClick={() => copy('token', fresh.token)} className="shrink-0 text-brand-500 hover:underline">
                    {copied === 'token' ? '已复制 ✓' : '复制'}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-md-surface px-2.5 py-1.5">
                  <span className="truncate font-mono text-md-secondary">MCP 接入点：{MCP_ENDPOINT}</span>
                  <button onClick={() => copy('url', MCP_ENDPOINT)} className="shrink-0 text-brand-500 hover:underline">
                    {copied === 'url' ? '已复制 ✓' : '复制'}
                  </button>
                </div>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between text-[11.5px] font-medium text-md-secondary">
                  <span>xiaozhi.me 自定义 MCP 配置（SSE + Bearer）</span>
                  <button onClick={() => copy('cfg', mcpConfig)} className="text-brand-500 hover:underline">
                    {copied === 'cfg' ? '已复制 ✓' : '复制配置'}
                  </button>
                </div>
                <pre className="max-h-28 overflow-auto rounded-lg bg-[#0d1117] p-2.5 font-mono text-[10.5px] leading-relaxed text-zinc-200">{mcpConfig}</pre>
              </div>
              <div className="rounded-lg bg-md-surface px-2.5 py-2 text-[11px] text-md-secondary space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">轻量 REST 桥（只跑建表 SQL 即可用）</span>
                  <button onClick={() => copy('bridge', REST_BRIDGE)} className="shrink-0 text-brand-500 hover:underline">
                    {copied === 'bridge' ? '已复制 ✓' : '复制地址'}
                  </button>
                </div>
                <code className="block break-all font-mono text-[10px] text-md-tertiary">
                  POST {REST_BRIDGE}<br />
                  apikey: &lt;anon key&gt; · body: {'{'} &quot;p_token&quot;: &quot;&lt;Token&gt;&quot;, &quot;p_action&quot;: &quot;send&quot;, &quot;p_args&quot;: {'{'} &quot;text&quot;: &quot;我到家了&quot; {'}'} {'}'}
                </code>
                <div>p_action 支持 status / conversations / messages / send / mark_read / recall / set_transcript</div>
              </div>
              <ol className="list-decimal space-y-1 pl-4 text-[11.5px] text-md-secondary">
                <li>登录 xiaozhi.me → 设备 → 角色配置 / MCP 设置 → 添加自定义 MCP 服务</li>
                <li>填入上面的接入点 URL，Authorization 填 <code className="font-mono">Bearer &lt;Token&gt;</code></li>
                <li>对机器人说「给 Stone 发消息说我到家了」「读一下最近的消息」「帮我回复一下…」即可（可在 Live 页设置默认回复人）</li>
              </ol>
            </div>
          )}

          <button onClick={createDevice} disabled={loading} data-testid="robot-create-btn"
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-brand-500 text-[13px] font-medium text-white transition hover:bg-blue-700 disabled:opacity-60">
            <Icon name="add" size={17} />{loading ? '生成中…' : '生成新设备凭据'}
          </button>

          {/* 已绑定设备 */}
          <div>
            <div className="mb-2 text-[12px] font-semibold text-md-secondary">已绑定设备（{devices.length}）</div>
            {devices.length === 0 ? (
              <div className="rounded-xl border border-dashed border-md-outline-variant px-3 py-5 text-center text-[12px] text-md-tertiary">
                尚未绑定机器人，点上方按钮生成凭据
              </div>
            ) : (
              <div className="space-y-2">
                {devices.map((d) => (
                  <div key={d.id} className="flex items-center justify-between gap-2 rounded-xl border border-md-outline-variant px-3 py-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{d.label}</span>
                        <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${d.status === 'active' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-md-container text-md-tertiary'}`}>
                          {d.status === 'active' ? '已连接' : '已撤销'}
                        </span>
                      </div>
                      <div className="text-[11px] text-md-tertiary">
                        {d.last_seen_at ? `最近活跃 ${new Date(d.last_seen_at).toLocaleString('zh-CN')}` : '尚未连接'}
                      </div>
                    </div>
                    {d.status === 'active' && (
                      <button onClick={() => revoke(d.id)} className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-md-error hover:bg-md-error-container/40">
                        解绑
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
