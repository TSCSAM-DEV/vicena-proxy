import { uid } from '../../core/util.js';

export function openaiNonStream(req, result) {
  const toolCalls = (result.toolCalls ?? []).map((tc) => ({
    id: tc.id,
    type: 'function',
    function: { name: tc.name, arguments: tc.arguments }
  }));
  const message = {
    role: 'assistant',
    content: result.text || null,
    ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
    ...(toolCalls.length ? { tool_calls: toolCalls } : {})
  };
  return {
    id: uid('chatcmpl-'),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: req.model,
    choices: [{
      index: 0,
      message,
      finish_reason: toolCalls.length ? 'tool_calls' : 'stop'
    }],
    usage: result.usage
  };
}

export class OpenAIStreamEncoder {
  constructor(req, format = 'field') {
    this.req = req;
    this.format = format;
    this.id = uid('chatcmpl-');
    this.created = Math.floor(Date.now() / 1000);
    this.toolIndexes = new Map();
    this.reasoningSent = false;
    this.textSent = false;
    this.finishSent = false;
    this.usageSent = false;
  }

  frame(delta, finishReason = null, usage = null) {
    return {
      id: this.id,
      object: 'chat.completion.chunk',
      created: this.created,
      model: this.req.model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {})
    };
  }

  encode(ev) {
    switch (ev.type) {
      case 'role':
        return this.frame({ role: 'assistant', content: '' });
      case 'thinking': {
        if (this.format === 'tag') return this.frame({ content: `<<THINK>>${ev.text}` });
        this.reasoningSent = true;
        return this.frame({ reasoning_content: ev.text });
      }
      case 'text': {
        if (this.format === 'tag' && this.reasoningSent && !this.textSent) {
          this.textSent = true;
          return this.frame({ content: `<</THINK>>${ev.text}` });
        }
        return this.frame({ content: ev.text });
      }
      case 'tool_call': {
        if (!this.toolIndexes.has(ev.id)) this.toolIndexes.set(ev.id, this.toolIndexes.size);
        const index = this.toolIndexes.get(ev.id);
        return this.frame({
          tool_calls: [{
            index,
            id: ev.partial ? undefined : ev.id,
            type: 'function',
            function: {
              name: ev.partial ? undefined : ev.name,
              arguments: ev.arguments ?? ''
            }
          }]
        });
      }
      case 'tool_call_done':
        return null;
      case 'usage':
        this.usage = ev.usage;
        return null;
      case 'done': {
        if (this.finishSent) return null;
        this.finishSent = true;
        const toolCalls = this.toolIndexes.size > 0;
        const frames = [this.frame({}, toolCalls ? 'tool_calls' : 'stop')];
        if (this.req.includeUsage && this.usage) {
          frames.push({
            id: this.id,
            object: 'chat.completion.chunk',
            created: this.created,
            model: this.req.model,
            choices: [],
            usage: this.usage
          });
        }
        return frames;
      }
      case 'error':
        return this.frame({ content: '' });
      default:
        return null;
    }
  }
}
