const notes = {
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
      this.nextCueAt = cueAt + 0.15;
      notes[sound].forEach((frequency, index) => {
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

  close() {
    const audio = this.context;
    this.context = undefined;
    this.output = 'default';
    this.nextCueAt = 0;
    if (audio) void audio.close().catch(() => {});
  }
}
