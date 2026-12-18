import type { GamingOptions } from './gamingMode';
import { useSyncExternalStore } from 'react';
import type { GameCard, MatchDetails } from './gameApi';

type Bridge = { invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T> };
const bridge = () => (window as Window & { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
export const hasDesktopBridge = () => !!bridge()?.invoke;
export const windowsDetectionAvailable = () => bridge()?.invoke<boolean>('game_detection_available').catch(() => false) ?? Promise.resolve(false);
export function runningExecutables(matches: string[] | null) {
  const native = bridge();
  return native ? native.invoke<string[]>('windows_game_processes', { matches }).catch(() => {
    throw new Error('Process discovery unavailable');
  }) : Promise.reject(new Error('Game detection is unavailable.'));
}

export const supportsPresence = () => bridge()?.invoke('windows_game_presence_v1', { matches: [] }).then(value => value === null, () => false) ?? Promise.resolve(false);
export const readMatch = (matches: string[]) => bridge()?.invoke<MatchDetails | null>('windows_game_presence_v1', { matches }).catch(() => null) ?? null;
export type WindowsGames = { enabled: boolean; bindings: Record<string, GameCard>; hidden: string[]; preferred: string | null; rich?: string[]; gaming?: GamingOptions | null };
const initial: WindowsGames = { enabled: false, bindings: {}, hidden: [], preferred: null };
const changed = 'dosvyazi:windows-games';
const key = (user: string) => `dosvyazi.windows-games.v1.${user}`;
const watch = (react: () => void) => {
  window.addEventListener(changed, react);
  window.addEventListener('storage', react);
  return () => { window.removeEventListener(changed, react); window.removeEventListener('storage', react); };
};
export function useWindowsGames(user: string) {
  const value = useSyncExternalStore(watch, () => localStorage.getItem(key(user)));
  return { serialized: value, settings: value ? JSON.parse(value) as WindowsGames : initial };
}
export function saveWindowsGames(user: string, change: (previous: WindowsGames) => WindowsGames) {
  const value = localStorage.getItem(key(user));
  localStorage.setItem(key(user), JSON.stringify(change(value ? JSON.parse(value) as WindowsGames : initial)));
  window.dispatchEvent(new Event(changed));
}
