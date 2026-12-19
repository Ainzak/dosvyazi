import { Soundboard } from './Soundboard';
import { MoveParticipant, RoomControls, type Destination } from './RoomControls';
import { useI18n } from '../../i18n/LocaleContext';
import { useEffect, useSyncExternalStore } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { Ellipsis, Headphones, HeadphoneOff, Mic, MicOff, Phone, SlidersHorizontal, Video, VideoOff, Volume2 } from 'lucide-react';
import { disconnectVoice, getVoice, guestHref, voiceHref } from '../../api/voice';
import { communityKeys } from '../../api/communities';
import { useVoiceClient } from './VoiceContext';
import { VoiceVideoPanel } from './VoiceVideoPanel';
import { MicrophoneCheck } from './MicrophoneCheck';
import { PushToTalkButton } from './VoiceUsabilitySettings';
import { MicrophoneButton } from './MicrophoneButton';
import { orderedVoiceMembers } from './participantOrder';
import { ScreenShareControl } from './ScreenShareControl';
import { enterVoiceChannel } from './enterVoiceChannel';
import { setScreenAudioPreference, useScreenAudioPreference } from './screenAudioPreference';
import { useSettings } from '../settings/SettingsContext';

export function VoicePanel({ community, name, user, destinations = [], guestPage = false, canView = true, focused = false, channel = community, channelName = 'Voice room' }: { community: string; name: string; user: string; destinations?: Destination[]; guestPage?: boolean; canView?: boolean; focused?: boolean; channel?: string; channelName?: string }) {
  const { t } = useI18n();
  const client = useVoiceClient();
  const voice = useSyncExternalStore(client.subscribe, client.snapshot);
  const navigate = useNavigate();
  useEffect(() => {
    if (!focused) return;
    let previous = client.snapshot();
    return client.subscribe(() => {
      const current = client.snapshot();
      if (previous.community === community && previous.channel === channel && current.community === community &&
          current.channel && current.channel !== channel && current.status === 'Reconnecting') {
        const path = guestPage || !destinations.some(d => d.id === current.channel) ? guestHref : voiceHref;
        void navigate(path(community, current.channel), { replace: true });
      }
      previous = current;
    });
  }, [channel, client, community, destinations, focused, guestPage, navigate]);
  const query = useQuery({ queryKey: [...communityKeys(user, community), 'voice', channel], queryFn: ({ signal }) => getVoice(community, signal, undefined, channel), refetchInterval: 4000, enabled: canView });
  const remove = useMutation({ mutationFn: (identity: string) => disconnectVoice(community, `${identity.slice(0, 8)}-${identity.slice(8, 12)}-${identity.slice(12, 16)}-${identity.slice(16, 20)}-${identity.slice(20)}`, channel), onSuccess: () => { void query.refetch(); } });
  if (!canView) return <section className="voice-panel"><h2>{t("Voice unavailable.")}</h2><p>{t("You do not have access to this voice room.")}</p></section>;
  if (guestPage) channelName = query.data?.roomName ?? t("Voice channel");
  const Heading = focused ? 'h1' : 'h2';
  const connected = voice.community === community && voice.channel === channel && voice.status === 'Connected';
  return <section className={`voice-panel${focused ? ' is-room' : ''}`} aria-labelledby="voice-heading"><div className="voice-room-heading"><span className="voice-room-symbol" aria-hidden="true"><Volume2 size={28} /></span><div><p className="eyebrow">{name}</p><Heading id="voice-heading">{channel === community ? t(channelName) : channelName}</Heading></div></div>
    {query.isSuccess && <>
      <p className="field-hint">{t("Seats taken")} · {query.data.occupied} / {query.data.capacity}</p>
      {Number(query.data.occupied) >= Number(query.data.capacity) && !query.data.myLeaseId && <p role="status">{t("This voice room is full.")}</p>}
      {query.data.canManageRoom && <RoomControls key={user + channel} user={user} community={community} channel={channel} state={query.data} refresh={() => void query.refetch()} />}
    </>}
    {query.isPending ? <p role="status">{t("Checking voice room…")}</p> : query.isError ? <><p role="alert">{t("Voice is unavailable. ")}{t(query.error.message)}</p><button className="secondary-button" onClick={() => void query.refetch()}>{t("Retry voice check")}</button></> : <><p role="status">{query.data.status === 'Pending' ? t("Access changes pending. Reconnecting members after confirmation.") : query.data.controlUnavailable ? t("Voice service is unavailable.") : query.data.participants.length === 0 ? t("No one is in voice yet.") : t("{value} in voice", { value: query.data.participants.length })}</p>
        {!query.data.canSpeak && <p>{t("Listen only: ")}{query.data.deniedBy}</p>}
        {!query.data.canConnect && <p>{t("You cannot join: ")}{query.data.deniedBy}</p>}
        <ul className="voice-participants" aria-label={t('Participants in voice')}>{orderedVoiceMembers(query.data.participants).map(member => {
          const speaking = connected && voice.speakers.includes(member.identity);
          const own = voice.community === community && voice.channel === channel && member.identity === voice.identity;
          const muted = own ? voice.muted : connected && voice.microphones[member.identity] === 'muted';
          const enabled = own || (connected && voice.microphones[member.identity] === 'enabled');
          const microphoneLabel = muted ? t('Microphone muted') : speaking ? t('Speaking') : enabled ? t('Not speaking') : t('Microphone status unavailable');
          const live = connected && voice.videos.some(video => video.identity === member.identity && video.source === 'screen');
          const level = voice.participantAudio[member.identity] ?? { volume: 100, muted: false };
          return <li key={member.identity} className={speaking ? 'is-speaking' : ''}><span className="voice-participant-avatar" aria-hidden="true">{Array.from(member.displayName.trim()).slice(0, 2).join('').toLocaleUpperCase()}</span><span className="voice-participant-info"><span className="voice-participant-name">{member.displayName}{own ? t(' · You') : ''}</span><span className="voice-speaking-state" aria-label={microphoneLabel}>{muted ? <MicOff size={16} aria-hidden="true" /> : enabled ? <Mic size={16} aria-hidden="true" /> : <Volume2 size={16} aria-hidden="true" />}{microphoneLabel}</span>{own && !voice.canSpeak && <small>{t('Listen only')}</small>}</span>
            {live && <span className="voice-live-badge">{t('LIVE')}</span>}
            {live && !own && !voice.viewingVideo && <button type="button" className="primary-button voice-watch-stream" onClick={() => client.viewVideo(true)}>{t('Watch stream')}</button>}
            {connected && !own && <details className="voice-person-menu"><summary aria-label={t('Options for {name}', { name: member.displayName })} title={t('Options for {name}', { name: member.displayName })}><Ellipsis size={16} aria-hidden="true" /></summary><div className="voice-person-panel">
              <label>{t('Volume for {name}', { name: member.displayName })} <output>{level.volume}%</output><input type="range" min="0" max="100" step="1" value={level.volume} aria-label={t('Volume for {name}', { name: member.displayName })} onChange={event => client.participantLevel(member.identity, Number(event.target.value), level.muted)} /></label>
              <label className="voice-person-mute"><input type="checkbox" checked={level.muted} onChange={event => client.participantLevel(member.identity, level.volume, event.target.checked)} />{t('Mute {name} for me', { name: member.displayName })}</label></div></details>}
            {!own && query.data.canModerate && query.data.protectedRoom && <MoveParticipant key={member.identity} community={community} channel={channel} identity={member.identity} name={member.displayName} destinations={destinations} refresh={() => void query.refetch()} />}
            {own ? <button className="secondary-button" disabled={voice.status === 'Joining' || voice.status === 'Leaving'} onClick={() => void client.leave()}>{t('Leave channel')}</button> : query.data.canModerate && <button className="secondary-button" disabled={remove.isPending} aria-label={t("Disconnect {value}", { value: member.displayName })} onClick={() => remove.mutate(member.identity)}>{t("Disconnect")}</button>}</li>;
        })}</ul></>}
    {remove.isError && <p role="alert">{t(remove.error.message)}</p>}
    {!voice.community && !voice.call && <MicrophoneCheck key={`${user}:${community}`} input={voice.input} choose={id => client.inputPreference(id)} />}
    {voice.community === community && voice.channel === channel ? <div className="voice-room-session"><p role="status">{t(voice.status)}{voice.muted ? t(' · Muted') : t(' · Microphone on')}{voice.deafened ? t(' · Deafened') : ''}</p><p>{t('Your voice controls stay available while you browse.')}</p>{connected && (voice.camera || voice.sharing) && <p className="voice-publishing-notice">{t(voice.sharing ? 'You are sharing your screen.' : 'Your camera is on.')}</p>}</div> : <button className="primary-button" disabled={!!voice.call || query.isPending || query.isError || (Number(query.data?.occupied) >= Number(query.data?.capacity) && !query.data?.myLeaseId) || !query.data?.canConnect || query.data?.status === 'Pending' || query.data?.controlUnavailable || (!!voice.community && voice.status !== 'Connected')}
        onClick={() => void enterVoiceChannel(client, community, channel, `${name} · ${channel === community ? t(channelName) : channelName}`, guestPage)}>{t(voice.community ? "Move to this voice channel" : "Join voice")}</button>}
    {voice.call && <p>{t('End your personal call before joining a voice channel.')}</p>}
    {voice.community && (voice.community !== community || voice.channel !== channel) && <p className="field-hint">{t("Moving ends your current camera and screen share.")}</p>}
  </section>;
}

