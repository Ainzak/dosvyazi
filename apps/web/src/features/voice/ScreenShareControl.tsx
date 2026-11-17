import { useEffect, useId, useRef, useState } from 'react';
import { MonitorUp, Square, Volume2 } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';
import { ScreenQualitySelect } from './MediaQualitySettings';
import type { VoiceClient, VoiceSnapshot } from './VoiceClient';

export function ScreenShareControl({ state, client, audio, changeAudio }: { state: VoiceSnapshot; client: VoiceClient; audio: boolean; changeAudio: (value: boolean) => void }) {
  const { t } = useI18n();
  const title = useId();
  const description = useId();
  const [open, setOpen] = useState(false);
  const [systemAudio, setSystemAudio] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const allowed = state.status === 'Connected' && state.canShareScreen && !state.changingMedia && !!navigator.mediaDevices?.getDisplayMedia;
  useEffect(() => {
    if (open && allowed && !state.sharing) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open, allowed, state.sharing]);
  return <>
    <button ref={trigger} className={`icon-button${state.sharing ? ' is-muted' : ''}`} aria-label={t(state.sharing ? 'Stop sharing' : 'Share screen')} title={t(state.sharing ? 'Stop sharing' : 'Share screen')} aria-pressed={state.sharing} aria-haspopup={state.sharing ? undefined : 'dialog'} disabled={!allowed} onClick={() => {
      if (state.sharing) void client.media('screen', false); else setOpen(true);
    }}>{state.sharing ? <Square size={20} aria-hidden="true" /> : <MonitorUp size={22} aria-hidden="true" />}</button>
    {open && <dialog ref={dialog} className="management-dialog screen-share-dialog" aria-labelledby={title} aria-describedby={description} onClose={() => { setOpen(false); trigger.current?.focus(); }} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) event.currentTarget.close();
    }}>
      <header className="screen-share-heading">
        <span className="screen-share-icon"><MonitorUp size={22} aria-hidden="true" /></span>
        <div><h2 id={title}>{t('Share your screen')}</h2>
          <p id={description}>{t('Choose your settings, then select what to show in the next window.')}</p></div>
      </header>
      <ScreenQualitySelect quality={state.quality.screen} disabled={!!state.changingQuality || state.changingAudio || state.changingNoiseSuppression || state.changingScreenContent} change={quality => void client.quality('screen', quality)} />
      <div className="screen-share-sound">
        <label className="voice-screen-audio"><Volume2 size={18} aria-hidden="true" /><span>{t('Include screen audio when available')}</span><input type="checkbox" checked={audio} onChange={event => changeAudio(event.target.checked)} /></label>
        {audio && <><label>{t('Sound source')}<select aria-label={t('Sound source')} value={systemAudio ? 'system' : 'window'} onChange={event => setSystemAudio(event.target.value === 'system')}><option value="window">{t('Tab or window')}</option><option value="system">{t('Entire system audio')}</option></select></label>
          <p className="field-hint">{t(systemAudio ? 'System audio can include the voices in this call.' : 'Enable audio in the source picker if your selection offers it.')}</p></>}
      </div>
      <div className="settings-actions"><button className="secondary-button" onClick={() => dialog.current?.close()}>{t('Cancel')}</button><button className="primary-button" disabled={!allowed} onClick={() => {
        dialog.current?.close();
        // Keep capture in this click's activation; never await before the browser picker.
        void client.media('screen', true, audio, systemAudio);
      }}>{t('Choose source')}</button></div>
    </dialog>}
  </>;
}
