import { gamingMode, setGamingMode } from './gamingMode';
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSession } from '../accounts/useSession';
import { ApiError } from '../../api/http';
import { reportMatch } from './gameApi';
import { readMatch } from './windowsGames';
import { activityKey, getActivity, getGameRules, renewActivity, reportDetectedGame, stopActivity } from './gameApi';
import type { ActivityCard, GameCard } from './gameApi';
import { hasDesktopBridge, runningExecutables, useWindowsGames, windowsDetectionAvailable } from './windowsGames';
import type { WindowsGames } from './windowsGames';

type PublisherState = { owned: ActivityCard | undefined; nextLease: number; nextStart: number; selected: string | undefined };

function Publisher({ user }: { user: string }) {
  const { serialized } = useWindowsGames(user);
  const cache = useQueryClient();
  useEffect(() => {
    const lifetime = new AbortController();
    const signal = lifetime.signal;
    const slot = `dosvyazi.game-activity.${user}`;
    const stored = sessionStorage.getItem(slot);
    const settings = serialized ? JSON.parse(serialized) as WindowsGames : undefined;
    if (!settings?.enabled) {
      if (stored) void stopActivity(stored, signal).then(() => {
        if (sessionStorage.getItem(slot) === stored) sessionStorage.removeItem(slot);
        return cache.invalidateQueries({ queryKey: activityKey(user) });
      }).catch(() => { /* An unreachable lease expires after its last renewal. */ });
      if (!settings?.gaming) return () => lifetime.abort();
    }
    const { bindings, hidden, preferred } = settings;
    const rich = settings.rich ?? [];
    let detected = false;
    let unavailable = false;
    function refreshMode(event?: Event) {
      const background = document.hidden || event?.type === 'blur' || (event?.type !== 'focus' && !document.hasFocus());
      const options = detected ? settings?.gaming ?? null : null;
      if (options && background && !gamingMode().background) {
        for (const kind of ['game-search', 'game-activity', 'game-collection']) {
          cache.removeQueries({ queryKey: ['private', user, kind], type: 'inactive', fetchStatus: 'idle',
            predicate: query => query.getObserversCount() === 0 });
        }
      }
      setGamingMode(options, background, unavailable);
    }
    window.addEventListener('blur', refreshMode);
    window.addEventListener('focus', refreshMode);
    document.addEventListener('visibilitychange', refreshMode);
    const state: PublisherState = { owned: undefined, selected: undefined, nextLease: 0, nextStart: 0 };
    let timer: ReturnType<typeof setTimeout>;
    let rules: Record<string, GameCard> | undefined;
    const readOwn = async () => (await getActivity([user], signal))[0];
    const invalidate = () => void cache.invalidateQueries({ queryKey: activityKey(user) });
    const clear = async (id: string) => {
      await stopActivity(id, signal);
      state.owned = undefined;
      if (sessionStorage.getItem(slot) === id) sessionStorage.removeItem(slot);
      invalidate();
    };
    // A lost response can mean a successful write. Re-read before deciding that a clear is unnecessary.
    let uncertain = false;
    async function syncDetails(card: ActivityCard) {
      if (uncertain) {
        const current = await readOwn();
        uncertain = false;
        if (current?.id !== card.id) { state.owned = undefined; return; }
        state.owned = card = current;
      }
      if (card.presenceRevision === undefined || !card.game.id || signal.aborted) return;
      const details = rich.includes(card.game.id) ? await readMatch(Object.keys(rules!).filter(name => rules![name]?.id === card.game.id)) : null;
      if (signal.aborted || JSON.stringify(details) === JSON.stringify(card.details ?? null)) return;
      try {
        await reportMatch(card, details, signal);
        state.owned = { ...card, details, presenceRevision: card.presenceRevision + 1 };
        invalidate();
      } catch (error) {
        uncertain = true;
        throw error;
      }
    }
    async function tick() {
      try {
        let names: string[];
        try {
          rules ??= { ...Object.fromEntries((await getGameRules(signal)).map(rule => [rule.executable, rule.game])), ...bindings };
          if (signal.aborted) return;
          names = await runningExecutables(Object.keys(rules));
        } catch {
          if (!signal.aborted && settings?.gaming) {
            detected = false;
            unavailable = true;
            refreshMode();
          }
          return;
        }
        unavailable = false;
        const running = new Set(names.map(name => rules![name]?.id).filter((id): id is string => !!id));
        if (signal.aborted) return;
        detected = running.size > 0;
        refreshMode();
        if (!settings?.enabled) return;
        if (stored && state.nextLease === 0 && !state.owned) {
          const current = await readOwn();
          if (current?.id === stored) state.owned = current;
          state.nextLease = Date.now();
        }
        const eligible = [...running].filter(id => !hidden.includes(id));
        const previous = state.selected;
        const retained = state.owned?.game.id ?? previous;
        const selected = preferred && eligible.includes(preferred) ? preferred :
          retained && eligible.includes(retained) ? retained : eligible[0];
        state.selected = selected;
        const now = Date.now();
        if (state.owned && !eligible.includes(state.owned.game.id ?? '')) await clear(state.owned.id);
        if (!selected) return;
        if (state.owned?.game.id === selected) {
          if (now < state.nextLease) return await syncDetails(state.owned);
          try {
            await renewActivity(state.owned.id, signal);
            state.owned = { ...state.owned, expiresAt: new Date(now + 180_000).toISOString() };
            state.nextLease = now + 60_000;
            await syncDetails(state.owned);
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 404) throw error;
            state.owned = undefined;
            sessionStorage.removeItem(slot);
            state.nextStart = now + 10_000;
          }
          return;
        }
        if (previous === selected && now < state.nextStart) return;
        state.nextStart = now + 60_000;
        const current = await readOwn();
        if (current && current.id !== state.owned?.id) return;
        const id = crypto.randomUUID();
        sessionStorage.setItem(slot, id);
        state.owned = await reportDetectedGame(selected, id, current?.id ?? null, signal);
        state.nextLease = now + 60_000;
        invalidate();
        await syncDetails(state.owned);
      } catch {
        // Keep the last confirmed activity and retry after transient errors. The server lease expires independently.
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void tick(), 10_000);
      }
    }
    timer = setTimeout(() => void tick(), 0);
    return () => {
      lifetime.abort();
      clearTimeout(timer);
      window.removeEventListener('blur', refreshMode);
      window.removeEventListener('focus', refreshMode);
      document.removeEventListener('visibilitychange', refreshMode);
      setGamingMode(null);
    };
  }, [cache, serialized, user]);
  return null;
}

export function WindowsGamePublisher() {
  const user = useSession().data?.id;
  const native = useQuery({ queryKey: ['windows-game-detection'], queryFn: windowsDetectionAvailable, enabled: !!user && hasDesktopBridge(), staleTime: Infinity });
  return user && native.data ? <Publisher key={user} user={user} /> : null;
}
