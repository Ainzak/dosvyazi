import { useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { Headphones, HeadphoneOff, Mic, MicOff, Settings } from 'lucide-react';
import type { UserProfile } from '../api/accounts';
import { useVoiceClient } from '../features/voice/VoiceContext';
import { useI18n } from '../i18n/LocaleContext';
import { useSettings } from '../features/settings/SettingsContext';
import { initials } from './workspaceNames';

/** Bottom-left panel: who you are, plus mic and deafen that work before and during voice. */
/** On phones the voice bar carries mic and deafen during voice, so `audio="outside-voice"` avoids duplicates. */
export function UserPanel({ user, audio = 'always' }: { user: UserProfile | null | undefined; audio?: 'always' | 'outside-voice' }) {
  const { t } = useI18n();
  const client = useVoiceClient();
  const settings = useSettings();
  const state = useSyncExternalStore(client.subscribe, client.snapshot);
  const inVoice = !!(state.community || state.call);
  const connected = inVoice && state.status === 'Connected';
  // Outside voice the buttons set what you join with; in voice they act on the live microphone.
  const muted = inVoice ? state.muted : state.joinMuted || state.joinDeafened || state.pushToTalk;
  const deafened = inVoice ? state.deafened : state.joinDeafened;
  const micBusy = inVoice && (!connected || state.deafened || (state.changingAudio && !(state.changingQuality === 'audio' && !state.muted)) || !state.canSpeak);
  const deafenBusy = inVoice && (!connected || (state.changingAudio && !((state.changingQuality === 'audio' || state.pushToTalk || state.enhancedStarting) && !state.deafened)));
  const micLabel = t(muted ? 'Enable microphone' : 'Mute microphone');
  const deafenLabel = t(deafened ? 'Undeafen' : 'Deafen');
  return <div className="workspace-account">
    <Link to="/account" aria-label={t(user ? 'My account' : 'Sign in')}><span className="workspace-avatar" aria-hidden="true">{initials(user?.displayName ?? 'ds')}</span>
      <span><strong>{user?.displayName ?? t('Your account')}</strong><small>{user ? t(inVoice ? 'In voice' : 'Online') : t('Account')}</small></span></Link>
    {user && (audio === 'always' || !inVoice) && <div className="user-panel-audio">
      <button className={`icon-button${muted ? ' is-muted' : ''}`} aria-label={micLabel} title={state.pushToTalk ? t('Push to talk is on') : micLabel} aria-pressed={!muted}
        disabled={state.pushToTalk || micBusy} onClick={() => void client.preferMicrophone(!muted)}>{muted ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}</button>
      <button className={`icon-button${deafened ? ' is-muted' : ''}`} aria-label={deafenLabel} title={deafenLabel} aria-pressed={deafened}
        disabled={deafenBusy} onClick={() => void client.preferDeafen(!deafened)}>{deafened ? <HeadphoneOff size={18} aria-hidden="true" /> : <Headphones size={18} aria-hidden="true" />}</button>
    </div>}
    <button className="icon-button user-settings-button" aria-label={t('User settings')} title={t('User settings')} aria-haspopup="dialog" aria-expanded={settings.section !== null} onClick={() => settings.open()}><Settings size={18} aria-hidden="true" /></button>
  </div>;
}
