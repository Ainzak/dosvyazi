import { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, Maximize2, MonitorUp, Video, Volume2, VolumeX } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { guestHref, voiceHref } from '../../api/voice';
import { useI18n } from '../../i18n/LocaleContext';
import type { VoiceClient, VoiceVideo, VoiceSnapshot } from './VoiceClient';
import { useVideoFullscreen } from './useVideoFullscreen';

function VideoTile({ video, name, focused, focus, stop, busy, receive, allowed, muteAudio, volume, setVolume }: { video: VoiceVideo; name: string; focused: boolean; focus: (button: HTMLButtonElement) => void; stop: () => void; busy: boolean; receive: (enabled: boolean) => void; allowed: boolean; muteAudio: (muted: boolean) => void; volume: number; setVolume: (volume: number) => void }) {
  const { t } = useI18n();
  const element = useRef<HTMLVideoElement>(null);
  const { container: fullscreenContainer, button: fullscreenButton, fullscreen, toggle: toggleFullscreen, keyDown: fullscreenKeyDown } = useVideoFullscreen();
  useEffect(() => {
    const target = element.current;
    const track = video.track;
    if (!target || !track || !video.receiving) return;
    track.attach(target);
    target.muted = true;
    return () => { track.detach(target); target.srcObject = null; };
  }, [video.track, video.receiving]);
  return <figure ref={fullscreenContainer} className={`voice-video-tile${focused ? ' is-focused' : ''}${fullscreen ? ' is-fullscreen' : ''}`} role={fullscreen ? 'dialog' : undefined} aria-modal={fullscreen || undefined} aria-label={fullscreen ? t('{name}: {source}', { name, source: t(video.source === 'screen' ? 'Screen share' : 'Camera') }) : undefined} onKeyDown={fullscreenKeyDown}>
    {video.receiving && video.track ? <video ref={element} autoPlay muted playsInline aria-label={t('{name}: {source}', { name, source: t(video.source === 'screen' ? 'Screen share' : 'Camera') })} /> : <p className="voice-video-placeholder">{t(video.receiving ? 'Waiting for this video' : 'This video is not being received')}</p>}
    <figcaption><span className="voice-video-label">{video.source === 'screen' ? <MonitorUp size={18} aria-hidden="true" /> : <Video size={18} aria-hidden="true" />}<span>{name} · {t(video.source === 'screen' ? 'Screen share' : 'Camera')}{video.local ? t(' · You') : ''}</span></span><div className="voice-video-actions">
      {video.source === 'screen' && !video.local && video.audio !== 'none' && <button className="secondary-button screen-audio-toggle" aria-pressed={video.audioMuted} disabled={!video.receiving} onClick={() => muteAudio(!video.audioMuted)}>
        {video.audioMuted ? <VolumeX size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}{t('Mute screen audio')}
      </button>}
      {video.source === 'screen' && !video.local && video.audio !== 'none' && <label className="stream-volume" title={t('Stream volume: {value}%', { value: volume })}>
        <span className="sr-only">{t('{name} stream volume', { name })}</span>
        <input type="range" min="0" max="100" step="1" value={volume} disabled={!video.receiving || video.audioMuted} aria-label={t('{name} stream volume', { name })} onChange={event => setVolume(Number(event.target.value))} /></label>}
      {!fullscreen && <button className="secondary-button" aria-pressed={focused} onClick={event => focus(event.currentTarget)}><Maximize2 size={16} aria-hidden="true" />{t(focused ? 'Show all videos' : 'Focus video')}</button>}
      <button ref={fullscreenButton} className="secondary-button" aria-pressed={fullscreen} disabled={!fullscreen && (!video.receiving || !video.track)} onClick={toggleFullscreen}>{fullscreen ? <Minimize size={16} aria-hidden="true" /> : <Maximize size={16} aria-hidden="true" />}{t(fullscreen ? 'Exit fullscreen' : 'Open fullscreen')}</button>
      {video.local && <button className="secondary-button stop-local-video" disabled={busy} onClick={stop}>{t(video.source === 'screen' ? 'Stop your screen share' : 'Stop your camera')}</button>}
    </div></figcaption>
    {video.source === 'screen' && <p className={`voice-screen-audio-state${video.audio === 'shared' ? ' is-active' : ''}`} role="status">{t(video.audio === 'shared' ? 'Screen audio is shared' : video.audio === 'paused' ? 'Screen audio is paused' : 'No screen audio is shared')}</p>}
    {!video.local && <label className="voice-receive-toggle"><input type="checkbox" checked={video.receiving} disabled={!allowed} onChange={event => receive(event.target.checked)} />{t('Receive {name}: {source}', { name, source: t(video.source === 'screen' ? 'Screen share' : 'Camera') })}</label>}
  </figure>;
}

