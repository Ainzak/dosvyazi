import type { ConnectionStats } from './connectionStats';

export type VideoPolicy = 'all' | 'screen' | 'none';
export type MediaLimits = { adaptive: boolean; budgetMiB: number };
export const unrestricted = { adaptive: false, budgetMiB: 0 };
const storageKey = 'dosvyazi-media-limits';
export function validBudget(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 1048576;
}
export function loadLimits(): MediaLimits {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return { adaptive: saved.adaptive === true, budgetMiB: validBudget(saved.budgetMiB) ? saved.budgetMiB : 0 };
  } catch { return unrestricted; }
}
export function saveLimits(value: MediaLimits) {
  try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* Session only. */ }
}

export const usedMiB = (stats: ConnectionStats) => (stats.sentBytes + stats.receivedBytes) / 1048576;
export const hourlyMiB = (stats: ConnectionStats) => stats.status !== 'ready' || stats.sendBps === null || stats.receiveBps === null
  ? null : (stats.sendBps + stats.receiveBps) * 3600 / 8 / 1048576;

// At two seconds per sample, require ~6 s of sustained loss and ~16 s of recovery per step.
export class AdaptiveMedia {
  private bad = 0;
  private good = 0;
  private quiet = 0;
  private step = 0;
  private last: number | null = null;

  sample(stats: ConnectionStats, enabled: boolean, noTracks = false) {
    if (!enabled) return;
    const usable = stats.status === 'ready' || (noTracks && stats.status === 'waiting');
    if (stats.sampledAt === null || !usable || this.last !== null && stats.sampledAt - this.last > 6000)
      this.bad = this.good = this.quiet = 0;
    if (stats.sampledAt === null || !usable || this.last === stats.sampledAt) return;
    this.last = stats.sampledAt;
    const loss = stats.lossPercent;
    this.bad = loss !== null && loss >= 5 ? this.bad + 1 : 0;
    this.good = loss !== null && loss <= 1 ? this.good + 1 : 0;
    // With no active speaker, pausing the last video can remove all inbound samples.
    // Probe one stream after a quiet period. Missing reports never count as recovery.
    this.quiet = loss === null && stats.receiveBps === 0 && this.step > 0 ? this.quiet + 1 : 0;
    if (this.bad >= 3 || this.good >= 8 || this.quiet >= 15) {
      this.step = Math.min(2, Math.max(0, this.step + (this.bad >= 3 ? 1 : -1)));
      this.bad = this.good = this.quiet = 0;
    }
  }

  resolve(manual: VideoPolicy, limits: MediaLimits, stats: ConnectionStats) {
    const overBudget = limits.budgetMiB > 0 && usedMiB(stats) >= limits.budgetMiB;
    const level = limits.adaptive ? this.step : 0;
    const effective: VideoPolicy = overBudget || level === 2 || manual === 'none' ? 'none'
      : level === 1 ? 'screen' : manual;
    return { effective, overBudget };
  }
}
