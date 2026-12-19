import workletUrl from './dpdfnet-worklet.js?url&no-inline';
import type { NoiseProcessor } from './enhancedNoise';

export async function createDpdfNet(context: AudioContext, signal: AbortSignal, failed: () => void): Promise<NoiseProcessor> {
  await context.audioWorklet.addModule(workletUrl);
  signal.throwIfAborted();
  const worker = new Worker(new URL('./dpdfnet-worker.js', import.meta.url), { type: 'module' });
  const channel = new MessageChannel();
  let node: AudioWorkletNode | undefined;
  const dispose = () => {
    worker.terminate();
    channel.port1.close();
    channel.port2.close();
    node?.disconnect();
    node?.port.close();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      const ready = () => { signal.removeEventListener('abort', onAbort); resolve(); };
      const failure = () => { signal.removeEventListener('abort', onAbort); reject(new Error('Noise processor could not load')); };
      worker.onmessage = ({ data }) => { if (data.ready) ready(); else if (data.error) failure(); };
      worker.onerror = failure;
      worker.postMessage({ port: channel.port1 }, [channel.port1]);
    });
    signal.throwIfAborted();
    node = new AudioWorkletNode(context, 'dpdf-bridge', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
    });
    node.port.onmessage = ({ data }) => { if (data.overload) failed(); };
    worker.onmessage = ({ data }) => { if (data.error) failed(); };
    worker.onerror = failed;
    node.port.postMessage({ port: channel.port2 }, [channel.port2]);
    return { node, dispose, reset: () => node?.port.postMessage({ reset: true }) };
  } catch (error) {
    dispose();
    throw error;
  }
}
