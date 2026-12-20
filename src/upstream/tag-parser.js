export class TagStreamParser {
  constructor(tags, emit) {
    this.tags = tags;
    this.emit = emit;
    this.buf = '';
    this.active = null;
  }

  push(chunk) {
    if (!chunk) return;
    this.buf += chunk;
    this.flush(false);
  }

  end() {
    this.flush(true);
    if (this.buf) {
      this.emit('text', this.buf);
      this.buf = '';
    }
  }

  flush(final) {
    while (true) {
      if (this.active) {
        const idx = this.buf.indexOf(this.active.close);
        if (idx >= 0) {
          const content = this.buf.slice(0, idx);
          this.buf = this.buf.slice(idx + this.active.close.length);
          const tag = this.active;
          this.active = null;
          this.emit(tag.type, content);
          continue;
        }
        if (!final) return;
        this.emit('text', this.active.open + this.buf);
        this.buf = '';
        this.active = null;
        continue;
      }

      let best = null;
      let bestIdx = Infinity;
      for (const t of this.tags) {
        const i = this.buf.indexOf(t.open);
        if (i >= 0 && i < bestIdx) { best = t; bestIdx = i; }
      }
      if (best) {
        if (bestIdx > 0) {
          this.emit('text', this.buf.slice(0, bestIdx));
          this.buf = this.buf.slice(bestIdx);
        }
        this.buf = this.buf.slice(best.open.length);
        this.active = best;
        continue;
      }

      let hold = 0;
      if (!final) {
        for (const t of this.tags) {
          const max = Math.min(t.open.length - 1, this.buf.length);
          for (let k = max; k > 0; k--) {
            if (this.buf.endsWith(t.open.slice(0, k))) {
              hold = Math.max(hold, k);
              break;
            }
          }
        }
      }
      if (hold > 0) {
        if (this.buf.length > hold) {
          this.emit('text', this.buf.slice(0, this.buf.length - hold));
          this.buf = this.buf.slice(-hold);
        }
        return;
      }
      if (this.buf) {
        this.emit('text', this.buf);
        this.buf = '';
      }
      return;
    }
  }
}

export const DEFAULT_TAGS = [
  { open: '<<THINK>>', close: '<</THINK>>', type: 'thinking' },
  { open: '<<TOOL>>', close: '<</TOOL>>', type: 'tool_call' }
];
