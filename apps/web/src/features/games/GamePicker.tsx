import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gamepad2 } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';
import { gameSearch } from './gameApi';
import type { GameCard } from './gameApi';

export function GameCover({ game, large = false }: { game: GameCard; large?: boolean }) {
  const src = large ? game.cover : game.thumbnail;
  const [failed, setFailed] = useState('');
  return <span className={`game-cover${large ? ' game-cover-large' : ''}`} aria-hidden="true">
    {src && failed !== src ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(src)} /> : <Gamepad2 size={20} />}
  </span>;
}

export function GamePicker({ user, choose, disabled, recent = [] }: {
  user: string; choose: (game: GameCard) => void; disabled?: boolean; recent?: GameCard[];
}) {
  const { t } = useI18n();
  const id = useId();
  const [value, setValue] = useState('');
  const [term, setTerm] = useState('');
  const normalized = value.trim();
  useEffect(() => {
    const timer = setTimeout(() => setTerm(normalized), 350);
    return () => clearTimeout(timer);
  }, [normalized]);
  const search = useQuery({ queryKey: ['private', user, 'game-search', term], enabled: term.length >= 2 && normalized === term,
    queryFn: ({ signal }) => gameSearch(term, signal), staleTime: 60_000, retry: false });
  const shown = normalized ? term === normalized ? search.data?.games ?? [] : [] : recent;
  return <div className="game-picker">
    <label htmlFor={id}>{t('Game title')}</label>
    <input id={id} type="search" maxLength={80} value={value} onChange={event => setValue(event.target.value)} />
    {normalized.length >= 2 && term === normalized && (search.isFetching ? <p role="status">{t('Searching games…')}</p> :
      search.isError ? <p role="alert">{t('Game search is unavailable. You can still add a custom title.')}</p> :
        shown.length === 0 ? <p role="status">{t('No matching games.')}</p> : null)}
    {shown.length > 0 && <ul className="game-options">{shown.map(game => <li key={game.id ?? game.igdbId}>
      <button type="button" className="secondary-button game-option" disabled={disabled} onClick={() => choose(game)}>
        <GameCover game={game} /><span>{game.title}{game.year ? <small>{game.year}</small> : null}</span>
      </button>
    </li>)}</ul>}
    {normalized && <button type="button" className="secondary-button" disabled={disabled}
      onClick={() => choose({ id: null, title: normalized, cover: null, thumbnail: null, igdbId: null, year: null })}>{t('Add custom title')}</button>}
  </div>;
}
