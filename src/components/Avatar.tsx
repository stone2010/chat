import React, { useEffect, useState } from 'react';
import { Icon } from './Icon';

interface AvatarProps {
  name: string;
  color?: string;
  size?: number;
  online?: boolean;
  group?: boolean;
  url?: string | null;
  className?: string;
}

// Google tonal avatar palette (pastel container + dark tone, looks good in light & dark)
const GOOGLE_PAIRS = [
  { bg: '#d3e3fd', fg: '#041e49' },
  { bg: '#ceead6', fg: '#0d652d' },
  { bg: '#feefc3', fg: '#7a5901' },
  { bg: '#e9d2fd', fg: '#3c1a5b' },
  { bg: '#fad2cf', fg: '#8c1d18' },
  { bg: '#c2e7ff', fg: '#001e32' },
  { bg: '#fad2e9', fg: '#5b1142' },
  { bg: '#d4f5f4', fg: '#004d4c' },
];

export function colorFromName(name: string): string {
  return pairFromName(name).bg;
}

function pairFromName(name: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return GOOGLE_PAIRS[Math.abs(h) % GOOGLE_PAIRS.length];
}

export const Avatar: React.FC<AvatarProps> = ({ name, size = 48, online, group, url, className = '' }) => {
  const pair = pairFromName(name || 'C');
  const initial = (name || 'U').trim().slice(0, 1).toUpperCase();
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [url]);

  return (
    <div className={`relative shrink-0 select-none ${className}`} style={{ width: size, height: size }}>
      {url && !imgFailed ? (
        <img
          src={url}
          alt={name}
          onError={() => setImgFailed(true)}
          className="rounded-full object-cover"
          style={{ width: size, height: size }}
        />
      ) : (
        <div
          className={`flex items-center justify-center rounded-full font-medium ${group ? 'bg-md-sel text-md-on-sel' : ''}`}
          style={{
            width: size,
            height: size,
            fontSize: Math.round(size * 0.4),
            ...(group ? {} : { backgroundColor: pair.bg, color: pair.fg }),
          }}
        >
          {group ? <Icon name="group" size={Math.round(size * 0.52)} /> : initial}
        </div>
      )}
      {online && (
        <span
          className="absolute rounded-full bg-[#1e8e3e]"
          style={{
            width: Math.max(11, Math.round(size * 0.24)),
            height: Math.max(11, Math.round(size * 0.24)),
            right: -1,
            bottom: -1,
            boxShadow: '0 0 0 2.5px var(--md-surface)',
          }}
        />
      )}
    </div>
  );
};
