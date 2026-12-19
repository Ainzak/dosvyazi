import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AudioLines, CircleDollarSign, Drum, PartyPopper, Sparkles, Timer, TrendingDown, X } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';
import type { VoiceClient, VoiceSnapshot } from './VoiceClient';
import { useMutation, useQuery } from '@tanstack/react-query';
import { boardPath } from '../../api/voice';
import { callApi, readJson, mutateApi } from '../../api/http';
import type { components } from '../../api/schema';
import { ClipEditor } from './ClipEditor';
import './soundboard.css';

const pads = [
  ['victory', 'Victory', PartyPopper], ['coin', 'Coin', CircleDollarSign], ['magic', 'Magic', Sparkles],
  ['drum', 'Drum', Drum], ['oops', 'Oops', TrendingDown], ['countdown', 'Countdown', Timer]
] as const;

export function Soundboard({ client, state }: { client: VoiceClient; state: VoiceSnapshot }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [remove, setRemove] = useState('');
  const path = boardPath(state.community!, state.channel ?? state.community!);
  const list = useQuery({ queryKey: ['soundboard', state.identity, path], enabled: open, gcTime: 0,
    queryFn: async ({ signal }) => readJson<components['schemas']['SoundList']>(await callApi(path, { signal })) });
  const drop = useMutation({ mutationFn: (id: string) => mutateApi(path + '/' + id, 'DELETE'),
    onSuccess: () => { setRemove(''); void list.refetch(); } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [last, setLast] = useState('');
  const [readyAt, setReadyAt] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const interval = useRef<number | undefined>(undefined);
  useEffect(() => () => clearInterval(interval.current), []);
  function countdown(until: number) {
    clearInterval(interval.current);
    const tick = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setRemaining(left);
      if (!left) clearInterval(interval.current);
    };
    interval.current = window.setInterval(tick, 250);
    tick();
  }
  async function send(effect: string, label: string) {
    setBusy(true); setError(''); setLast('');
    try {
      const until = await client.sendEffect(effect);
      setReadyAt(until);
      if (dialog.current?.open) countdown(until);
      setLast(label);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Voice service is unavailable. Try again shortly.'); }
    finally { setBusy(false); }
  }
  return <>
    <button className="icon-button" type="button" aria-label={t('Soundboard')} title={t('Soundboard')}
      onClick={() => { setOpen(true); dialog.current?.showModal(); countdown(readyAt); }}><AudioLines size={20} /></button>
    {createPortal(<dialog className="soundboard" aria-label={t('Soundboard')} ref={dialog} onClose={() => { setOpen(false); setEditing(false); setRemove(''); clearInterval(interval.current); }}>
      <header><h2>{t('Soundboard')}</h2><button className="icon-button" type="button" aria-label={t('Close')} onClick={() => dialog.current?.close()}><X size={20} /></button></header>
      {editing ? <ClipEditor output={state.output} deafened={state.deafened} url={path} close={() => { setEditing(false); void list.refetch(); }} /> : <>
      <p>{t('Tap a sound to play it for the voice channel.')}</p>
      <div className="sound-pads">{pads.map(([effect, label, Icon]) =>
        <button type="button" key={effect} disabled={!state.canSpeak || state.deafened || busy || remaining > 0}
          onClick={() => void send(effect, label)}><Icon aria-hidden="true" size={24} />{t(label)}</button>)}</div>
      <h3>{t('Community sounds')}{list.data?.canManage && <small> · {list.data.items.length}/32</small>}</h3>
      {list.isPending && <p>{t('Loading…')}</p>}
      {list.isError && <button className="secondary-button" onClick={() => void list.refetch()}>{t('Try again')}</button>}
      {list.data?.items.length === 0 && <p>{t('No community sounds yet.')}</p>}
      {list.data?.items.map(item => <div key={item.id} className="clip-row">
        <button type="button" className="secondary-button" disabled={!state.canSpeak || state.deafened || busy || remaining > 0}
          onClick={() => void send(item.id.replaceAll('-', ''), item.name)}>{item.name}</button>
        {list.data.canManage && (remove === item.id ? <>
          <button type="button" className="secondary-button" disabled={drop.isPending} onClick={() => drop.mutate(item.id)}>{t('Confirm deletion')}</button>
          <button type="button" className="secondary-button" onClick={() => setRemove('')}>{t('Cancel')}</button></> :
          <button type="button" className="secondary-button" onClick={() => setRemove(item.id)}>{t('Delete')}</button>)}
      </div>)}
      {drop.isError && <p role="alert">{t(drop.error.message)}</p>}
      {list.data?.canManage && <button className="secondary-button" onClick={() => setEditing(true)}>{t('Add sound')}</button>}
      <p role="status">{!state.canSpeak ? t('Listen only. SpeakVoice is denied.') : state.deafened ? t('Enable audio to play sounds.') :
        remaining ? t('Next sound in {value} s', { value: String(remaining) }) : last ? t('Played {value}', { value: t(last) }) : t('One sound every 5 seconds.')}</p>
      {error && <p role="alert">{t(error)}</p>}
      <label><input type="checkbox" checked={state.soundboard} onChange={event => client.enableBoard(event.target.checked)} />{t('Hear soundboard effects on this device')}</label>
      </>}
    </dialog>, document.body)}
  </>;
}
