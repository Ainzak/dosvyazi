import { Avatar } from '../features/accounts/ProfileImages';
import { useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { Gamepad2, Headphones, HeadphoneOff, Settings } from 'lucide-react';
import type { UserProfile } from '../api/accounts';
import { useVoiceClient } from '../features/voice/VoiceContext';
import { MicrophoneButton } from '../features/voice/MicrophoneButton';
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
  const deafened = inVoice ? state.deafened : state.joinDeafened;
  const deafenBusy = inVoice && (!connected || (state.changingAudio && !((state.changingQuality === 'audio' || state.pushToTalk || state.enhancedStarting) && !state.deafened)));
  const deafenLabel = t(deafened ? 'Undeafen' : 'Deafen');
  return <div className="workspace-account">
    <Link to="/account" aria-label={t(user ? 'My account' : 'Sign in')}><span className="workspace-avatar" aria-hidden="true"><Avatar id={user?.id ?? ''}>{initials(user?.displayName ?? 'ds')}</Avatar></span>
      <span><strong>{user?.displayName ?? t('Your account')}</strong><small>{user ? t(inVoice ? 'In voice' : 'Online') : t('Account')}</small></span></Link>
    {user && (audio === 'always' || !inVoice) && <div className="user-panel-audio">
      <MicrophoneButton state={state} client={client} userPanel />
      <button className={`icon-button${deafened ? ' is-muted' : ''}`} aria-label={deafenLabel} title={deafenLabel} aria-pressed={deafened}
        disabled={deafenBusy} onClick={() => void client.preferDeafen(!deafened)}>{deafened ? <HeadphoneOff size={18} aria-hidden="true" /> : <Headphones size={18} aria-hidden="true" />}</button>
    </div>}
    {user && <Link className="icon-button user-games-button" to={`/profiles/${user.id}#profile-games`} title={t('Games')} aria-label={t('Games')}><Gamepad2 size={18} aria-hidden="true" /></Link>}
    <button className="icon-button user-settings-button" aria-label={t('User settings')} title={t('User settings')} aria-haspopup="dialog" aria-expanded={settings.section !== null} onClick={() => settings.open()}><Settings size={18} aria-hidden="true" /></button>
  </div>;
}
