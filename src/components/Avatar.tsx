import React from 'react';
import { Users } from 'lucide-react';

interface AvatarProps {
  name: string;
  color?: string;
  size?: number;
  online?: boolean;
  group?: boolean;
  className?: string;
}

const PALETTE = ['#2E52FF', '#7C3AED', '#059669', '#D97706', '#DB2777', '#0891B2', '#DC2626'];

export function colorFromName(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

export const Avatar: React.FC<AvatarProps> = ({ name, color, size = 48, online, group, className = '' }) => {
  const base = color || colorFromName(name || 'C');
  const initial = (name || 'U').trim().slice(0, 1).toUpperCase();
  const dotSize = Math.max(11, Math.round(size * 0.26));
  return (
    <div className={`relative shrink-0 select-none ${className}`} style={{ width: size, height: size }}>
      <div
        className="flex items-center justify-center font-semibold text-white"
        style={{
          width: size,
          height: size,
          borderRadius: group ? size * 0.32 : size * 0.36,
          fontSize: size * 0.38,
          background: group
            ? 'linear-gradient(135deg, #27272A 0%, #3F3F46 100%)'
            : `linear-gradient(135deg, ${base} 0%, ${base}CC 100%)`,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18)',
        }}
      >
        {group ? <Users size={size * 0.44} strokeWidth={2.1} /> : initial}
      </div>
      {online !== undefined && (
        <span
          className="absolute rounded-full ring-[2.5px]"
          style={{
            width: dotSize,
            height: dotSize,
            right: -1,
            bottom: -1,
            background: online ? '#22C55E' : 'var(--text-3)',
            ['--tw-ring-color' as string]: 'var(--surface)',
            boxShadow: '0 0 0 2px var(--surface)',
          }}
        />
      )}
    </div>
  );
};
