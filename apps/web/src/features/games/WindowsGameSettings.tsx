import { useGamingMode } from './gamingMode';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../i18n/LocaleContext';
import { activityKey, getGameRules, selectGame, stopActivity } from './gameApi';
import type { ActivityCard, GameCard } from './gameApi';
import { GamePicker } from './GamePicker';
import { supportsPresence } from './windowsGames';
import { hasDesktopBridge, runningExecutables, saveWindowsGames, useWindowsGames, windowsDetectionAvailable } from './windowsGames';

export function WindowsGameSettings({ user, activity, recent }: { user: string; activity: ActivityCard | undefined; recent: GameCard[] }) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const { settings } = useWindowsGames(user);
  const mode = useGamingMode();
  const detecting = !!settings.gaming || settings.enabled;
  const presence = useQuery({ queryKey: ['game-presence-v1'], queryFn: supportsPresence, enabled: hasDesktopBridge(), staleTime: Infinity });
  const available = useQuery({ queryKey: ['windows-game-detection'], queryFn: windowsDetectionAvailable, enabled: hasDesktopBridge(), staleTime: Infinity });
  const rules = useQuery({ queryKey: ['private', user, 'windows-game-rules'], queryFn: ({ signal }) => getGameRules(signal), enabled: !!available.data });
  const [binding, setBinding] = useState(false);
  const [process, setProcess] = useState('');
  const inventory = useMutation({ mutationFn: () => runningExecutables(null), onSuccess: names => setProcess(names[0] ?? '') });
  const bind = useMutation({ mutationFn: selectGame, onSuccess: game => {
    saveWindowsGames(user, previous => ({ ...previous, bindings: { ...previous.bindings, [process]: game } }));
    setBinding(false);
  } });
  const stop = useMutation({ mutationFn: (id: string) => stopActivity(id),
    onSuccess: () => cache.invalidateQueries({ queryKey: activityKey(user) }) });
  if (!available.data) return null;
  const games = [...new Map([...(rules.data ?? []).map(rule => rule.game), ...Object.values(settings.bindings)].map(game => [game.id, game])).values()];
  return <details className="game-windows-settings"><summary>{t('Windows game detection')}</summary>
    <fieldset className="gaming-options">
      <legend>{t('Gaming mode')}</legend>
      <label className="game-check"><input type="checkbox" checked={!!settings.gaming} onChange={event => {
        const enabled = event.target.checked;
        saveWindowsGames(user, old => ({ ...old, gaming: enabled ? {} : null }));
      }} />{t('Start automatically when a game is detected')}</label>
      <p className="field-hint">{t('Reduces background updates and animations. Works with game sharing off. Voice and global shortcuts stay active.')}</p>
      {settings.gaming && <>
        <label className="game-check"><input type="checkbox" checked={settings.gaming.quiet ?? true} onChange={event => {
          const quiet = event.target.checked;
          saveWindowsGames(user, old => ({ ...old, gaming: { ...old.gaming, quiet } }));
        }} />{t('Silence other players joining or leaving and hide incoming call banners in the background')}</label>
        <label className="game-check"><input type="checkbox" checked={settings.gaming.micCues ?? true} onChange={event => {
          const micCues = event.target.checked;
          saveWindowsGames(user, old => ({ ...old, gaming: { ...old.gaming, micCues } }));
        }} />{t('Keep microphone cues when voice sounds are enabled')}</label>
        <strong role="status">{t(mode.unavailable ? 'Game detection failed. Retrying automatically…' : mode.active ? 'Gaming mode active' : 'Waiting for a recognized game')}</strong>
      </>}
    </fieldset>
    <label className="game-check"><input type="checkbox" checked={settings.enabled} onChange={event => {
      const enabled = event.target.checked;
      saveWindowsGames(user, previous => ({ ...previous, enabled }));
      if (!enabled && activity) stop.mutate(activity.id);
    }} />{t('Show my running game')}</label>
    <p className="field-hint">{t('Signed-in users can see your current game. Blocked users cannot see it. Process names stay on this device.')}</p>
    {detecting && <div className="game-windows-actions">
      <button className="secondary-button" type="button" onClick={() => { setBinding(true); inventory.mutate(); }}>{t('Link a running game')}</button>
    </div>}
    {binding && detecting && <div className="game-picker">
      {inventory.isPending && <p role="status">{t('Looking for running programs…')}</p>}
      {inventory.data?.length === 0 && <p>{t('No running programs found.')}</p>}
      {inventory.data && inventory.data.length > 0 && <>
        <label>{t('Running program')}<select value={process} disabled={bind.isPending} onChange={event => setProcess(event.target.value)}>
          {inventory.data.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <GamePicker user={user} recent={recent} disabled={bind.isPending || !process} choose={game => bind.mutate(game)} />
      </>}
      {(bind.error || inventory.error) && <p role="alert">{t((bind.error ?? inventory.error)!.message)}</p>}
      <button className="secondary-button" type="button" onClick={() => inventory.mutate()}>{t('Refresh programs')}</button>
      <button className="secondary-button" type="button" onClick={() => setBinding(false)}>{t('Cancel')}</button>
    </div>}
    {stop.error && <p role="alert">{t(stop.error.message)}</p>}
    {settings.enabled && presence.data && <p className="field-hint">{t('Rich Presence shares match details supplied by games, mods or companion apps. Only enable it for games you trust.')}</p>}
    {games.length > 0 && <ul className="game-preferences">{games.map(game => game.id && <li key={game.id}>
      <span>{game.title}</span>
      {settings.enabled && presence.data && !settings.hidden.includes(game.id) && <label className="game-check">
        <input type="checkbox" checked={settings.rich?.includes(game.id) ?? false} onChange={event => {
          const enabled = event.target.checked;
          const id = game.id!;
          saveWindowsGames(user, previous => ({ ...previous, rich: [...(previous.rich ?? []).filter(x => x !== id), ...(enabled ? [id] : [])] }));
        }} />{t('Match details')} · Rich Presence</label>}
      <label className="game-check"><input type="checkbox" checked={settings.hidden.includes(game.id)} onChange={event => {
        const hidden = event.target.checked;
        const id = game.id!;
        saveWindowsGames(user, previous => ({ ...previous, hidden: hidden ? [...previous.hidden, id] : previous.hidden.filter(x => x !== id) }));
      }} />{t('Hide this game')}</label>
      {settings.enabled && !settings.hidden.includes(game.id) && <button type="button" className="link-button" aria-pressed={settings.preferred === game.id}
        onClick={() => saveWindowsGames(user, previous => ({ ...previous, preferred: previous.preferred === game.id ? null : game.id }))}>
        {t(settings.preferred === game.id ? 'Clear preference' : 'Prefer when running')}
      </button>}
    </li>)}</ul>}
    {Object.keys(settings.bindings).length > 0 && <ul className="game-preferences" aria-label={t('Linked games')}>
      {Object.entries(settings.bindings).map(([name, game]) => <li key={name}><span>{game.title} · {name}</span>
        <button type="button" className="link-button" onClick={() => saveWindowsGames(user, previous => {
          const bindings = { ...previous.bindings };
          delete bindings[name];
          return { ...previous, bindings };
        })}>{t('Remove link')}</button></li>)}
    </ul>}
  </details>;
}
