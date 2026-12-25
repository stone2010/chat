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

// Muted, low-saturation solid colors (no gradients)
const MUTED_PALETTE = ['#5E7A94', '#7B6C87', '#5B8A72', '#AC7A60', '#7C8170', '#4E808A', '#936C78', '#6E7787'];

export function colorFromName(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return MUTED_PALETTE[Math.abs(h) % MUTED_PALETTE.length];
}

export const Avatar: React.FC<AvatarProps> = ({ name, color, size = 48, online, group, className = '' }) => {
  const base = group ? '#7C8B84' : MUTED_PALETTE.includes(color || '') ? color! : colorFromName(name || 'C');
  const initial = (name || 'U').trim().slice(0, 1);
  return (
    <div className={`relative shrink-0 select-none ${className}`} style={{ width: size, height: size }}>
      <div
        className="flex items-center justify-center font-normal text-white"
        style={{
          width: size,
          height: size,
          borderRadius: Math.max(6, Math.round(size * 0.19)),
          fontSize: Math.round(size * 0.38),
          backgroundColor: base,
        }}
      >
        {group ? <Users size={Math.round(size * 0.48)} strokeWidth={1.8} /> : initial}
      </div>
      {online !== undefined && online && (
        <span
          className="absolute rounded-full"
          style={{
            width: Math.max(10, Math.round(size * 0.22)),
            height: Math.max(10, Math.round(size * 0.22)),
            right: -2,
            bottom: -2,
            background: '#34C759',
            boxShadow: '0 0 0 2px var(--surface)',
          }}
        />
      )}
    </div>
  );
};
