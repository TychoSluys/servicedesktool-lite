import type { EventColor } from '../types/hub';

const AVATAR_TONES = [
  'bg-[#3B82F6]/20 text-[#93C5FD] border-[#3B82F6]/35',
  'bg-[#8B5CF6]/20 text-[#C4B5FD] border-[#8B5CF6]/35',
  'bg-[#6366F1]/20 text-[#A5B4FC] border-[#6366F1]/35',
  'bg-[#0EA5E9]/20 text-[#7DD3FC] border-[#0EA5E9]/35',
  'bg-[#A855F7]/20 text-[#D8B4FE] border-[#A855F7]/35',
] as const;

export function getAssigneeAvatarTone(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return AVATAR_TONES[0];
  let hash = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash = (hash * 31 + trimmed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  return trimmed.charAt(0).toUpperCase();
}

export interface EventColorMeta {
  id: EventColor;
  label: string;
  swatchClass: string;
  chipClass: string;
}

export const EVENT_COLOR_OPTIONS: EventColorMeta[] = [
  {
    id: 'purple',
    label: 'Paars',
    swatchClass: 'bg-[#8B5CF6]',
    chipClass:
      'bg-[#8B5CF6]/18 text-[#DDD6FE] border-[#8B5CF6]/35 hover:bg-[#8B5CF6]/28 hover:border-[#8B5CF6]/55',
  },
  {
    id: 'blue',
    label: 'Blauw',
    swatchClass: 'bg-[#3B82F6]',
    chipClass:
      'bg-[#3B82F6]/18 text-[#DBEAFE] border-[#3B82F6]/35 hover:bg-[#3B82F6]/28 hover:border-[#3B82F6]/55',
  },
  {
    id: 'indigo',
    label: 'Indigo',
    swatchClass: 'bg-[#6366F1]',
    chipClass:
      'bg-[#6366F1]/18 text-[#E0E7FF] border-[#6366F1]/35 hover:bg-[#6366F1]/28 hover:border-[#6366F1]/55',
  },
  {
    id: 'violet',
    label: 'Violet',
    swatchClass: 'bg-[#A855F7]',
    chipClass:
      'bg-[#A855F7]/18 text-[#F3E8FF] border-[#A855F7]/35 hover:bg-[#A855F7]/28 hover:border-[#A855F7]/55',
  },
  {
    id: 'sky',
    label: 'Lichtblauw',
    swatchClass: 'bg-[#0EA5E9]',
    chipClass:
      'bg-[#0EA5E9]/18 text-[#E0F2FE] border-[#0EA5E9]/35 hover:bg-[#0EA5E9]/28 hover:border-[#0EA5E9]/55',
  },
];

export function getEventColorMeta(color: EventColor): EventColorMeta {
  return EVENT_COLOR_OPTIONS.find((c) => c.id === color) ?? EVENT_COLOR_OPTIONS[0];
}