/** Voice-connected panel. Mic and deafen live in the user panel on desktop and here on phones. */
export function VoiceDock({ audioButtons = true }: { audioButtons?: boolean }) {
  const { t } = useI18n();
  const client = useVoiceClient();
  const state = useSyncExternalStore(client.subscribe, client.snapshot);
  const screenAudio = useScreenAudioPreference();
  const settings = useSettings();
  const settingsOpen = settings.section !== null;
  if (!state.community && !state.call) return state.error ? <p className="voice-notice" role="alert">{t(state.error)}</p> : null;
  const connected = state.status === 'Connected';
  const screen = state.videos.find(video => video.local && video.source === 'screen');
  return <section className="voice-dock" aria-label={t("Voice controls")}>
    <div className="voice-dock-heading"><Volume2 size={18} aria-hidden="true" /><Link to={state.call ? `/messages/${state.conversation}` : (state.guestPage ? guestHref : voiceHref)(state.community!, state.channel ?? state.community!)}>{state.name} {t(state.call ? ' · Call' : ' · Voice')}</Link></div><p role="status">{t(state.status)}{state.muted ? t(" · Muted") : t(" · Microphone on")}{state.deafened ? t(" · Deafened") : ''}</p>
    {!state.canSpeak && <p>{t("Listen only. SpeakVoice is denied.")}</p>}
    <div className="voice-actions">{audioButtons && <><MicrophoneButton state={state} client={client} />
      <button className={`icon-button${state.deafened ? ' is-muted' : ''}`} aria-label={state.deafened ? t('Undeafen') : t('Deafen')} title={state.deafened ? t('Undeafen') : t('Deafen')} aria-pressed={state.deafened} disabled={!connected || (state.changingAudio && !((state.changingQuality === 'audio' || state.pushToTalk || state.enhancedStarting) && !state.deafened))} onClick={() => void client.deafen(!state.deafened)}>{state.deafened ? <HeadphoneOff size={22} aria-hidden="true" /> : <Headphones size={22} aria-hidden="true" />}</button></>}
      <button className="icon-button" aria-label={t('Audio and sharing settings')} title={t('Audio and sharing settings')} aria-haspopup="dialog" aria-expanded={settings.section === 'voice'} onClick={() => settings.open('voice')}><SlidersHorizontal size={22} aria-hidden="true" /></button>
      <button className="icon-button is-muted voice-leave" aria-label={state.status === 'Leave not confirmed' ? t('Retry leave') : t('Leave voice')} title={state.status === 'Leave not confirmed' ? t('Retry leave') : t('Leave voice')} disabled={state.status === 'Joining' || state.status === 'Leaving'} onClick={() => void client.leave()}><Phone size={22} className="hangup-icon" aria-hidden="true" /></button>
      <button className={`icon-button${state.camera ? ' is-active' : ''}`} aria-label={t(state.camera ? 'Stop camera' : 'Enable camera')} title={t(state.camera ? 'Stop camera' : 'Enable camera')} aria-pressed={state.camera} disabled={!connected || !state.canUseCamera || state.changingMedia} onClick={() => void client.media('camera', !state.camera)}>{state.camera ? <Video size={22} aria-hidden="true" /> : <VideoOff size={22} aria-hidden="true" />}</button>
      {connected && state.community && <Soundboard key={state.identity} client={client} state={state} />}
      <ScreenShareControl key={state.community ?? state.call} state={state} client={client} audio={screenAudio} changeAudio={setScreenAudioPreference} />
      {!connected && !['Joining', 'Leaving', 'Access updating', 'Leave not confirmed'].includes(state.status) && <button className="secondary-button" onClick={() => void client.reconnect()}>{t("Reconnect voice")}</button>}
    </div>
    <PushToTalkButton state={state} client={client} />
    {state.enhancedStarting && <button className="secondary-button" onClick={() => void client.microphone(true)}>{t('Cancel microphone startup')}</button>}
    {screen && <p role="status">{t(screen.audio === 'shared' ? 'Screen audio is shared' : screen.audio === 'paused' ? 'Screen audio is paused' : 'No screen audio is shared')}</p>}
    {!settingsOpen && state.mediaError && <div role="alert"><p>{t(state.mediaError)}</p><button className="secondary-button" onClick={() => client.clearMediaError()}>{t('Dismiss media notice')}</button></div>}
    {connected && state.playbackBlocked && <div className="voice-playback-notice"><p role="status">{t('Your browser blocked other participants’ audio. Allow playback to hear them. This does not play your own microphone.')}</p><button className="primary-button" disabled={state.startingPlayback} onClick={() => void client.playback()}>{t(state.startingPlayback ? 'Starting playback…' : 'Allow audio playback')}</button></div>}
    {!settingsOpen && state.noiseSuppressionError && <p role="alert">{t(state.noiseSuppressionError)}</p>}
    {!settingsOpen && state.enhancedNoiseError && <p role="alert">{t(state.enhancedNoiseError)}</p>}
    {state.closingAt && state.community && <p role="alert" className="voice-notice">{t('Gathering ended. Voice disconnects at {value}.', { value: new Date(state.closingAt).toLocaleTimeString() })}</p>}
    {state.error && <p role="alert" className="form-error">{t(state.error)}</p>}
  </section>;
}

export function PersistentVoiceVideo() {
  const client = useVoiceClient();
  const state = useSyncExternalStore(client.subscribe, client.snapshot);
  return <VoiceVideoPanel key={`${state.community ?? state.call ?? ''}:${state.status === 'Connected'}`} state={state} client={client} />;
}
