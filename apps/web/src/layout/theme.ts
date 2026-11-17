export type Theme = 'classic' | 'graphite';
const storageKey = 'dosvyazi.theme';

export function storedTheme(): Theme {
  try { return localStorage.getItem(storageKey) === 'graphite' ? 'graphite' : 'classic'; } catch { return 'classic'; }
}
/** Applied before React renders so the first paint already uses the chosen colours. */
export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}
export function saveTheme(theme: Theme) {
  applyTheme(theme);
  try { localStorage.setItem(storageKey, theme); } catch { /* The theme still applies for this page. */ }
}
