import { useSyncExternalStore } from 'react';

export type GamingOptions = { quiet?: boolean; micCues?: boolean };
type Mode = { unavailable: boolean; active: boolean; background: boolean; quiet: boolean; micCues: boolean };
const idle: Mode = { unavailable: false, active: false, background: false, quiet: false, micCues: true };
let mode = idle;
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
export const gamingMode = () => mode;
export const useGamingMode = () => useSyncExternalStore(subscribe, gamingMode);

export function setGamingMode(options: GamingOptions | null, background = false, unavailable = false) {
  const next = options ? { unavailable: false, active: true, background, quiet: options.quiet ?? true, micCues: options.micCues ?? true } : unavailable ? { ...idle, unavailable } : idle;
  if (mode.unavailable === next.unavailable && mode.active === next.active && mode.background === next.background &&
      mode.quiet === next.quiet && mode.micCues === next.micCues) return;
  mode = next;
  document.documentElement.toggleAttribute('data-game-background', next.background);
  for (const notify of listeners) notify();
}

export function allowGameCue(sound: 'soundboard' | 'closing' | 'join' | 'leave' | 'mute' | 'unmute', other: boolean) {
  if (!mode.active || sound === 'closing') return true;
  if (sound === 'mute' || sound === 'unmute') return mode.micCues;
  return !(other && mode.quiet);
}
