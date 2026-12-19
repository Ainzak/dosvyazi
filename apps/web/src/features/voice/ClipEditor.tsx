import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useI18n } from '../../i18n/LocaleContext';
import { uploadMedia } from '../../api/http';
import { VoiceSounds } from './VoiceSounds';

const rate = 24000;

async function decode(file: File) {
  if (file.size > 12 * 1024 * 1024) throw new Error('Choose an audio file up to 12 MiB.');
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  try {
    await new Promise<void>((resolve, reject) => {
      audio.onloadedmetadata = () => resolve(); audio.onerror = () => reject(new Error('Cannot read this audio file.'));
      audio.preload = 'metadata'; audio.src = url;
    });
    if (!Number.isFinite(audio.duration) || audio.duration > 180 || audio.duration < .1)
      throw new Error('Choose audio between 0.1 seconds and 3 minutes.');
    const decoder = new OfflineAudioContext(1, 1, rate);
    const decoded = await decoder.decodeAudioData(await file.arrayBuffer());
    if (decoded.length < rate / 10 || decoded.length > rate * 180) throw new Error('Choose audio between 0.1 seconds and 3 minutes.');
    const mono = new Float32Array(decoded.length);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const samples = decoded.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] = mono[i]! + samples[i]! / decoded.numberOfChannels;
    }
    return mono;
  } finally { URL.revokeObjectURL(url); }
}

function trim(samples: Float32Array, start: number, end: number, gain: number) {
  const offset = Math.round(start * rate);
  const count = Math.min(5 * rate, Math.round(end * rate) - offset, samples.length - offset);
  const output = new DataView(new ArrayBuffer(count * 2));
  for (let i = 0; i < count; i++) {
    const fade = Math.min(1, i / 120, (count - 1 - i) / 120);
    const value = samples[offset + i]! * gain / 100;
    output.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, value)) * fade * 32767), true);
  }
  return output.buffer;
}

export function ClipEditor({ url, output, close, deafened }: {
  url: string; output: string; close: () => void; deafened: boolean;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [gain, setGain] = useState(100);
  const [preview] = useState(() => new VoiceSounds());
  const graph = useRef<HTMLCanvasElement>(null);
  useEffect(() => () => preview.close(), [preview]);
  useEffect(() => { preview.stopClip(); }, [start, end, gain, preview, deafened]);
  const load = useMutation({ mutationFn: decode, onSuccess: samples => {
    setStart(0); setEnd(Math.min(5, Math.floor(samples.length / (rate / 100)) / 100)); setGain(100);
  } });
  const samples = load.data;
  const duration = samples ? Math.floor(samples.length / (rate / 100)) / 100 : 0;
  useEffect(() => {
    const ctx = graph.current?.getContext('2d');
    if (!ctx || !samples) return;
    ctx.clearRect(0, 0, 600, 80);
    for (let x = 0; x < 600; x += 3) {
      let peak = 0;
      for (let i = Math.floor(x * samples.length / 600); i < (x + 3) * samples.length / 600; i++)
        peak = Math.max(peak, Math.abs(samples[i]!));
      const height = Math.min(80, 2 + peak * gain * .78);
      ctx.fillStyle = x < end / duration * 600 && x + 3 > start / duration * 600 ? '#91e5c1' : '#697686';
      ctx.fillRect(x, 40 - height / 2, 2, height);
    }
  }, [samples, duration, start, end, gain]);
  const save = useMutation({ mutationFn: () => {
    const form = new FormData();
    form.set('name', name.trim());
    form.set('audio', new Blob([trim(samples!, start, end, gain)]), 'clip.pcm');
    return uploadMedia(url + '/clips', 'POST', form);
  }, onSuccess: close });
  const listen = useMutation({ mutationFn: async () => {
    preview.unlock();
    await preview.playClip(trim(samples!, start, end, gain), output, 100, () => !deafened);
  } });
  return <form className="clip-editor" onSubmit={event => {
    event.preventDefault();
    if (samples && name.trim() && !save.isPending) save.mutate();
  }}>
    <small>{t('Select up to 5 seconds. Only the trimmed sound is shared with the community.')}</small>
    <label>{t('Audio file')}<input type="file" accept="audio/*" disabled={load.isPending || save.isPending} onChange={event => {
      const file = event.target.files?.[0]; if (!file) return;
      preview.stopClip(); setName(file.name.replace(/\.[^.]+$/, '').slice(0, 40)); load.mutate(file);
    }} /></label>
    {load.isPending && <p role="status">{t('Preparing audio…')}</p>}
    {load.isError && <p role="alert">{t(load.error instanceof DOMException ? 'Cannot read this audio file.' : load.error.message)}</p>}
    {samples && <fieldset disabled={save.isPending}>
      <label>{t('Sound name')}<input type="text" value={name} onChange={e => setName(e.target.value)} maxLength={40} required /></label>
      <canvas ref={graph} width={600} height={80} aria-hidden="true" />
      <label>{t('Clip start')} · {start.toFixed(2)} {t('sec')}<input type="range" min="0" max={Math.max(0, duration - .1).toFixed(2)} step=".01" value={start}
        onChange={e => { const next = Number(e.target.value); setStart(next); setEnd(Math.min(duration, next + (end - start))); }} /></label>
      <label>{t('Clip end')} · {end.toFixed(2)} {t('sec')}<input type="range" min={(start + .1).toFixed(2)} max={Math.min(duration, start + 5).toFixed(2)} step=".01" value={end}
        onChange={e => setEnd(Number(e.target.value))} /></label>
      <label>{t('Gain')} · {gain}%<input type="range" min="0" max="200" value={gain} onChange={e => setGain(Number(e.target.value))} /></label>
      <small>{t('Duration')} · {(end - start).toFixed(2)} / 5 {t('sec')}</small>
      <button type="button" className="secondary-button" disabled={deafened} onClick={() => listen.mutate()}>{t('Preview on this device')}</button>
      {listen.isError && <p role="alert">{t('Cannot play audio.')}</p>}
      <button className="primary-button" disabled={!name.trim()}>{t('Save sound')}</button>
      {save.isError && <p role="alert">{t(save.error.message)}</p>}
    </fieldset>}
    <button className="secondary-button" type="button" onClick={close} disabled={save.isPending}>{t('Cancel')}</button>
  </form>;
}
