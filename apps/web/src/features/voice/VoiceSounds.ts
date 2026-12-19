export const effects = {
  victory: [392, 523, 659, 784, 1047, 1047],
  coin: [988, 1319, 1319],
  drum: [124, 92, 63, 55],
  oops: [466, 440, 415, 392, 349, 294],
  magic: [523, 784, 659, 988, 784, 1175, 1047],
  countdown: [660, 0, 0, 660, 0, 0, 990, 990],
} as const;
export type Effect = keyof typeof effects;

export function boardEnabled() {
  try { return localStorage.getItem('dosvyazi-soundboard') !== 'off'; }
  catch { return true; }
}

const notes = {
  ...effects,
  closing: [840, 620, 420],
  join: [480, 720],
  leave: [720, 480],
  unmute: [640, 840],
  mute: [640, 420],
} as const;

type VoiceSound = keyof typeof notes;
type OutputContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

export function savedVoiceSounds() {
  try { return localStorage.getItem('dosvyazi-voice-sounds') !== 'false'; }
  catch { return true; }
}

export function saveVoiceSounds(enabled: boolean) {
  try { localStorage.setItem('dosvyazi-voice-sounds', String(enabled)); }
  catch { /* Still available for this page. */ }
}

/** Original tones rendered locally, separate from published microphone and screen tracks. */
export class VoiceSounds {
  private context: OutputContext | undefined;
  private clip?: AudioBufferSourceNode;
  private nextCueAt = 0;
  private output = 'default';

  unlock() {
    if (typeof AudioContext === 'undefined') return;
    try {
      const audio = this.context ??= new AudioContext();
      if (audio.state !== 'running') void audio.resume().catch(() => {});
    } catch { /* Notifications are optional. */ }
  }

  async play(sound: VoiceSound, output: string, volume: number, otherParticipant: boolean) {
    const audio = this.context;
    if (!audio || audio.state !== 'running' || volume <= 0) return;
    try {
      if (audio.setSinkId && this.output !== output) {
        await audio.setSinkId(output === 'default' ? '' : output);
        if (this.context !== audio || audio.state !== 'running') return;
        this.output = output;
      }
      const now = audio.currentTime;
      if (otherParticipant && now < this.nextCueAt) return;
      const cueAt = Math.max(now, this.nextCueAt);
      if (cueAt > now + 0.3) return;
      this.nextCueAt = cueAt + (Object.hasOwn(effects, sound) ? 0.65 : 0.15);
      notes[sound].forEach((frequency, index) => {
        if (!frequency) return;
        const start = cueAt + index * 0.065;
        const oscillator = audio.createOscillator();
        const envelope = audio.createGain();
        oscillator.frequency.value = frequency;
        envelope.gain.setValueAtTime(0, start);
        envelope.gain.linearRampToValueAtTime(0.05 * volume / 100, start + 0.012);
        envelope.gain.linearRampToValueAtTime(0, start + 0.078);
        oscillator.connect(envelope).connect(audio.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.08);
        oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
      });
    } catch { /* Playback must not affect a call or fall back to another speaker. */ }
  }

  stopClip() {
    this.clip?.stop();
    delete this.clip;
  }

  async playClip(buffer: ArrayBuffer, output: string, volume: number, valid: () => boolean) {
    const audio = this.context;
    if (!audio || buffer.byteLength < 4800 || buffer.byteLength > 240000 || buffer.byteLength % 2 || volume <= 0) return;
    if (audio.setSinkId && this.output !== output) {
      await audio.setSinkId(output === 'default' ? '' : output);
      if (this.context !== audio) return;
      this.output = output;
    }
    if (audio.state !== 'running' || !valid()) return;
    const data = new DataView(buffer);
    const clip = audio.createBuffer(1, buffer.byteLength / 2, 24000);
    const samples = clip.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = data.getInt16(i * 2, true) / 32768;
    this.stopClip();
    const node = this.clip = audio.createBufferSource();
    node.buffer = clip;
    const gain = audio.createGain();
    gain.gain.value = volume / 100;
    node.connect(gain).connect(audio.destination);
    node.onended = () => { node.disconnect(); gain.disconnect(); if (this.clip === node) delete this.clip; };
    node.start();
  }

  close() {
    this.stopClip();
    const audio = this.context;
    this.context = undefined;
    this.output = 'default';
    this.nextCueAt = 0;
    if (audio) void audio.close().catch(() => {});
  }
}
