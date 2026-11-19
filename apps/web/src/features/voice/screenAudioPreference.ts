import { useSyncExternalStore } from 'react';

/** "Include screen audio when available", shared by the settings window and the share button. */
const key = 'dosvyazi-screen-audio';
const listeners = new Set<() => void>();
let session: boolean | null = null;

function read() {
  if (session !== null) return session;
  try { return localStorage.getItem(key) === 'true'; } catch { return false; }
}
export function setScreenAudioPreference(value: boolean) {
  session = value;
  try { localStorage.setItem(key, String(value)); } catch { /* The choice still applies for this page. */ }
  listeners.forEach(listener => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useScreenAudioPreference = () => useSyncExternalStore(subscribe, read);
