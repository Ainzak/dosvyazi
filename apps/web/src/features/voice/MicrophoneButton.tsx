import { Mic, MicOff, Radio } from 'lucide-react';
import { useI18n } from '../../i18n/LocaleContext';
import type { VoiceClient, VoiceSnapshot } from './VoiceClient';

export function MicrophoneButton({ state, client, userPanel = false }: { state: VoiceSnapshot; client: VoiceClient; userPanel?: boolean }) {
  const { t } = useI18n();
  const inVoice = !!(state.community || state.call);
  const size = userPanel ? 18 : 22;
  if (state.pushToTalk) {
    const label = t('Switch to Voice Activity');
    return <button type="button" className="icon-button is-active" aria-label={label} title={label}
      disabled={client.microphoneModeBusy()} onClick={() => void client.pushToTalk(false)}><Radio size={size} aria-hidden="true" /></button>;
  }
  const muted = inVoice ? state.muted : state.joinMuted || state.joinDeafened;
  const disabled = inVoice && (state.status !== 'Connected' || state.deafened || !state.canSpeak
    || (state.changingAudio && !(state.changingQuality === 'audio' && !state.muted)));
  const label = t(muted ? 'Enable microphone' : 'Mute microphone');
  const Icon = muted ? MicOff : Mic;
  return <button type="button" className={`icon-button${muted ? ' is-muted' : userPanel ? '' : ' is-active'}`} aria-label={label} title={label}
    aria-pressed={!muted} disabled={disabled} onClick={() => void (userPanel ? client.preferMicrophone(!muted) : client.toggleMicrophone(!muted))}><Icon size={size} aria-hidden="true" /></button>;
}
