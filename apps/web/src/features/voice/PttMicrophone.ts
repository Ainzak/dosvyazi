import { LocalAudioTrack, Track } from 'livekit-client';
import type { LocalTrack } from 'livekit-client';
import type { RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';
import { createEnhancedNoise } from './enhancedNoise';

// A zero-gain boundary protects release/focus loss even while SDK mute/unmute
// or publication is awaiting negotiation. This graph never plays locally.
/** Peak sample of a buffer in dBFS, the usual reading for an input meter. */
export function peakDb(samples: Float32Array) {
  let peak = 0; for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return peak > 0 ? Math.max(-100, 20 * Math.log10(peak)) : -100;
}

export class GatedMicrophone {
  readonly track: LocalAudioTrack;
  private context = new AudioContext({ sampleRate: 48000 });
  // Input volume, then a fast limiter so boosted speech cannot clip, then a level tap for the meter.
  // Created before the gate so the gate stays the graph's last gain node (test fixtures observe it).
  private inputGain = this.context.createGain();
  private limiter = this.context.createDynamicsCompressor();
  // The compressor reacts to the envelope and lets sharp transients through; a tanh soft clipper after it
  // guarantees the true peak never exceeds the −1 dBFS ceiling (near-identity below about −10 dBFS).
  private clipper = this.context.createWaveShaper();
  private analyser = this.context.createAnalyser();
  private samples = new Float32Array(4096);
  private gate = this.context.createGain();
  private input: MediaStream | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  private disposed = false;
  private controller = new AbortController();
  private processor: RnnoiseWorkletNode | undefined;
  constructor(private ended: () => void) {
    const destination = this.context.createMediaStreamDestination(); destination.channelCount = 1;
    this.gate.gain.value = 0; this.gate.connect(destination);
    this.limiter.threshold.value = -1; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002; this.limiter.release.value = 0.1;
    this.analyser.fftSize = 4096; // ~85 ms per reading at 48 kHz
    const ceiling = 10 ** (-1 / 20), curve = new Float32Array(4097);
    for (let i = 0; i < curve.length; i++) { const x = (i / 2048) - 1; curve[i] = ceiling * Math.tanh(x / ceiling); }
    this.clipper.curve = curve; this.clipper.oversample = '4x';
    this.inputGain.connect(this.limiter); this.limiter.connect(this.clipper); this.clipper.connect(this.gate); this.clipper.connect(this.analyser);
    this.track = new LocalAudioTrack(destination.stream.getAudioTracks()[0]!, undefined, true);
    this.track.source = Track.Source.Microphone;
    void this.context.resume().catch(() => {});
  }
  async capture(constraints: MediaTrackConstraints, enhanced = false) {
    if (enhanced) {
      this.processor = await createEnhancedNoise(this.context, this.controller.signal, () => { this.close(); if (!this.disposed) this.ended(); });
      if (this.disposed) { this.processor.destroy(); this.processor.disconnect(); return false; }
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
    if (this.disposed) { stream.getTracks().forEach(track => track.stop()); return false; }
    this.input = stream;
    const input = stream.getAudioTracks()[0];
    if (!input || input.readyState !== 'live') throw new DOMException('No live microphone', 'NotReadableError');
    input.addEventListener('ended', () => { this.close(); if (!this.disposed) this.ended(); }, { once: true });
    this.source = this.context.createMediaStreamSource(stream);
    if (this.processor) { this.source.connect(this.processor); this.processor.connect(this.inputGain); }
    else this.source.connect(this.inputGain);
    await this.context.resume();
    return !this.disposed;
  }
  /** Input volume in percent (0–300); changes apply smoothly while speaking. */
  setGain(percent: number) {
    if (this.disposed || !Number.isFinite(percent)) return;
    this.inputGain.gain.setTargetAtTime(Math.max(0, Math.min(300, percent)) / 100, this.context.currentTime, 0.02);
  }
  /** Current outgoing peak level after gain and limiting, in dBFS (−100 when silent). */
  level() {
    if (this.disposed) return -100;
    this.analyser.getFloatTimeDomainData(this.samples);
    return peakDb(this.samples);
  }
  get inputTrack() { return this.input?.getAudioTracks()[0]; }
  get settings() { return this.input?.getAudioTracks()[0]?.getSettings(); }
  // SDK2.22's optional processor type is invariant under exactOptionalPropertyTypes;
  // this is the same public LocalAudioTrack object at the SDK publication boundary.
  get publicationTrack() { return this.track as unknown as LocalTrack; }
  get live() { return !this.disposed && this.input?.getAudioTracks()[0]?.readyState === 'live' && this.track.mediaStreamTrack.readyState === 'live'; }
  async resume() { await this.context.resume(); }
  open() { if (!this.live) return false; this.gate.gain.setValueAtTime(1, this.context.currentTime); return true; }
  close() {
    if (this.disposed) return;
    this.gate.gain.setValueAtTime(0, this.context.currentTime);
    if (this.processor) void this.context.suspend().catch(() => {});
  }
  dispose() {
    if (this.disposed) return;
    this.close(); this.disposed = true; this.controller.abort(); this.input?.getTracks().forEach(track => track.stop()); this.track.stop();
    this.processor?.destroy(); this.processor?.disconnect(); this.processor?.port.close(); this.processor = undefined;
    this.source?.disconnect(); this.inputGain.disconnect(); this.limiter.disconnect(); this.clipper.disconnect(); this.analyser.disconnect(); this.gate.disconnect(); void this.context.close().catch(() => {});
  }
}

export { GatedMicrophone as PttMicrophone };
