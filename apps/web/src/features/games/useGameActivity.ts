import { useGamingMode } from './gamingMode';
import { HubConnectionBuilder } from '@microsoft/signalr';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { activityKey, collectionKey, getActivity } from './gameApi';

export function useGameActivity(viewer: string, subjects: Iterable<string>) {
  const { background } = useGamingMode();
  const list = [...new Set(subjects)].sort().slice(0, 101).join(',');
  const users = useMemo(() => list ? list.split(',') : [], [list]);
  const [watching, setWatching] = useState('');
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...activityKey(viewer), list],
    queryFn: ({ signal }) => getActivity(users, signal),
    enabled: !background && !!viewer && users.length > 0,
    refetchInterval: watching === list ? false : 15_000,
  });
  useEffect(() => {
    if (!viewer || users.length === 0) return;
    if (background) {
      // Re-read collections after any visibility changes missed while disconnected.
      return () => {
        for (const id of users) void client.invalidateQueries({ queryKey: collectionKey(viewer, id) });
      };
    }
    let disposed = false;
    let restart: ReturnType<typeof setTimeout>;
    let refresh: ReturnType<typeof setTimeout>;
    const visibilityChanged = new Set<string>();
    const connection = new HubConnectionBuilder().withUrl('/hubs/game-activity').withAutomaticReconnect().build();
    const invalidate = () => client.invalidateQueries({ queryKey: [...activityKey(viewer), list], exact: true });
    function scheduleRefresh(subject: string, visibility: boolean) {
      if (disposed || !users.includes(subject)) return;
      if (visibility) visibilityChanged.add(subject);
      clearTimeout(refresh);
      refresh = setTimeout(() => {
        void invalidate();
        for (const id of visibilityChanged) void client.invalidateQueries({ queryKey: collectionKey(viewer, id) });
        visibilityChanged.clear();
      }, 80);
    }
    connection.on('GameActivityChanged', (subject: string) => scheduleRefresh(subject, false));
    connection.on('GameVisibilityChanged', (subject: string) => scheduleRefresh(subject, true));
    async function subscribe() {
      try {
        await connection.invoke('Watch', users);
        if (disposed) return;
        setWatching(list);
        await invalidate();
      } catch {
        if (!disposed) setWatching('');
      }
    }
    async function connect() {
      try {
        await connection.start();
        if (!disposed) await subscribe();
      } catch {
        if (!disposed) restart = setTimeout(() => void connect(), 10_000);
      }
    }
    connection.onreconnecting(() => {
      if (disposed) return;
      setWatching('');
      void invalidate();
    });
    connection.onreconnected(subscribe);
    connection.onclose(() => {
      if (disposed) return;
      setWatching('');
      restart = setTimeout(() => void connect(), 10_000);
    });
    // Let an immediately discarded mount finish before opening a socket.
    restart = setTimeout(() => void connect(), 0);
    return () => {
      disposed = true;
      clearTimeout(restart);
      clearTimeout(refresh);
      void connection.stop();
    };
  }, [background, client, list, users, viewer]);

  const firstExpiry = query.data?.reduce((deadline, activity) => Math.min(deadline, Date.parse(activity.expiresAt)), Infinity);
  useEffect(() => {
    if (background || firstExpiry === undefined || !Number.isFinite(firstExpiry)) return;
    const timer = setTimeout(() => void client.invalidateQueries({ queryKey: [...activityKey(viewer), list], exact: true }),
      Math.max(1000, firstExpiry - Date.now() + 100));
    return () => clearTimeout(timer);
  }, [background, client, viewer, list, firstExpiry, query.dataUpdatedAt]);
  return query;
}
