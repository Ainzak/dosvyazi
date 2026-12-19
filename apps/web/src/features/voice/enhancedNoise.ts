import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';

export type NoiseEngine = 'browser' | 'rnnoise' | 'deepfilternet' | 'dpdfnet';
export type NoiseProcessor = { node: AudioWorkletNode; dispose: () => void; reset?: () => void };
const storageKey = 'dosvyazi-enhanced-noise';

export function savedNoiseEngine(): NoiseEngine {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === 'deepfilternet' || value === 'dpdfnet') return value;
    if (value === 'true') return 'rnnoise';
  } catch { /* Keep browser processing as the default if storage is unavailable. */ }
  return 'browser';
}

export function saveNoiseEngine(engine: NoiseEngine) {
  try {
    localStorage.setItem(storageKey, engine === 'deepfilternet' || engine === 'dpdfnet' ? engine : String(engine === 'rnnoise'));
  } catch { /* The preference still applies to this page. */ }
}

export function enhancedNoiseSupported() {
  return typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined' && typeof WebAssembly !== 'undefined' && typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' && window.isSecureContext;
}

async function rnnoise(context: AudioContext, signal: AbortSignal): Promise<NoiseProcessor> {
  const [{ RnnoiseWorkletNode }, bytes] = await Promise.all([
    import('@sapphi-red/web-noise-suppressor'),
    fetch(wasmUrl, { signal }).then(async response => {
      if (!response.ok) throw new Error('Noise processor could not load');
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > 1_048_576 || !WebAssembly.validate(bytes)) throw new Error('Noise processor is invalid');
      return bytes;
    }),
    context.audioWorklet.addModule(workletUrl),
  ]);
  signal.throwIfAborted();
  const node = new RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary: bytes });
  // Downmix stereo microphones before the one-channel processor.
  node.channelCount = 1; node.channelCountMode = 'explicit';
  return { node, dispose: () => { node.destroy(); node.disconnect(); node.port.close(); } };
}

async function deepfilternet(context: AudioContext, signal: AbortSignal, failed: () => void): Promise<NoiseProcessor> {
  const { createDeepFilterNetAudioWorklet } = await import('@workadventure/noise-suppression/deepfilternet');
  signal.throwIfAborted();
  const handle = await createDeepFilterNetAudioWorklet(context, {
    bypassUntilReady: false,
    speechAttenuationDb: 25,
    // Keep the model's own processing. The optional post-model gate adds lookahead latency.
    pauseAttenuationDb: 25,
    readyTimeoutMs: 10_000,
    onOverload: failed,
  });
  const { node } = handle;
  const dispose = () => { handle.dispose(); node.port.close(); };
  try {
    // Attach a rejection handler even if cancellation happened while the package fetched its assets.
    void handle.ready.catch(() => {});
    signal.throwIfAborted();
    await handle.ready;
    signal.throwIfAborted();
    node.port.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === 'error') failed();
    });
    return { node, dispose };
  } catch (error) { dispose(); throw error; }
}

// Model and worklet assets are loaded from the app origin only when used.
export async function createEnhancedNoise(context: AudioContext, engine: Exclude<NoiseEngine, 'browser'>, signal: AbortSignal, failed: () => void) {
  if (!enhancedNoiseSupported() || context.sampleRate !== 48000) throw new Error('Enhanced noise processing is unavailable');
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(engine === 'rnnoise' ? 10_000 : 30_000)]);
  // Bound startup even when a library download, import or addModule cannot be cancelled.
  // Late initialization never reaches microphone capture.
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(new DOMException('Noise processing cancelled', 'AbortError'));
    if (bounded.aborted) abort(); else bounded.addEventListener('abort', abort, { once: true });
  });
  const loading = engine === 'rnnoise' ? rnnoise(context, bounded) : engine === 'deepfilternet'
    ? deepfilternet(context, bounded, failed)
    : import('./dpdfnet').then(({ createDpdfNet }) => createDpdfNet(context, bounded, failed));
  const processor = await Promise.race([loading, cancelled]).finally(() => bounded.removeEventListener('abort', abort));
  if (bounded.aborted || context.state === 'closed') {
    processor.dispose(); throw new DOMException('Noise processing cancelled', 'AbortError');
  }
  processor.node.addEventListener('processorerror', failed, { once: true });
  return processor;
}