export function VoiceVideoPanel({ state, client }: { state: VoiceSnapshot; client: VoiceClient }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const [viewPath, setViewPath] = useState(pathname);
  const [selected, select] = useState<string | null>(null);
  const expanded = state.viewingVideo;
  const trigger = useRef<HTMLButtonElement>(null);
  const focusButton = useRef<HTMLButtonElement | null>(null);
  // Exit the focused view on navigation without detaching the gallery or voice.
  if (viewPath !== pathname) { setViewPath(pathname); select(null); }
  const focused = state.videos.some(video => video.id === selected) ? selected : null;
  useEffect(() => { if (selected && !focused) trigger.current?.focus(); }, [selected, focused]);
  if (state.status !== 'Connected' || state.videos.length === 0) return null;
  // Away from the call page, watched video shrinks to a corner mini-player that keeps playing.
  const callPath = state.community ? (state.guestPage ? guestHref : voiceHref)(state.community, state.channel ?? state.community) : state.conversation ? `/messages/${state.conversation}` : null;
  const away = expanded && !!callPath && pathname !== callPath;
  return <section className={`voice-video-viewer${expanded && focused ? ' is-focused-view' : ''}${away ? ' is-mini-player' : ''}`} aria-label={t('Shared video')} onKeyDown={event => {
    if (event.key !== 'Escape' || !expanded) return;
    event.stopPropagation();
    if (focused) { select(null); focusButton.current?.focus(); }
    else { select(null); client.viewVideo(false); trigger.current?.focus(); }
  }}>
    <div className="voice-viewer-heading"><div><h2>{t('Shared video')}</h2>{expanded && <p>{state.name} · {t('Voice continues while you watch.')}</p>}{away && <Link className="about-link" to={callPath}>{t('Back to call')}</Link>}</div>
    <button ref={trigger} className={expanded ? 'secondary-button' : 'primary-button'} aria-expanded={expanded} onClick={() => { select(null); client.viewVideo(!expanded); }}>{t(expanded ? 'Hide shared video' : 'View shared video ({value})', { value: state.videos.length })}</button></div>
    {expanded && state.effective !== state.receiving && <p role="status">{t(state.overBudget ? 'Media budget reached. Incoming video paused.' :
      state.effective === 'none' ? 'Packet loss: incoming video paused.' : 'Packet loss: incoming cameras paused.')}</p>}
    {expanded && state.videos.some(video => video.local) && <p className="field-hint">{t('Use Stop to end your broadcast.')}</p>}
    {expanded && <div className={`voice-videos${focused ? ' has-focus' : ''}`}>
    {state.videos.map(video => <VideoTile key={video.id} video={video}
      name={state.participants.find(member => member.identity === video.identity)?.displayName ?? (video.local ? t('You') : t('Participant'))}
      focused={focused === video.id} focus={button => { focusButton.current = button; select(focused === video.id ? null : video.id); }} stop={() => void client.media(video.source, false)} busy={state.changingMedia}
      volume={state.screenVolumes[video.id] ?? 100} setVolume={volume => client.screenVolume(video.id, volume)}
      muteAudio={muted => client.muteScreenAudio(video.id, muted)} receive={enabled => client.receiveVideo(video.id, enabled)} allowed={state.effective === 'all' || (state.effective === 'screen' && video.source === 'screen')} />)}
    </div>}
  </section>;
}
