import React, { useEffect, useRef, useState } from 'react';
import type { GithubSnapshot, UserProfile } from '../lib/types';
import { GithubCard, GitHubMark } from './GithubCard';
import { Icon } from './Icon';

interface Props {
  onEnterApp: () => void;
  appVersion: string;
}

interface DemoMsg {
  id: number;
  mine?: boolean;
  name: string;
  color: string;
  text?: string;
  time: string;
  kind?: 'text' | 'github' | 'system';
  replyTo?: string;
  reactions?: string[];
}

const SAMPLE_GH_SNAPSHOT: GithubSnapshot = {
  login: 'stone2010',
  avatar_url: 'https://avatars.githubusercontent.com/u/70002084?v=4',
  name: 'Ziyuan Ruan',
  bio: 'Building clean real-time & lightweight communication tools.',
  html_url: 'https://github.com/stone2010/chat',
  public_repos: 17,
  public_gists: 0,
  followers: 3,
  following: 4,
  total_stars: 6,
  languages: [
    { name: 'TypeScript', percent: 32, color: '#3178c6' },
    { name: 'JavaScript', percent: 28, color: '#f1e05a' },
    { name: 'HTML', percent: 20, color: '#e34c26' },
    { name: 'Python', percent: 20, color: '#3572A5' },
  ],
  activity: [0, 1, 0, 3, 2, 0, 5, 1, 4, 0, 2, 6, 3, 8],
  top_repos: [
    { name: 'chat', description: 'Material 3 real-time chat · Web + Android + Supabase', stars: 1, language: 'TypeScript', url: 'https://github.com/stone2010/chat' },
    { name: 'deepseek-desktop', description: 'Electron DeepSeek 网页端桌面封装与用量看板', stars: 3, language: 'TypeScript', url: 'https://github.com/stone2010' },
    { name: 'stgblog', description: 'E2EE 私密校园社交论坛 · React + Supabase', stars: 1, language: 'TypeScript', url: 'https://github.com/stone2010' },
  ],
  synced_at: new Date().toISOString(),
};

const SAMPLE_GH_PROFILE: UserProfile = {
  id: 'sample-gh',
  username: 'Stone',
  bio: '',
  avatar_color: '#4D6BFE',
  github_login: 'stone2010',
  github_data: SAMPLE_GH_SNAPSHOT,
};

const INITIAL_DEMO: DemoMsg[] = [
  { id: 1, name: '林知夏', color: '#7C6C87', text: '我把 GitHub 账号绑到 Chat 上了，个人主页现在超有极客范儿 😎', time: '14:20', reactions: ['🔥 3'] },
  { id: 2, mine: true, name: '我', color: '#0B57D0', text: '真的！我刚才也在通讯录导入里直接找到你了，一点就加上了。', time: '14:21' },
  { id: 3, name: '陈默', color: '#5B8A72', text: '而且这个网页和安卓 App 是实时互通的，消息秒到。', time: '14:22', replyTo: '林知夏：我把 GitHub 账号绑到 Chat 上了…', reactions: ['👍 2'] },
];

const DEMO_PRESETS = [
  { label: '看看 GitHub 名片', user: '给我看看你的 GitHub 开发者名片！', kind: 'github' as const },
  { label: '邮箱验证安全吗？', user: '现在注册需要验证邮箱了吗？', kind: 'text' as const },
  { label: '发个表情回应 🎉', user: '这个界面风格好干净，爱了 🎉', kind: 'text' as const },
];

function AndroidIcon({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d="M17.6 9.48l1.84-3.18a.38.38 0 0 0-.66-.38l-1.86 3.22a11.66 11.66 0 0 0-9.84 0L5.22 5.92a.38.38 0 0 0-.66.38L6.4 9.48A10.78 10.78 0 0 0 1 18h22a10.78 10.78 0 0 0-5.4-8.52zM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z" />
    </svg>
  );
}

