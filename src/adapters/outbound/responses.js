import { uid } from '../../core/util.js';

export function responsesNonStream(req, result) {
  const output = [];
  if (result.text) {
    output.push({
      type: 'message',
      id: uid('msg_'),
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: result.text, annotations: [] }]
    });
  }
  for (const tc of result.toolCalls ?? []) {
    output.push({
      type: 'function_call',
      id: tc.id,
      call_id: tc.id,
      status: 'completed',
      name: tc.name,
      arguments: tc.arguments
    });
  }
  return {
    id: uid('resp_'),
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'completed',
    model: req.model,
    output,
    usage: {
      input_tokens: result.usage?.prompt_tokens ?? 0,
      output_tokens: result.usage?.completion_tokens ?? 0,
      total_tokens: result.usage?.total_tokens ?? 0
    }
  };
}

export class ResponsesStreamEncoder {
  constructor(req) {
    this.req = req;
    this.id = uid('resp_');
    this.itemId = uid('msg_');
    this.created = Math.floor(Date.now() / 1000);
    this.textOpened = false;
    this.done = false;
  }

  frame(type, data) {
    return { type, ...data };
  }

  encode(ev) {
    const frames = [];
    if (!this.done) {
      frames.push(this.frame('response.created', {
        response: { id: this.id, object: 'response', status: 'in_progress', model: this.req.model, created_at: this.created, output: [] }
      }));
      frames.push(this.frame('response.in_progress', {
        response: { id: this.id, object: 'response', status: 'in_progress', model: this.req.model, created_at: this.created }
      }));
      this.done = true;
    }
    switch (ev.type) {
      case 'text':
        if (!this.textOpened) {
          this.textOpened = true;
          frames.push(this.frame('response.output_item.added', {
            output_index: 0,
            item: { type: 'message', id: this.itemId, status: 'in_progress', role: 'assistant', content: [] }
          }));
          frames.push(this.frame('response.content_part.added', {
            item_id: this.itemId, output_index: 0, content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] }
          }));
        }
        frames.push(this.frame('response.output_text.delta', {
          item_id: this.itemId, output_index: 0, content_index: 0, delta: ev.text
        }));
        break;
      case 'tool_call':
        frames.push(this.frame('response.output_item.added', {
          output_index: 1,
          item: { type: 'function_call', id: ev.id, call_id: ev.id, name: ev.name, arguments: '', status: 'in_progress' }
        }));
        frames.push(this.frame('response.function_call_arguments.delta', {
          item_id: ev.id, output_index: 1, delta: ev.arguments ?? ''
        }));
        break;
      case 'done':
        if (this.textOpened) {
          frames.push(this.frame('response.output_text.done', {
            item_id: this.itemId, output_index: 0, content_index: 0, text: ''
          }));
          frames.push(this.frame('response.content_part.done', {
            item_id: this.itemId, output_index: 0, content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] }
          }));
          frames.push(this.frame('response.output_item.done', {
            output_index: 0,
            item: { type: 'message', id: this.itemId, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: '', annotations: [] }] }
          }));
        }
        frames.push(this.frame('response.completed', {
          response: { id: this.id, object: 'response', status: 'completed', model: this.req.model, created_at: this.created, output: [] }
        }));
        break;
      default:
        break;
    }
    return frames;
  }
}
