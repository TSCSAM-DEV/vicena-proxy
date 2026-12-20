import { uid } from '../../core/util.js';

export function anthropicNonStream(req, result) {
  const content = [];
  if (result.reasoning) content.push({ type: 'thinking', thinking: result.reasoning, signature: '' });
  if (result.text) content.push({ type: 'text', text: result.text });
  for (const tc of result.toolCalls ?? []) {
    content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: safeJson(tc.arguments) });
  }
  return {
    id: uid('msg_'),
    type: 'message',
    role: 'assistant',
    model: req.model,
    content,
    stop_reason: result.toolCalls?.length ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: result.usage?.prompt_tokens ?? 0,
      output_tokens: result.usage?.completion_tokens ?? 0
    }
  };
}

function safeJson(s) {
  try { return typeof s === 'string' ? JSON.parse(s) : s; } catch { return {}; }
}

export class AnthropicStreamEncoder {
  constructor(req) {
    this.req = req;
    this.id = uid('msg_');
    this.model = req.model;
    this.inputTokens = req.inputTokens || 0;
    this.outputTokens = 0;
    this.blocks = new Map();
    this.nextIndex = 0;
    this.started = false;
    this.stopped = false;
    this.finishReason = 'end_turn';
  }

  frame(event, data) {
    return { event, data };
  }

  openBlock(type, extra = {}) {
    const index = this.nextIndex++;
    this.blocks.set(type, index);
    return this.frame('content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type, ...extra }
    });
  }

  encode(ev) {
    const frames = [];
    if (!this.started) {
      this.started = true;
      frames.push(this.frame('message_start', {
        type: 'message_start',
        message: {
          id: this.id,
          type: 'message',
          role: 'assistant',
          model: this.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: this.inputTokens, output_tokens: 0 }
        }
      }));
    }

    switch (ev.type) {
      case 'thinking': {
        if (!this.blocks.has('thinking')) {
          frames.push(this.openBlock('thinking', { thinking: '', signature: '' }));
        }
        const index = this.blocks.get('thinking');
        frames.push(this.frame('content_block_delta', {
          type: 'content_block_delta', index,
          delta: { type: 'thinking_delta', thinking: ev.text }
        }));
        break;
      }
      case 'text': {
        if (!this.blocks.has('text')) {
          if (this.blocks.has('thinking')) {
            frames.push(this.frame('content_block_stop', { type: 'content_block_stop', index: this.blocks.get('thinking') }));
          }
          frames.push(this.openBlock('text', { text: '' }));
        }
        const index = this.blocks.get('text');
        frames.push(this.frame('content_block_delta', {
          type: 'content_block_delta', index,
          delta: { type: 'text_delta', text: ev.text }
        }));
        break;
      }
      case 'tool_call': {
        if (!this.blocks.has(`tool:${ev.id}`)) {
          if (this.blocks.has('text')) {
            frames.push(this.frame('content_block_stop', { type: 'content_block_stop', index: this.blocks.get('text') }));
          }
          const index = this.nextIndex++;
          this.blocks.set(`tool:${ev.id}`, index);
          frames.push(this.frame('content_block_start', {
            type: 'content_block_start', index,
            content_block: { type: 'tool_use', id: ev.id, name: ev.name, input: {} }
          }));
        }
        const index = this.blocks.get(`tool:${ev.id}`);
        frames.push(this.frame('content_block_delta', {
          type: 'content_block_delta', index,
          delta: { type: 'input_json_delta', partial_json: ev.arguments ?? '' }
        }));
        if (!ev.partial) this.finishReason = 'tool_use';
        break;
      }
      case 'usage':
        this.outputTokens = ev.usage?.completion_tokens ?? 0;
        break;
      case 'done': {
        if (this.stopped) return [];
        this.stopped = true;
        for (const [key, index] of this.blocks) {
          if (key === 'thinking' || key === 'text' || key.startsWith('tool:')) {
            frames.push(this.frame('content_block_stop', { type: 'content_block_stop', index }));
          }
        }
        frames.push(this.frame('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: this.finishReason, stop_sequence: null },
          usage: { output_tokens: this.outputTokens }
        }));
        frames.push(this.frame('message_stop', { type: 'message_stop' }));
        break;
      }
      default:
        break;
    }
    return frames;
  }
}