export const LandingPage: React.FC<Props> = ({ onEnterApp, appVersion }) => {
  const [stageTab, setStageTab] = useState<'chat' | 'github'>('chat');
  const [msgs, setMsgs] = useState<DemoMsg[]>(INITIAL_DEMO);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const [otpDigits, setOtpDigits] = useState<string[]>(['8', '4', '', '', '', '']);
  const [copied, setCopied] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const nextIdRef = useRef(10);
  const timersRef = useRef<number[]>([]);
  const demoScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = demoScrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [msgs, typing, stageTab]);

  useEffect(() => {
    const el = document.getElementById('landing-otp-visual');
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          const target = ['8', '4', '2', '6', '1', '9'];
          target.forEach((d, i) => {
            const t = window.setTimeout(() => {
              setOtpDigits((prev) => {
                const next = [...prev];
                next[i] = d;
                return next;
              });
            }, i * 110);
            timersRef.current.push(t);
          });
          obs.disconnect();
        }
      },
      { threshold: 0.4 },
    );
    obs.observe(el);
    return () => {
      obs.disconnect();
      timersRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => () => timersRef.current.forEach((t) => window.clearTimeout(t)), []);

  const pushDemo = (userText: string, kind: 'text' | 'github') => {
    if (typing) return;
    const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const uid = nextIdRef.current++;
    setMsgs((prev) => [...prev.slice(-5), { id: uid, mine: true, name: '访客', color: '#4D6BFE', text: userText, time: now }]);
    setTyping(true);
    const t = window.setTimeout(() => {
      const replyId = nextIdRef.current++;
      setMsgs((prev) => {
        if (kind === 'github') {
          return [...prev, { id: replyId, name: 'Stone', color: '#5E7A94', time: now, kind: 'github', text: '来了，这是我的 GitHub 名片——点右上角就能打开主页 👇' }];
        }
        const replyText = userText.includes('邮箱')
          ? '安全！注册需输入邮件里的 6 位验证码或点击确认链接，未验证邮箱无法登录，还能一键找回密码。'
          : '收到～ 现在网页端和手机端都是实时同步的，你来点「进入网页版」亲自发一条试试？';
        return [...prev, { id: replyId, name: '林知夏', color: '#7C6C87', time: now, text: replyText, reactions: userText.includes('🎉') ? ['🎉 4'] : undefined }];
      });
      setTyping(false);
    }, 700);
    timersRef.current.push(t);
  };

  const scrollTo = (id: string) => {
    setMobileNav(false);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const downloadUrl = `${window.location.origin}${window.location.pathname.replace(/\/$/, '')}/Chat.apk`;

  return (
    <div data-testid="landing-root" className="landing-root h-full w-full overflow-y-auto bg-[#F7F6F2] text-[#1F1F1F] antialiased selection:bg-[#D3E3FD]">
      <style>{`
        .landing-serif { font-family: Georgia, "Times New Roman", "Songti SC", serif; }
        .landing-sans { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
        @keyframes msgIn { from { opacity: 0; transform: translateY(8px) scale(0.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
        .msg-in { animation: msgIn .35s cubic-bezier(.2,.8,.2,1) both; }
        @keyframes pulseDot { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
        .pulse-dot { animation: pulseDot 2s ease-in-out infinite; }
        .bento-lift { transition: transform .35s cubic-bezier(.2,.8,.2,1), box-shadow .35s ease; }
        .bento-lift:hover { transform: translateY(-4px); box-shadow: 0 20px 40px -24px rgba(31,31,31,0.18); }
        .landing-root { scroll-behavior: smooth; }
      `}</style>

      {/* Sticky Nav */}
      <header className="sticky top-0 z-40 border-b border-[#1F1F1F]/[0.06] bg-[#F7F6F2]/85 backdrop-blur-xl">
        <div className="mx-auto flex h-[72px] max-w-[1240px] items-center justify-between px-5 sm:px-8">
          <button onClick={() => { const el = document.querySelector('.landing-root'); if (el) el.scrollTo({ top: 0, behavior: 'smooth' }); }} className="flex items-center gap-2.5 text-left">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#4D6BFE] text-white shadow-sm">
              <Icon name="chat_bubble" size={20} filled />
            </span>
            <span className="text-[22px] font-semibold tracking-tight text-[#1F1F1F]">Chat</span>
            <span className="hidden rounded-full border border-[#1F1F1F]/15 px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-wider text-[#5F6368] sm:inline-block">
              LAB · v{appVersion}
            </span>
          </button>

          <nav className="hidden items-center gap-8 text-[14px] font-medium text-[#5F6368] md:flex">
            <button onClick={() => scrollTo('features')} className="transition hover:text-[#1F1F1F]">产品亮点</button>
            <button onClick={() => scrollTo('github-lab')} className="transition hover:text-[#1F1F1F]">开发者名片</button>
            <button onClick={() => scrollTo('lightweight')} className="transition hover:text-[#1F1F1F]">轻量架构</button>
            <button onClick={() => scrollTo('download')} className="transition hover:text-[#1F1F1F]">下载客户端</button>
          </nav>

          <div className="flex items-center gap-2.5">
            <a
              href="https://github.com/stone2010/chat"
              target="_blank"
              rel="noreferrer"
              className="hidden h-10 w-10 items-center justify-center rounded-full text-[#5F6368] transition hover:bg-[#1F1F1F]/5 hover:text-[#1F1F1F] sm:flex"
              aria-label="GitHub 开源仓库"
            >
              <GitHubMark size={20} />
            </a>
            <button
              onClick={onEnterApp}
              data-testid="landing-nav-enter"
              className="flex h-10 items-center gap-1.5 rounded-full bg-[#1F1F1F] px-5 text-[14px] font-medium text-white transition hover:bg-[#3c4043]"
            >
              进入聊天
              <span aria-hidden="true">→</span>
            </button>
            <button onClick={() => setMobileNav((v) => !v)} aria-label="打开导航菜单" className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-black/5 md:hidden">
              <Icon name="more_horiz" size={22} />
            </button>
          </div>
        </div>
        {mobileNav && (
          <div className="border-t border-black/5 bg-[#F7F6F2] px-6 py-4 md:hidden">
            <div className="grid grid-cols-2 gap-3 text-[14px] font-medium text-[#3c4043]">
              <button onClick={() => scrollTo('features')} className="rounded-xl bg-white px-3 py-2.5 text-left">产品亮点</button>
              <button onClick={() => scrollTo('github-lab')} className="rounded-xl bg-white px-3 py-2.5 text-left">开发者名片</button>
              <button onClick={() => scrollTo('lightweight')} className="rounded-xl bg-white px-3 py-2.5 text-left">轻量架构</button>
              <button onClick={() => scrollTo('download')} className="rounded-xl bg-white px-3 py-2.5 text-left">下载客户端</button>
            </div>
          </div>
        )}
      </header>

      <main className="landing-sans mx-auto max-w-[1240px] px-5 pb-24 sm:px-8">
        {/* Hero */}
        <section className="pt-10 pb-10 sm:pt-16 sm:pb-14">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-5">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#1F1F1F]/10 bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#3c4043] shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                <span className="pulse-dot h-2 w-2 rounded-full bg-[#1e8e3e]" />
                <span>v{appVersion} 正式版 · 邮箱验证 & GitHub 名片上线</span>
              </div>

              <p className="landing-serif mt-7 text-[22px] italic tracking-tight text-[#5F6368] sm:text-[25px]">Less noise. More connection.</p>
              <h1 className="mt-3 text-[44px] font-semibold leading-[1.08] tracking-[-0.04em] text-[#1F1F1F] sm:text-[62px]">
                聊得简单，
                <br />
                也聊得<span className="text-[#4D6BFE]">高级</span>。
              </h1>

              <p className="mt-6 max-w-[460px] text-[16px] leading-[1.75] text-[#5F6368] sm:text-[17px]">
                一款干净克制的实时聊天工具。网页与 Android 原生互通，真实邮箱验证，支持通讯录一键找好友与 GitHub 开发者名片。没有嘈杂的信息流，只有人与人的对话。
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  onClick={onEnterApp}
                  data-testid="landing-hero-enter"
                  className="flex h-[52px] items-center gap-2 rounded-full bg-[#4D6BFE] px-7 text-[15px] font-medium text-white shadow-[0_10px_24px_-10px_rgba(77,107,254,0.55)] transition hover:bg-[#3b59eb]"
                >
                  立即打开网页版
                  <span className="text-[17px] leading-none">→</span>
                </button>
                <a
                  href={downloadUrl}
                  className="flex h-[52px] items-center gap-2 rounded-full border border-[#1F1F1F]/15 bg-white px-6 text-[15px] font-medium text-[#1F1F1F] transition hover:bg-[#F1F0EC]"
                >
                  <AndroidIcon size={19} />
                  下载 Android App
                </a>
              </div>

              <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-[#7a7d82]">
                <span className="inline-flex items-center gap-1"><Icon name="check" size={14} className="text-[#1e8e3e]" /> 无需下载即可用网页版</span>
                <span className="inline-flex items-center gap-1"><Icon name="check" size={14} className="text-[#1e8e3e]" /> 基于 Supabase 实时同步</span>
                <span className="inline-flex items-center gap-1"><Icon name="check" size={14} className="text-[#1e8e3e]" /> 开源透明</span>
              </div>
            </div>

            {/* Interactive Hero Stage */}
            <div className="lg:col-span-7">
              <div className="rounded-[36px] bg-gradient-to-br from-[#DCE8FD] via-[#E4EEFD] to-[#E6F4EA] p-4 sm:p-7">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div className="flex rounded-full bg-white/75 p-1 text-[12px] font-medium shadow-sm backdrop-blur">
                    <button
                      onClick={() => setStageTab('chat')}
                      className={`rounded-full px-3.5 py-1.5 transition ${stageTab === 'chat' ? 'bg-[#1F1F1F] text-white' : 'text-[#5F6368] hover:text-[#1F1F1F]'}`}
                    >
                      实时聊天演示
                    </button>
                    <button
                      onClick={() => setStageTab('github')}
                      className={`rounded-full px-3.5 py-1.5 transition ${stageTab === 'github' ? 'bg-[#1F1F1F] text-white' : 'text-[#5F6368] hover:text-[#1F1F1F]'}`}
                    >
                      GitHub 名片预览
                    </button>
                  </div>
                  <span className="hidden font-mono text-[11px] text-[#5F6368] sm:inline">interactive · try it ↓</span>
                </div>

                {stageTab === 'chat' ? (
                  <div className="overflow-hidden rounded-[24px] border border-black/[0.06] bg-white shadow-[0_20px_50px_-20px_rgba(30,60,120,0.18)]">
                    {/* Browser bar */}
                    <div className="flex items-center gap-3 border-b border-[#f0f0ee] bg-[#FAFAF9] px-4 py-2.5">
                      <div className="flex gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
                        <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
                        <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
                      </div>
                      <div className="mx-auto flex items-center gap-1.5 rounded-full bg-[#F0F0EE] px-3 py-1 text-[11px] text-[#5F6368]">
                        <Icon name="lock" size={11} />
                        stone2010.github.io/chat
                      </div>
                      <span className="w-10 text-right font-mono text-[10px] text-[#9aa0a6]">LIVE</span>
                    </div>

                    <div className="flex h-[360px] sm:h-[400px]">
                      {/* Mock sidebar */}
                      <div className="hidden w-[188px] shrink-0 flex-col border-r border-[#f0f0ee] bg-[#FCFCFB] p-3 sm:flex">
                        <div className="mb-3 flex items-center gap-2 px-2 text-[13px] font-semibold">消息</div>
                        {[
                          { name: '公共大厅', sub: '陈默：实时互通的…', color: '#4D6BFE', active: true },
                          { name: '林知夏', sub: '晚上一起吃饭？', color: '#7C6C87' },
                          { name: '极客小组', sub: '[图片] 新界面截图', color: '#5B8A72' },
                        ].map((c) => (
                          <div key={c.name} className={`mb-1 flex items-center gap-2 rounded-xl px-2 py-2 ${c.active ? 'bg-[#E8EEFD]' : ''}`}>
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12px] font-medium text-white" style={{ backgroundColor: c.color }}>{c.name[0]}</span>
                            <div className="min-w-0">
                              <div className="truncate text-[12px] font-medium text-[#1F1F1F]">{c.name}</div>
                              <div className="truncate text-[10px] text-[#8a8f98]">{c.sub}</div>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Mock chat pane */}
                      <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex items-center justify-between border-b border-[#f0f0ee] px-4 py-3">
                          <div>
                            <div className="text-[13px] font-semibold text-[#1F1F1F]">公共大厅</div>
                            <div className="text-[10px] text-[#1e8e3e]">● 实时连接正常</div>
                          </div>
                          <span className="rounded-full bg-[#E6F4EA] px-2 py-0.5 text-[10px] font-medium text-[#137333]">邮箱已验证成员</span>
                        </div>

                        <div ref={demoScrollRef} data-testid="landing-demo-scroll" className="flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
                          {msgs.map((m) => (
                            <div key={m.id} className={`msg-in flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
                              <div className={`max-w-[86%] ${m.mine ? 'text-right' : ''}`}>
                                {!m.mine && <div className="mb-1 ml-1 text-[10px] font-medium text-[#5F6368]">{m.name}</div>}
                                {m.replyTo && <div className="mb-1 rounded-lg bg-black/[0.04] px-2 py-1 text-left text-[10px] text-[#8a8f98]">{m.replyTo}</div>}
                                <div className={`rounded-2xl px-3.5 py-2 text-left text-[12px] leading-relaxed ${m.mine ? 'rounded-br-md bg-[#4D6BFE] text-white' : 'rounded-bl-md bg-[#F3F4F6] text-[#1F1F1F]'}`}>
                                  {m.text}
                                </div>
                                {m.kind === 'github' && (
                                  <div className="mt-2 text-left">
                                    <GithubCard profile={SAMPLE_GH_PROFILE} compact />
                                  </div>
                                )}
                                {m.reactions && (
                                  <div className="mt-1 inline-flex gap-1 rounded-full border border-black/5 bg-white px-1.5 py-0.5 text-[10px] shadow-sm">{m.reactions.join(' ')}</div>
                                )}
                              </div>
                            </div>
                          ))}
                          {typing && (
                            <div className="msg-in flex items-center gap-1.5 rounded-2xl bg-[#F3F4F6] px-3.5 py-2.5 w-fit">
                              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8a8f98]" />
                              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8a8f98] [animation-delay:120ms]" />
                              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#8a8f98] [animation-delay:240ms]" />
                            </div>
                          )}
                        </div>

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (!input.trim()) return;
                            const t = input.trim().slice(0, 80);
                            setInput('');
                            pushDemo(t, t.toLowerCase().includes('github') ? 'github' : 'text');
                          }}
                          className="border-t border-[#f0f0ee] p-3"
                        >
                          <div className="flex items-center gap-2 rounded-full bg-[#F3F4F6] px-3.5 py-2 focus-within:bg-white focus-within:ring-2 focus-within:ring-[#4D6BFE]/25">
                            <input
                              value={input}
                              onChange={(e) => setInput(e.target.value)}
                              placeholder="在这里发一条试试…（按回车发送）"
                              aria-label="官网体验输入框"
                              className="w-full bg-transparent text-[12px] text-[#1F1F1F] outline-none placeholder:text-[#9aa0a6]"
                            />
                            <button type="submit" aria-label="发送演示消息" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#4D6BFE] text-white">
                              <Icon name="send" size={14} />
                            </button>
                          </div>
                        </form>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-[24px] bg-[#161b22] p-4 sm:p-6">
                    <div className="mb-3 flex items-center gap-2 font-mono text-[11px] text-[#8b949e]">
                      <GitHubMark size={14} className="text-white" />
                      <span>ProfileCardModal · 好友查看你的主页时</span>
                    </div>
                    <GithubCard profile={SAMPLE_GH_PROFILE} />
                  </div>
                )}

                {/* Preset chips */}
                <div className="mt-4 flex flex-wrap gap-2">
                  {DEMO_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      onClick={() => {
                        setStageTab('chat');
                        pushDemo(p.user, p.kind);
                      }}
                      className="rounded-full bg-white/85 px-3.5 py-1.5 text-[12px] font-medium text-[#3c4043] shadow-sm backdrop-blur transition hover:bg-white hover:text-[#4D6BFE]"
                    >
                      ✦ {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Bento Feature Grid */}
        <section id="features" className="pt-14 sm:pt-20">
          <div className="flex flex-col justify-between gap-4 pb-8 sm:flex-row sm:items-end">
            <div>
              <div className="font-mono text-[11px] font-medium tracking-[0.14em] text-[#5F6368]">01 / BUILT FOR REAL CONNECTIONS</div>
              <h2 className="mt-3 text-[32px] font-semibold leading-tight tracking-[-0.03em] sm:text-[42px]">把复杂的工程，<br className="sm:hidden" />藏在干净的界面后面。</h2>
            </div>
            <p className="max-w-sm text-[14px] leading-relaxed text-[#5F6368]">参考 Google 的克制与秩序设计界面，把安全验证、社交连接与工程效率都做到细节里。</p>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-6">
            {/* Email OTP card */}
            <div className="bento-lift rounded-[32px] bg-[#E8F0FE] p-7 sm:p-8 md:col-span-3">
              <div className="font-mono text-[11px] font-medium tracking-wider text-[#0B57D0]">SECURE BY DEFAULT</div>
              <h3 className="mt-2 text-[24px] font-semibold tracking-tight">真邮箱验证，账号不再是摆设</h3>
              <p className="mt-2.5 max-w-[460px] text-[14px] leading-relaxed text-[#3c4043]/80">
                由 Supabase Auth 驱动。6 位验证码与邮件确认链接双通道验证，未验证邮箱禁止登录，还支持完整的忘记密码找回。
              </p>
              <div id="landing-otp-visual" className="mt-6 rounded-2xl bg-white/90 p-5 shadow-sm backdrop-blur">
                <div className="flex items-center justify-between text-[12px] font-medium text-[#5F6368]">
                  <span>输入邮件验证码</span>
                  <span className="inline-flex items-center gap-1 text-[#137333]"><Icon name="verified" size={14} /> 邮箱已验证</span>
                </div>
                <div className="mt-3 grid grid-cols-6 gap-2">
                  {otpDigits.map((d, i) => (
                    <div key={i} className={`flex h-12 items-center justify-center rounded-xl border text-[20px] font-semibold transition-all duration-200 ${d ? 'border-[#4D6BFE]/40 bg-[#EEF2FF] text-[#4D6BFE]' : 'border-[#dadce0] bg-white'}`}>
                      {d}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Contacts sync card */}
            <div className="bento-lift rounded-[32px] bg-[#E6F4EA] p-7 sm:p-8 md:col-span-3">
              <div className="font-mono text-[11px] font-medium tracking-wider text-[#137333]">CONTACTS SYNC</div>
              <h3 className="mt-2 text-[24px] font-semibold tracking-tight">通讯录里的老朋友，一键找到</h3>
              <p className="mt-2.5 max-w-[460px] text-[14px] leading-relaxed text-[#3c4043]/80">
                本地解析 .vcf / .csv 通讯录文件，不上传原始文件。自动匹配已验证好友；未注册的生成专属邀请链接，点开自动加好友。
              </p>
              <div className="mt-6 space-y-2.5 rounded-2xl bg-white/90 p-4 shadow-sm">
                <div className="flex items-center justify-between rounded-xl bg-[#F8F9FA] px-3 py-2 text-[12px]">
                  <span className="flex items-center gap-2 font-medium text-[#1F1F1F]"><Icon name="contact_mail" size={16} className="text-[#137333]" /> 通讯录.vcf</span>
                  <span className="text-[11px] text-[#137333]">本地解析 ✓</span>
                </div>
                {[
                  { n: '陈默', c: '#5B8A72', done: true },
                  { n: '苏黎', c: '#AC7A60', done: false },
                ].map((u) => (
                  <div key={u.n} className="flex items-center justify-between px-2 py-1.5">
                    <span className="flex items-center gap-2.5 text-[13px] font-medium">
                      <span className="flex h-8 w-8 items-center justify-center rounded-full text-[12px] text-white" style={{ backgroundColor: u.c }}>{u.n[0]}</span>
                      {u.n}
                    </span>
                    <span className={`rounded-full px-3 py-1 text-[11px] font-medium ${u.done ? 'bg-[#E6F4EA] text-[#137333]' : 'bg-[#E8F0FE] text-[#0B57D0]'}`}>
                      {u.done ? '已是好友' : '+ 加好友'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* GitHub dark-tech card */}
            <div id="github-lab" className="bento-lift rounded-[32px] bg-[#EFE7FB] p-7 sm:p-8 md:col-span-4">
              <div className="font-mono text-[11px] font-medium tracking-wider text-[#6B3FA0]">DEVELOPER IDENTITY</div>
              <h3 className="mt-2 text-[24px] font-semibold tracking-tight">绑定 GitHub，秀出开发者名片</h3>
              <p className="mt-2.5 text-[14px] leading-relaxed text-[#3c4043]/80">
                粘贴零权限 Token 即可验证身份——由服务端独立 Edge Function 校验，<b>Token 绝不落库</b>。同步仓库、Star、语言栈与活跃度热力，还能一键邀请 GitHub 好友加入聊天。
              </p>
              <div className="mt-6">
                <GithubCard profile={SAMPLE_GH_PROFILE} compact />
              </div>
            </div>

            {/* Invite card */}
            <div className="bento-lift flex flex-col justify-between rounded-[32px] bg-[#FEF7E0] p-7 sm:p-8 md:col-span-2">
              <div>
                <div className="font-mono text-[11px] font-medium tracking-wider text-[#9A6700]">SHARE & CONNECT</div>
                <h3 className="mt-2 text-[24px] font-semibold tracking-tight">一个链接，<br />把好友带到身边</h3>
                <p className="mt-2.5 text-[14px] leading-relaxed text-[#3c4043]/80">
                  分享你的专属邀请链接，好友点开登录后自动向你发起好友申请，省去互相搜索昵称的麻烦。
                </p>
              </div>
              <div className="mt-6 rounded-2xl bg-white/90 p-3.5 shadow-sm">
                <div className="truncate font-mono text-[11px] text-[#5F6368]">stone2010.github.io/chat/?invite=…</div>
                <button
                  data-testid="landing-copy-btn"
                  onClick={() => {
                    navigator.clipboard?.writeText('https://stone2010.github.io/chat/').catch(() => undefined);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1800);
                  }}
                  className="mt-2.5 h-9 w-full rounded-full bg-[#1F1F1F] text-[12px] font-medium text-white transition hover:bg-[#3c4043]"
                >
                  {copied ? '已复制官网链接 ✓' : '复制官网链接分享'}
                </button>
              </div>
            </div>

            {/* Lightweight card */}
            <div id="lightweight" className="bento-lift rounded-[32px] bg-white p-7 sm:p-8 md:col-span-3 ring-1 ring-black/[0.05]">
              <div className="font-mono text-[11px] font-medium tracking-wider text-[#5F6368]">LIGHTWEIGHT CORE</div>
              <h3 className="mt-2 text-[24px] font-semibold tracking-tight">轻量到未来能跑在硬件里</h3>
              <p className="mt-2.5 text-[14px] leading-relaxed text-[#5F6368]">
                会话同步合并为单次精简 RPC，Realtime 只做增量触发、资料本地缓存。已适配赛博太白 ESP32-S3 桌面机器人（小智 2.0.1 / 云端 MCP），语音发消息、朗读新消息，只传短文本。
              </p>
              <div className="mt-6 space-y-3.5">
                <div>
                  <div className="mb-1 flex justify-between text-[11px] text-[#8a8f98]"><span>传统全量拉取（优化前）</span><span>~57 KB / 次刷新</span></div>
                  <div className="h-3 w-full overflow-hidden rounded-full bg-[#F1F3F4]"><div className="h-full w-[94%] rounded-full bg-[#d93025]/70" /></div>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-[11px] font-medium text-[#137333]"><span>增量轻量同步（现在）</span><span>≈ 1.5 KB（↓97% 流量）</span></div>
                  <div className="h-3 w-full overflow-hidden rounded-full bg-[#F1F3F4]"><div className="h-full w-[5%] rounded-full bg-[#1e8e3e]" /></div>
                </div>
              </div>
            </div>

            {/* Privacy & QQ parity card */}
            <div className="bento-lift rounded-[32px] bg-[#FCE8E6] p-7 sm:p-8 md:col-span-3">
              <div className="font-mono text-[11px] font-medium tracking-wider text-[#C5221F]">PRIVACY & CRAFT</div>
              <h3 className="mt-2 text-[24px] font-semibold tracking-tight">日常聊天好用，边界感也分明</h3>
              <p className="mt-2.5 text-[14px] leading-relaxed text-[#3c4043]/80">
                撤回、引用、表情回应、图片文件、好友备注、建群管理一应俱全；权限水位经过严格审计。
              </p>
              <div className="mt-6 grid grid-cols-2 gap-2.5 text-[12px] font-medium text-[#1F1F1F]">
                {['入群前历史不可见', '删会话即永久封存', '60 条/页历史漫游', '跨会话搜索精准定位'].map((t) => (
                  <div key={t} className="flex items-center gap-1.5 rounded-2xl bg-white/85 px-3 py-3 shadow-sm">
                    <Icon name="shield_lock" size={15} className="shrink-0 text-[#C5221F]" />
                    <span className="truncate">{t}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Metrics band */}
        <section className="mt-16 grid grid-cols-2 gap-y-8 rounded-[32px] bg-[#1F1F1F] px-8 py-10 text-white sm:mt-20 sm:grid-cols-4 sm:px-12">
          {[
            { v: '7 次', l: '空闲 30 秒请求数（原 20 次）' },
            { v: '≈1.5 KB', l: '空闲 30 秒传输体积（-97%）' },
            { v: '30 / 30', l: '线上端到端测试通过率' },
            { v: '0 落库', l: 'GitHub Token 服务端零存储' },
          ].map((s) => (
            <div key={s.l}>
              <div className="text-[32px] font-semibold tracking-tight sm:text-[40px]">{s.v}</div>
              <div className="mt-1.5 text-[12px] text-white/60 sm:text-[13px]">{s.l}</div>
            </div>
          ))}
        </section>

        {/* Download / CTA */}
        <section id="download" className="pt-16 sm:pt-24">
          <div className="rounded-[36px] bg-[#E8EEFD] px-6 py-12 text-center sm:px-12 sm:py-16">
            <p className="landing-serif text-[20px] italic text-[#4D6BFE] sm:text-[24px]">Start a conversation today.</p>
            <h2 className="mt-3 text-[34px] font-semibold tracking-[-0.03em] sm:text-[48px]">现在，就和朋友聊起来。</h2>
            <p className="mx-auto mt-4 max-w-xl text-[15px] leading-relaxed text-[#5F6368]">
              浏览器直接打开就能聊，也可以安装原生 Android 客户端获取更好的后台保活与消息通知体验。
            </p>
            <div className="mt-9 flex flex-wrap items-center justify-center gap-3.5">
              <button
                onClick={onEnterApp}
                data-testid="landing-bottom-enter"
                className="flex h-[54px] items-center gap-2 rounded-full bg-[#4D6BFE] px-8 text-[15px] font-medium text-white shadow-lg transition hover:bg-[#3b59eb]"
              >
                进入 Chat 网页版
                <span>→</span>
              </button>
              <a
                href={downloadUrl}
                className="flex h-[54px] items-center gap-2.5 rounded-full bg-white px-7 text-[15px] font-medium text-[#1F1F1F] shadow-sm transition hover:bg-[#FAFAFA]"
              >
                <AndroidIcon size={20} />
                下载 Android APK（v{appVersion}）
              </a>
            </div>
            <p className="mt-5 text-[12px] text-[#5F6368]">
              Android 8.0+ · 与历史版本同签名可直接覆盖安装 ·{' '}
              <a href="https://github.com/stone2010/chat/releases" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-[#1F1F1F]">查看历史版本</a>
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-black/[0.07] bg-[#F7F6F2]">
        <div className="mx-auto flex max-w-[1240px] flex-col items-start justify-between gap-4 px-5 py-8 text-[12px] text-[#5F6368] sm:flex-row sm:items-center sm:px-8">
          <div className="flex items-center gap-2.5">
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#4D6BFE] text-white"><Icon name="chat_bubble" size={13} filled /></span>
            <span className="font-semibold text-[#1F1F1F]">Chat</span>
            <span>· 为真实对话而设计 · v{appVersion}</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <button onClick={onEnterApp} className="hover:text-[#1F1F1F]">打开网页版</button>
            <a href={downloadUrl} className="hover:text-[#1F1F1F]">下载 APK</a>
            <a href="https://github.com/stone2010/chat" target="_blank" rel="noreferrer" className="hover:text-[#1F1F1F]">GitHub 仓库</a>
            <span>Powered by Supabase</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
