import { useGamingMode } from '../games/gamingMode';
import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/LocaleContext';
import type { VoiceClient, VoiceSnapshot } from './VoiceClient';

/** Outgoing mic volume (0–300 %) with a live level meter; the target band is where speech should peak. */
export function InputVolumeSettings({ state, client }: { state: VoiceSnapshot; client: VoiceClient }) {
  const { t } = useI18n();
  const [level, setLevel] = useState(-100);
  const { background } = useGamingMode();
  const live = !background && state.status === 'Connected' && !state.muted && !state.deafened;
  useEffect(() => {
    if (!live) return;
    // Peak hold: jump up at once, fall back 1.5 dB per tick, so the meter reads speech instead of flickering.
    const timer = setInterval(() => setLevel(previous => Math.max(client.inputLevel(), previous - 1.5)), 100);
    return () => clearInterval(timer);
  }, [client, live]);
  const shown = Math.round(Math.max(-60, live ? level : -100));
  const verdict = !live ? 'Turn on your microphone to see its level.' : level < -35 ? 'Very quiet — raise input volume or move closer.' : level > -2 ? 'Very loud — lower input volume to avoid distortion.' : 'Speak normally; peaks should reach the green band.';
  return <fieldset className="voice-input-volume"><legend>{t('Input volume')}</legend>
    <label className="voice-volume">{t('Input volume')} <output>{state.inputGain}%</output>
      <input aria-label={t('Input volume')} type="range" min="0" max="300" step="5" value={state.inputGain} disabled={state.changingAudio} onChange={event => void client.setInputGain(Number(event.target.value))} /></label>
    <div className="voice-level-meter"><meter aria-label={t('Microphone level')} min={-60} max={0} low={-30} high={-3} optimum={-12} value={shown} /><output>{live ? `${shown} dB` : '—'}</output></div>
    <p className="field-hint" role="status">{t(verdict)}</p>
    <p className="field-hint">{t('Saved for this microphone. Above 100% a limiter keeps loud speech from clipping. Changing from 100% briefly restarts your microphone.')}</p>
  </fieldset>;
}
