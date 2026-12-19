/* global self, location */
import FFT from 'fft.js';
import * as ort from 'onnxruntime-web/wasm';
import runtimeUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import stateUrl from './dpdfnet2-state.bin?url&no-inline';
import modelUrl from './dpdfnet2-48khz-hr.onnx?url&no-inline';

const hop = 480;
const size = 960;
const stride = 15;
const subSize = 64;

class Fourier {
  constructor() {
    this.fft = new FFT(subSize);
    this.part = this.fft.createComplexArray();
    this.parts = Array.from({ length: stride }, () => this.fft.createComplexArray());
    this.real = new Float64Array(size * stride);
    this.imag = new Float64Array(size * stride);
    for (let k = 0; k < size; k++) for (let r = 0; r < stride; r++) {
      const phase = -2 * Math.PI * k * r / size;
      this.real[k * stride + r] = Math.cos(phase);
      this.imag[k * stride + r] = Math.sin(phase);
    }
  }

  transform(input, output, bins) {
    for (let r = 0; r < stride; r++) {
      for (let i = 0; i < subSize; i++) {
        const offset = (i * stride + r) * 2;
        this.part[2 * i] = input[offset];
        this.part[2 * i + 1] = input[offset + 1];
      }
      this.fft.transform(this.parts[r], this.part);
    }
    for (let k = 0; k < bins; k++) {
      const frequency = 2 * (k % subSize);
      const offset = k * stride;
      let a = 0, b = 0;
      for (let r = 0; r < stride; r++) {
        const re = this.parts[r][frequency], im = this.parts[r][frequency + 1];
        a += re * this.real[offset + r] - im * this.imag[offset + r];
        b += re * this.imag[offset + r] + im * this.real[offset + r];
      }
      output[2 * k] = a;
      output[2 * k + 1] = b;
    }
  }
}

class Enhancer {
  constructor(session, initial) {
    this.session = session;
    this.initial = initial;
    this.fft = new Fourier();
    this.analysis = new Float64Array(2 * size);
    this.spectrum = new Float32Array(2 * (hop + 1));
    this.inverse = new Float64Array(2 * size);
    this.window = Float32Array.from({ length: size }, (_, i) =>
      Math.sin(0.5 * Math.PI * Math.sin(Math.PI * (i + 0.5) / size) ** 2));
    this.reset();
  }

  reset() {
    this.state = new ort.Tensor('float32', this.initial.slice(), [this.initial.length]);
    this.previous = null;
    this.tail = new Float32Array(hop);
  }

  async process(block) {
    if (!this.previous) {
      this.previous = block;
      return new Float32Array(hop);
    }
    for (let i = 0; i < hop; i++) {
      this.analysis[2 * i] = this.previous[i] * this.window[i];
      this.analysis[2 * (i + hop)] = block[i] * this.window[i + hop];
    }
    this.previous = block;
    this.fft.transform(this.analysis, this.spectrum, hop + 1);
    const result = await this.session.run({
      spec: new ort.Tensor('float32', this.spectrum, [1, 1, hop + 1, 2]),
      state_in: this.state,
    });
    this.state = result.state_out;
    const spec = result.spec_e.data;
    for (let k = 0; k < size; k++) {
      const bin = k <= hop ? k : size - k;
      this.analysis[2 * k] = spec[2 * bin];
      this.analysis[2 * k + 1] = (k <= hop ? -1 : 1) * spec[2 * bin + 1];
    }
    this.fft.transform(this.analysis, this.inverse, size);
    const output = new Float32Array(hop);
    for (let i = 0; i < hop; i++) {
      output[i] = this.tail[i] + this.inverse[2 * i] / size * this.window[i];
      this.tail[i] = this.inverse[2 * (i + hop)] / size * this.window[i + hop];
    }
    this.analysis.fill(0);
    return output;
  }
}

self.onmessage = async ({ data: { port } }) => {
  try {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = {
      mjs: new URL(runtimeUrl, location.href).href,
      wasm: new URL(wasmUrl, location.href).href,
    };
    const response = await fetch(stateUrl);
    if (!response.ok) throw new Error('Initial state unavailable');
    const initial = new Float32Array(await response.arrayBuffer());
    if (initial.length !== 56436) throw new Error('Unexpected Ceva initial state');
    const session = await ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'] });
    const enhancer = new Enhancer(session, initial);
    let tail = Promise.resolve();
    port.onmessage = ({ data: { index, block, generation, reset } }) => {
      tail = tail.then(async () => {
        if (reset) { enhancer.reset(); return; }
        const output = await enhancer.process(block);
        port.postMessage({ index, output, generation }, [output.buffer]);
      });
      void tail.catch(error => self.postMessage({ error: String(error) }));
    };
    self.postMessage({ ready: true });
  } catch (error) { self.postMessage({ error: String(error.stack ?? error) }); }
};
