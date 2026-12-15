import { VoiceDiagnostics } from './VoiceDiagnostics';
import { useSyncExternalStore } from 'react';
import { useI18n } from '../../i18n/LocaleContext';
import { useVoiceClient } from './VoiceContext';
import { MediaQualitySettings } from './MediaQualitySettings';
import { ReceivingSettings } from './ReceivingSettings';
import { MicrophoneCheck } from './MicrophoneCheck';
import { ParticipantPlaybackSettings, PushToTalkSettings } from './VoiceUsabilitySettings';
import { EnhancedNoiseSettings } from './EnhancedNoiseSettings';
import { InputVolumeSettings } from './InputVolumeSettings';
import { VoiceShortcutSettings } from './VoiceShortcutSettings';
import { setScreenAudioPreference, useScreenAudioPreference } from './screenAudioPreference';

function useVoice() {
  const client = useVoiceClient();
  return { client, state: useSyncExternalStore(client.subscribe, client.snapshot) };
}

/** Like Discord's Voice & Video page: devices, levels, input mode and processing. */
export function VoiceVideoSettings() {
  const { t } = useI18n();
  const { client, state } = useVoice();
  const inVoice = !!(state.community || state.call);
  const connected = inVoice && state.status === 'Connected';
  const browserNoise = state.noiseEngine === 'browser';
  return <>
    {!inVoice && <p className="settings-notice" role="note">{t('Join a voice channel or call to change devices and audio processing. You can test your microphone here.')}</p>}
    {inVoice && <VoiceDiagnostics />}
    {!inVoice && <MicrophoneCheck input={state.input} choose={id => client.inputPreference(id)} />}
    <div className="settings-columns">
      <label>{t('Microphone')}<select aria-label={t('Microphone device')} disabled={!connected || state.pushToTalk || state.changingAudio || (!browserNoise && !state.muted) || !!state.changingQuality} value={state.input} onChange={event => void client.device('audioinput', event.target.value)}><option value="default">{t('System default')}</option>{state.devices.filter(item => item.kind === 'audioinput' && item.deviceId !== 'default').map((device, i) => <option key={device.deviceId || i} value={device.deviceId}>{device.label || t('Microphone {value}', { value: i + 1 })}</option>)}</select></label>
      <label>{t('Speaker')}<select aria-label={t('Speaker device')} disabled={!connected || !!state.changingQuality || !('setSinkId' in HTMLMediaElement.prototype)} value={state.output} onChange={event => void client.device('audiooutput', event.target.value)}><option value="default">{t('System default')}</option>{state.devices.filter(item => item.kind === 'audiooutput' && item.deviceId !== 'default').map((device, i) => <option key={device.deviceId || i} value={device.deviceId}>{device.label || t('Speaker {value}', { value: i + 1 })}</option>)}</select></label>
    </div>
    <div className="settings-columns">
      <InputVolumeSettings state={state} client={client} />
      <fieldset className="voice-input-volume"><legend>{t('Output volume')}</legend>
        <label className="voice-volume"><output>{state.volume}%</output><input aria-label={t('Output volume')} type="range" min="0" max="100" step="1" value={state.volume} onChange={event => client.volume(Number(event.target.value))} /></label>
      </fieldset>
    </div>
    <fieldset className="voice-quality-settings"><legend>{t('Call feedback')}</legend>
      <label><input type="checkbox" checked={state.voiceSounds} onChange={event => client.voiceSounds(event.target.checked)} /><span>{t('Voice activity sounds')}</span></label>
      <p className="field-hint">{t('Play short sounds when someone joins or leaves, or when you switch your microphone on or off.')}</p>
    </fieldset>
    <PushToTalkSettings state={state} client={client} />
    <EnhancedNoiseSettings state={state} client={client} />
    {browserNoise && <div className="voice-noise-settings"><label><input type="checkbox" checked={state.noiseSuppression}
      disabled={!connected || state.pushToTalk || !state.canSpeak || !state.noiseSuppressionSupported || state.changingAudio || state.changingNoiseSuppression}
      onChange={event => void client.noiseSuppression(event.target.checked)} />{t('Noise suppression')}</label>
      <p className="field-hint">{t('Reduces background noise from your microphone using browser processing. Results depend on your browser and device.')}</p>
      <p className="field-hint">{t('Changing this setting may briefly interrupt your microphone.')}</p>
      <p className="field-hint" role="status">{t(!state.noiseSuppressionSupported ? 'Noise suppression is unavailable in this browser.' : state.changingNoiseSuppression ? 'Applying noise suppression…' : state.noiseSuppressionApplied === null ? 'Applies when you enable your microphone.' : state.noiseSuppressionApplied ? 'Noise suppression is on for this microphone.' : 'Noise suppression is off for this microphone.')}</p>
      {state.noiseSuppressionError && <div role="alert"><p>{t(state.noiseSuppressionError)}</p>{state.noiseSuppressionError !== 'Microphone refresh failed. Your microphone is muted. Enable it to try again.' && <button className="secondary-button"
        disabled={!connected || state.pushToTalk || !state.canSpeak || state.changingAudio || state.changingNoiseSuppression}
        onClick={() => void client.noiseSuppression(state.noiseSuppression)}>{t('Retry noise suppression')}</button>}</div>}
    </div>}
    <h3>{t('Video')}</h3>
    <label className="settings-field">{t('Camera')}<select aria-label={t('Camera device')} disabled={!connected || !!state.changingQuality || state.camera || state.changingMedia} value={state.cameraDevice} onChange={event => client.cameraDevice(event.target.value)}><option value="default">{t('System default')}</option>{state.devices.filter(item => item.kind === 'videoinput').map((device, i) => <option key={device.deviceId || i} value={device.deviceId}>{device.label || t('Camera {value}', { value: i + 1 })}</option>)}</select></label>
    {inVoice && <ParticipantPlaybackSettings state={state} client={client} />}
    {state.mediaError && <div role="alert"><p>{t(state.mediaError)}</p><button className="secondary-button" onClick={() => client.clearMediaError()}>{t('Dismiss media notice')}</button></div>}
  </>;
}

export function KeybindSettings() {
  const { client, state } = useVoice();
  return <VoiceShortcutSettings state={state} client={client} />;
}

/** Sharing quality, what you receive and screen audio. */
export function StreamingSettings() {
  const { t } = useI18n();
  const { client, state } = useVoice();
  const screenAudio = useScreenAudioPreference();
  return <>
    <MediaQualitySettings state={state} client={client} change={(source, level) => void client.quality(source, level)} />
    <ReceivingSettings state={state} client={client} />
    <label className="voice-screen-audio"><input type="checkbox" checked={screenAudio} disabled={state.sharing || state.changingMedia || ((!!state.community || !!state.call) && !state.canShareScreen)} onChange={event => setScreenAudioPreference(event.target.checked)} />{t('Include screen audio when available')}</label>
    {!navigator.mediaDevices?.getDisplayMedia && <p className="field-hint">{t('Screen capture is unavailable in this browser. You can still watch shared screens.')}</p>}
    {state.canSpeak && !state.canShareScreen && <p className="field-hint">{t('Screen sharing is not allowed in this room.')}</p>}
    {state.canSpeak && !state.canUseCamera && <p className="field-hint">{t('Camera sharing is not allowed in this room.')}</p>}
    <p className="field-hint">{t('Screen audio depends on your browser and chosen source. Camera and screen sharing stay off after reconnecting.')}</p>
  </>;
}
