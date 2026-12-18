import { useGamingMode } from './gamingMode';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Gamepad2, Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';
import { GameCover, GamePicker } from './GamePicker';
import { collectionKey, getCollection, saveCollection, selectGame } from './gameApi';
import type { ActivityCard, CollectionCard, GameCard, GameList } from './gameApi';
import { useGameActivity } from './useGameActivity';
import { WindowsGameSettings } from './WindowsGameSettings';
import './profileGames.css';

const listLabels = { playing: 'Games I play', wanted: 'Want to play' } as const;

function CurrentGame({ activity }: { activity: ActivityCard }) {
  const { t } = useI18n();
  const { background } = useGamingMode();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (background) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [background]);
  const match = activity.details;
  const seconds = Math.max(0, Math.floor((now - (match?.startedAt ? match.startedAt * 1000 : Date.parse(activity.startedAt))) / 1000));
  const elapsed = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value, index) => String(value).padStart(index === 0 ? 1 : 2, '0')).join(':');
  return <article className="current-game">
    <GameCover game={activity.game} large />
    <div><h3>{activity.game.title}</h3>
      {match && <div className="match-details">
        <strong>{[match.mode, match.map].filter(Boolean).join(' · ')}</strong>
        <div>{[match.phase, match.partySize && t('Party {value}', { value: `${match.partySize}/${match.partyMax}` })].filter(Boolean).join(' · ')}</div>
      </div>}
      <span><Gamepad2 size={16} aria-hidden="true" />{t(match?.startedAt ? 'In match for {value}' : 'Playing for {value}', { value: elapsed })}</span></div>
  </article>;
}

export function ProfileGames({ user, viewer }: { user: string; viewer: string }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const own = user === viewer;
  const collection = useQuery({ queryKey: collectionKey(viewer, user), queryFn: ({ signal }) => getCollection(user, signal) });
  const live = useGameActivity(viewer, [user]);
  const activity = live.isError ? undefined : live.data?.[0];
  const [editing, setEditing] = useState(false);
  const [list, setList] = useState<GameList>('playing');
  const entries = collection.isError ? [] : collection.data ?? [];
  const collectionSave = useMutation({ mutationFn: saveCollection,
    onSuccess: saved => cache.setQueryData(collectionKey(viewer, user), saved) });
  const add = useMutation({ mutationFn: async (game: GameCard) => {
    const selected = await selectGame(game);
    const updated = entries.filter(entry => entry.game.id !== selected.id);
    return saveCollection([...updated, { game: selected, list }]);
  }, onSuccess: saved => {
    cache.setQueryData(collectionKey(viewer, user), saved);
    setEditing(false);
  } });
  const busy = collectionSave.isPending || add.isPending;
  function move(entry: CollectionCard, direction: -1 | 1) {
    const group = entries.filter(item => item.list === entry.list);
    const neighbor = group[group.indexOf(entry) + direction];
    if (!neighbor) return;
    collectionSave.mutate(entries.map(item => item === entry ? neighbor : item === neighbor ? entry : item));
  }
  if (!own && entries.length === 0 && !activity && !collection.isError && !live.isError) return null;
  return <section className="profile-games" aria-label={t('Games')} id="profile-games" tabIndex={-1}>
    <div className="profile-games-heading"><h2>{t('Games')}</h2>{own && <button className="secondary-button" type="button" disabled={!collection.data || busy}
      onClick={() => { add.reset(); setEditing(!editing); }}><Plus size={16} aria-hidden="true" />{t('Add game')}</button>}</div>
    {collection.isPending && own && <p role="status">{t('Loading games…')}</p>}
    {collection.isError && <p role="alert">{t(collection.error.message)} <button type="button" className="link-button" onClick={() => void collection.refetch()}>{t('Try again')}</button></p>}
    {editing && <div className="game-editor">
      <label>{t('Add to list')}<select value={list} onChange={event => setList(event.target.value as GameList)}>
        {Object.entries(listLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
      </select></label>
      <GamePicker user={viewer} choose={game => add.mutate(game)} disabled={busy} />
      {add.error && <p role="alert">{t(add.error.message)}</p>}
      <button className="link-button" type="button" onClick={() => setEditing(false)}>{t('Cancel')}</button>
    </div>}
    {collectionSave.error && <p role="alert">{t(collectionSave.error.message)}</p>}
    {(activity || live.isError) && <section className="game-activity-profile">
      <h3>{t('Current game')}</h3>
      {live.isError && <p role="alert">{t('Game activity is unavailable.')} <button type="button" className="link-button" onClick={() => void live.refetch()}>{t('Try again')}</button></p>}
      {activity && <CurrentGame key={activity.id} activity={activity} />}
    </section>}
    {own && <WindowsGameSettings user={viewer} activity={activity} recent={entries.map(entry => entry.game)} />}
    {(['playing', 'wanted'] as const).map(category => {
      const group = entries.filter(entry => entry.list === category);
      if (!group.length) return null;
      return <section key={category}><h3>{t(listLabels[category])}</h3><ul className="game-collection">
        {group.map((entry, index) => <li key={entry.game.id}>
          <div className="game-collection-title"><GameCover game={entry.game} /><span>{entry.game.title}{entry.game.year ? <small>{entry.game.year}</small> : null}</span></div>
          {own && <div className="game-collection-actions">
            <button type="button" className="icon-button" disabled={busy || index === 0} title={t('Move game up')} aria-label={t('Move game up')} onClick={() => move(entry, -1)}><ArrowUp size={16} /></button>
            <button type="button" className="icon-button" disabled={busy || index === group.length - 1} title={t('Move game down')} aria-label={t('Move game down')} onClick={() => move(entry, 1)}><ArrowDown size={16} /></button>
            <button type="button" className="link-button" disabled={busy} onClick={() => collectionSave.mutate([...entries.filter(item => item !== entry),
              { ...entry, list: category === 'playing' ? 'wanted' : 'playing' }])}>{t(category === 'playing' ? 'Move to Want to play' : 'Move to Games I play')}</button>
            <button type="button" className="icon-button" disabled={busy} title={t('Remove game')} aria-label={t('Remove game')} onClick={() => collectionSave.mutate(entries.filter(item => item !== entry))}><X size={16} /></button>
          </div>}
        </li>)}
      </ul></section>;
    })}
  </section>;
}
