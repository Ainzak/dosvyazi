import { callApi, mutateApi, readJson } from '../../api/http';

const catalog = '/api/v1/games';
const profile = '/api/v1/profile-games';

export type GameCard = { id: string | null; title: string; year: number | null; thumbnail: string | null; cover: string | null; igdbId: number | null };
export type GameList = 'playing' | 'wanted';
export type CollectionCard = { game: GameCard; list: GameList };
export type MatchDetails = { mode: string | null; map: string | null; phase: string | null; partySize: number | null; partyMax: number | null; startedAt: number | null };
export type ActivityCard = { userId: string; id: string; game: GameCard; startedAt: string; expiresAt: string; details?: MatchDetails | null; presenceRevision?: number };
export const reportMatch = (card: ActivityCard, details: MatchDetails | null, signal: AbortSignal) =>
  mutateApi<void>(`${profile}/me/activity/${card.id}/details`, 'PUT', { gameId: card.game.id, revision: card.presenceRevision, details }, signal);
export type GameRule = { executable: string; game: GameCard };

export const gameSearch = (query: string, signal: AbortSignal) =>
  callApi(`${catalog}?q=${encodeURIComponent(query)}`, { signal }).then(readJson<{ games: GameCard[]; externalAvailable: boolean }>);
export function selectGame(game: GameCard) {
  if (game.id) return Promise.resolve(game);
  return mutateApi<GameCard>(catalog, 'POST', game.igdbId ? { igdbId: game.igdbId } : { title: game.title });
}
export const getGameRules = (signal: AbortSignal) => callApi(`${catalog}/windows-rules`, { signal }).then(readJson<GameRule[]>);
export const collectionKey = (viewer: string, user: string) => ['private', viewer, 'game-collection', user] as const;
export const getCollection = (user: string, signal: AbortSignal) => callApi(`${profile}/${user}`, { signal }).then(readJson<CollectionCard[]>);
export const saveCollection = (entries: CollectionCard[]) => mutateApi<CollectionCard[]>(`${profile}/me`, 'PUT', {
  entries: entries.map(entry => ({ gameId: entry.game.id, list: entry.list })),
});

export const activityKey = (viewer: string) => ['private', viewer, 'game-activity'] as const;
export const getActivity = (users: string[], signal: AbortSignal) => {
  const query = new URLSearchParams(users.map(user => ['users', user]));
  return callApi(`${profile}/activity?${query}`, { signal })
    .then(readJson<(ActivityCard & { automatic: boolean })[]>)
    .then(cards => cards.filter(card => card.automatic));
};
export const reportDetectedGame = (gameId: string, id: string, replaces: string | null, signal: AbortSignal) =>
  mutateApi<ActivityCard>(`${profile}/me/activity`, 'PUT', { id, gameId, replaces, automatic: true }, signal);
export const renewActivity = (id: string, signal?: AbortSignal) =>
  mutateApi<void>(`${profile}/me/activity/${id}/lease`, 'PUT', undefined, signal);
export const stopActivity = (id: string, signal?: AbortSignal) =>
  mutateApi<void>(`${profile}/me/activity/${id}?automatic=true`, 'DELETE', undefined, signal);
