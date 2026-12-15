import { useRef, useState } from 'react';
import { useI18n } from '../../i18n/LocaleContext';
import { useVoiceClient } from './VoiceContext';
import { advice, diagnose, inspectDevices } from './diagnosticChecks';

export function VoiceDiagnostics({ error, silent = false }: { error?: string | null; silent?: boolean }) {
  const { t } = useI18n();
  const client = useVoiceClient();
  const [preview, setPreview] = useState<{ json: string; findings: (keyof typeof advice)[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  const review = async () => {
    const current = ++epoch.current;
    setBusy(true);
    try {
      const initial = client.snapshot();
      const check = await inspectDevices(initial.input);
      if (current !== epoch.current) return;
      const state = client.snapshot();
      if (initial.input !== state.input) check.input = 'unknown';
      const diagnostics = diagnose(state, check, error === undefined ? state.error : error, silent);
      // Freeze the exact bytes shown for review. Later samples cannot change this download.
      const json = JSON.stringify({ ...client.connectionReport(), diagnostics }, null, 2);
      setPreview({ json, findings: diagnostics.findings });
    } finally { if (current === epoch.current) setBusy(false); }
  };
  const download = () => {
    if (!preview) return;
    const url = URL.createObjectURL(new Blob([preview.json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'dosvyazi-connection.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <section className="voice-diagnostics" aria-label={t('Voice diagnostics')}>
    <h3>{t('Voice diagnostics')}</h3>
    <p className="field-hint">{t('Check permissions, devices and recent media statistics locally. This does not start capture or upload data.')}</p>
    <button type="button" className="secondary-button" disabled={busy} onClick={() => void review()}>
      {t(busy ? 'Checking voice…' : preview ? 'Refresh diagnosis' : 'Check voice and preview report')}
    </button>
    {preview && <>
      <div role="status">{preview.findings.length
        ? <ul>{preview.findings.map(key => <li key={key}>{t(advice[key])}</li>)}</ul>
        : <p>{t('No issue detected in this snapshot. Use the microphone check to verify sound.')}</p>}</div>
      <p className="field-hint">{t('Review the exact JSON before saving. It excludes device names, recordings, messages, addresses and keys.')}</p>
      <pre tabIndex={0} aria-label={t('Report preview')}>{preview.json}</pre>
      <div className="voice-check-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={download}>{t('Save connection report')}</button>
        <button type="button" className="secondary-button" onClick={() => { epoch.current++; setBusy(false); setPreview(null); }}>{t('Discard report')}</button>
      </div>
    </>}
  </section>;
}
