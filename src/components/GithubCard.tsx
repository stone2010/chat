import React, { useState } from 'react';
import type { GithubSnapshot, UserProfile } from '../lib/types';

export const GitHubMark: React.FC<{ size?: number; className?: string }> = ({ size = 18, className = '' }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true" className={className}>
    <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.62-.19-1.08-.43-1.31 1.41-.15 2.89-.69 2.89-3.12 0-.69-.24-1.26-.64-1.7.06-.16.28-.81-.06-1.68 0 0-.53-.17-1.73.65a6.02 6.02 0 0 0-3.16 0c-1.2-.82-1.73-.65-1.73-.65-.34.87-.12 1.52-.06 1.68-.4.44-.64 1.01-.64 1.7 0 2.42 1.48 2.96 2.89 3.12-.18.2-.34.55-.34 1.07 0 .38.01.68.01.96-.27.12-1.07.37-1.56-.3-.29-.4-.79-1.11-1.58-1.15-.43-.01-.43.66.03.97.62.44 1.07 1.34 1.5 1.68.47.38 1.37.32 2.23.25v1.53c0 .26-.17.43-.5.42A8.01 8.01 0 0 1 0 8c0-4.42 3.58-8 8-8z" />
  </svg>
);

function activityLevel(v: number, max: number): string {
  if (!v || max <= 0) return '#161b22';
  const ratio = v / max;
  if (ratio <= 0.25) return '#0e4429';
  if (ratio <= 0.5) return '#006d32';
  if (ratio <= 0.75) return '#26a641';
  return '#39d353';
}

export const GithubCard: React.FC<{ profile: UserProfile; compact?: boolean }> = ({ profile, compact }) => {
  const [avatarErrSrc, setAvatarErrSrc] = useState<string | null>(null);
  const data: GithubSnapshot | null | undefined = profile.github_data;
  if (!data) return null;
  const avatarSrc = data.avatar_url || profile.avatar_url || '';

  const activity = data.activity || [];
  const maxAct = Math.max(1, ...activity);
  const repos = data.top_repos || [];
  const langs = data.languages || [];
  const profileUrl = data.html_url || `https://github.com/${profile.github_login || ''}`;

  return (
    <div
      data-testid="github-card"
      className="overflow-hidden rounded-2xl border border-[#30363d] bg-[#0d1117] text-[#c9d1d9] shadow-[0_0_0_1px_rgba(63,185,80,0.08),0_8px_28px_-12px_rgba(0,0,0,0.35)]"
      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace' }}
    >
      {/* Terminal header bar */}
      <div className="flex items-center justify-between gap-2 border-b border-[#21262d] bg-[#161b22] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-[#8b949e]">
          <span className="flex shrink-0 items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f56]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#27c93f]" />
          </span>
          <span className="ml-1 truncate text-[#3fb950]">$ whoami --github</span>
        </div>
        <a
          href={profileUrl}
          target="_blank"
          rel="noreferrer"
          className="flex shrink-0 items-center gap-1 rounded-md bg-[#21262d] px-2 py-0.5 text-[11px] font-semibold text-[#58a6ff] transition hover:bg-[#30363d]"
        >
          <GitHubMark size={13} />
          <span>@{profile.github_login}</span>
        </a>
      </div>

      <div className={compact ? 'p-3.5' : 'p-4'}>
        {/* Identity */}
        <div className="flex items-center gap-3">
          {avatarSrc && avatarErrSrc !== avatarSrc ? (
            <img src={avatarSrc} alt="" onError={() => setAvatarErrSrc(avatarSrc)} className="h-10 w-10 shrink-0 rounded-full border border-[#30363d] bg-[#161b22] object-cover" />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#30363d] bg-[#161b22] text-[#c9d1d9]"><GitHubMark size={22} /></div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-[14px] font-semibold text-[#f0f6fc]">{data.name || profile.github_login}</span>
              <span className="shrink-0 rounded-full border border-[#238636]/50 bg-[#238636]/15 px-1.5 py-0.5 text-[9px] font-medium text-[#3fb950]">
                VERIFIED ID
              </span>
            </div>
            {data.bio ? <p className="mt-0.5 line-clamp-1 text-[11px] text-[#8b949e]">{data.bio}</p> : null}
          </div>
        </div>

        {/* Stats */}
        <div className="mt-3 grid grid-cols-4 gap-1.5 text-center">
          {[
            { label: 'repos', value: data.public_repos },
            { label: 'stars', value: data.total_stars },
            { label: 'followers', value: data.followers },
            { label: 'following', value: data.following },
          ].map((s) => (
            <div key={s.label} className="rounded-lg border border-[#21262d] bg-[#161b22]/80 py-2">
              <div className="text-[15px] font-bold text-[#f0f6fc]">{s.value ?? 0}</div>
              <div className="text-[9px] tracking-wide text-[#8b949e]">{s.label}</div>
            </div>
          ))}
        </div>

        {/* Languages */}
        {langs.length > 0 && (
          <div className="mt-3">
            <div className="mb-1.5 flex items-center justify-between text-[10px] text-[#8b949e]">
              <span>LANGUAGES</span>
              <span>{langs[0].name} {langs[0].percent}%</span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#21262d]">
              {langs.map((l) => (
                <div key={l.name} style={{ width: `${l.percent}%`, backgroundColor: l.color }} title={`${l.name} ${l.percent}%`} />
              ))}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-1 text-[9px] text-[#8b949e]">
              {langs.map((l) => (
                <span key={l.name} className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: l.color }} />
                  {l.name}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Activity heat strip */}
        {activity.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-[10px] text-[#8b949e]">ACTIVITY · LAST 14D</div>
            <div className="grid gap-1" style={{ gridTemplateColumns: 'repeat(14, minmax(0, 1fr))' }}>
              {activity.map((v, i) => (
                <div
                  key={i}
                  title={`${v} contributions`}
                  className="h-3.5 rounded-[3px] border border-[#30363d]/60"
                  style={{ backgroundColor: activityLevel(v, maxAct) }}
                />
              ))}
            </div>
          </div>
        )}

        {/* Top repos */}
        {!compact && repos.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <div className="text-[10px] text-[#8b949e]">TOP REPOSITORIES</div>
            {repos.slice(0, 4).map((r) => (
              <a
                key={r.name}
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="block rounded-lg border border-[#21262d] bg-[#161b22]/60 px-2.5 py-2 transition hover:border-[#58a6ff]/40 hover:bg-[#161b22]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-semibold text-[#58a6ff]">{r.name}</span>
                  <span className="shrink-0 text-[10px] text-[#e3b341]">★ {r.stars}</span>
                </div>
                {r.description && <div className="mt-0.5 truncate text-[10px] text-[#8b949e]">{r.description}</div>}
              </a>
            ))}
          </div>
        )}

        {data.synced_at && (
          <div className="mt-3 border-t border-[#21262d] pt-2 text-right text-[9px] text-[#484f58]">
            synced via GitHub API · {new Date(data.synced_at).toLocaleDateString()}
          </div>
        )}
      </div>
    </div>
  );
};
