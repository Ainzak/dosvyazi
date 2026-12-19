import { useI18n } from '../../i18n/LocaleContext';
import type { VoiceClient, VoiceSnapshot } from './VoiceClient';
import type { NoiseEngine } from './enhancedNoise';

export function EnhancedNoiseSettings({ state, client }: { state: VoiceSnapshot; client: VoiceClient }) {
  const { t } = useI18n();
  const enhanced = state.noiseEngine !== 'browser';
  return <fieldset className="voice-quality-settings"><legend>{t('Noise suppression')}</legend>
    <label>{t('Noise suppression engine')}<select aria-label={t('Noise suppression engine')} value={state.noiseEngine} disabled={client.microphoneModeBusy() || state.pttHeld} onChange={event => void client.setNoiseEngine(event.target.value as NoiseEngine)}>
      <option value="browser">{t('Browser (default)')}</option>
      <option value="rnnoise" disabled={!state.enhancedNoiseSupported || !state.canSpeak}>RNNoise</option>
      <option value="deepfilternet" disabled={!state.enhancedNoiseSupported || !state.canSpeak}>DeepFilterNet3</option>
      <option value="dpdfnet" disabled={!state.enhancedNoiseSupported || !state.canSpeak}>{t('DPDFNet2 (experimental)')}</option>
    </select></label>
    {state.noiseEngine === 'deepfilternet' && <p className="field-hint">{t('DeepFilterNet3 loads its model on first use and may use more CPU. Choose RNNoise if your audio starts stuttering.')}</p>}
    {state.noiseEngine === 'dpdfnet' && <p className="field-hint">{t('Try DPDFNet2 for keyboard and mouse noise. It may add delay and use more CPU.')}</p>}
    {enhanced && <>
      <p className="field-hint">{t('Runs on this device, without sending audio to a processing service. Processing cost and voice quality depend on your device, microphone and noise.')}</p>
      <p className="field-hint">{t('Changing this mode mutes your microphone. Enable it again, or hold Push to Talk. Browser suppression is replaced, while echo cancellation stays on.')}</p>
      <p className="field-hint">{t('Mute before changing the microphone device. Capture may remain active while muted; enhanced processing pauses until you transmit again. Leave voice to release capture.')}</p>
    </>}
    {(enhanced || !state.enhancedNoiseSupported) && <p className="field-hint" role="status">{t(!state.enhancedNoiseSupported ? 'Enhanced processing is unavailable in this browser.' : state.enhancedStarting ? 'Starting enhanced microphone…' : state.enhancedNoiseApplied && !state.muted ? 'Enhanced noise processing is active.' : 'Enhanced processing applies when you transmit.')}</p>}
    {state.enhancedNoiseError && <p role="alert">{t(state.enhancedNoiseError)}</p>}
    {enhanced && <a className="about-link" href={`/third-party/${state.noiseEngine}.txt`} target="_blank" rel="noreferrer">{t('Noise processing licenses')}</a>}
  </fieldset>;
}
