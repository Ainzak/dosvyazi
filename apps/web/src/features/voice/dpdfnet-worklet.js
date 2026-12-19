/* global AudioWorkletProcessor, registerProcessor */
const hop = 480;
const lead = 3;

class DpdfBridge extends AudioWorkletProcessor {
  constructor() {
    super();
    this.generation = 0;
    this.queued = new Map();
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data.reset) this.reset();
      if (data.port) {
        this.worker = data.port;
        this.worker.onmessage = ({ data: { index, output, generation } }) => {
          if (generation !== this.generation) return;
          this.pending--;
          if (index + lead > this.index || (index + lead === this.index && this.offset === 0))
            this.queued.set(index, output);
        };
        this.port.postMessage({ ready: true });
      }
    };
  }

  reset() {
    this.generation++;
    this.queued.clear();
    this.input = new Float32Array(hop);
    this.offset = 0;
    this.index = 0;
    this.pending = 0;
    this.missed = 0;
    this.playing = undefined;
    this.fault = false;
    this.worker?.postMessage({ reset: true });
  }

  process(inputs, outputs) {
    const source = inputs[0][0];
    const target = outputs[0][0];
    if (!this.worker || !source || this.fault) return true;
    for (let i = 0; i < target.length; i++) {
      if (this.offset === 0) {
        const due = this.index - lead;
        this.playing = this.queued.get(due);
        this.queued.delete(due);
        if (this.index % 100 === 0) this.missed = 0;
        if (due >= 0 && !this.playing && ++this.missed >= 8) {
          this.fault = true;
          this.port.postMessage({ overload: true });
          break;
        }
      }
      this.input[this.offset] = source[i];
      target[i] = this.playing?.[this.offset] ?? 0;
      if (++this.offset === hop) {
        if (this.pending < 6) {
          this.worker.postMessage({ index: this.index, block: this.input, generation: this.generation }, [this.input.buffer]);
          this.input = new Float32Array(hop);
          this.pending++;
        }
        this.index++;
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('dpdf-bridge', DpdfBridge);
