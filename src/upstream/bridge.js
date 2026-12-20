import { uid, estimateTokens } from '../core/util.js';
import { ApiError, errors } from '../core/errors.js';
import { messagesToPrompt, buildPromptPayload, estimateUsage } from './normalizer.js';
import { TagStreamParser } from './tag-parser.js';

const TOOL_PROTOCOL = `CRITICAL TOOL CALLING PROTOCOL:
You have access to the tools listed below. When and only when you need to call one of them, emit EXACTLY this format and nothing else for that call:

<<TOOL>>{"name":"TOOL_NAME","arguments":{...}}<</TOOL>>

Rules:
- Emit one tag per tool call. Emit multiple tags sequentially for parallel calls.
- Arguments MUST be a valid JSON object.
- Never wrap the tag in markdown or code fences.
- Never call tools via exec or JavaScript code.
- After emitting tool calls, stop generating and wait for results.

TOOL DEFINITIONS:
`;

function toolInstruction(req) {
  if (!req.tools?.length) return '';
  return `\n\n${TOOL_PROTOCOL}${JSON.stringify(req.tools, null, 2)}`;
}

export class VicenaBridge {
  constructor({ accounts, client, config, logger, bus }) {
    this.accounts = accounts;
    this.client = client;
    this.config = config;
    this.log = logger;
    this.bus = bus;
    this.startedAt = Date.now();
  }

  async run(req, emit, signal, attempt = 0) {
    const candidates = this.accounts.candidates(req.model);
    if (!candidates.length) {
      throw errors.rateLimit('No Vicena account available. All accounts are cooling down or disabled.', 'all_accounts_unavailable', 60);
    }
    const maxAttempts = Math.min(candidates.length, 3);
    let lastError;
    for (const account of candidates.slice(0, maxAttempts)) {
      try {
        return await this.#runAccount(account, req, emit, signal);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'context_length_exceeded') throw err;
        lastError = err;
        if (signal?.aborted) throw err;
        this.log.warn('account attempt failed', account.email, err.message);
        const reason = err.reason || (err.message?.includes('plan_required') ? 'plan_required' : null);
        await this.accounts.invalidate(account, err.status || 500, req.model, reason);
        if (attempt < 2) {
          try { await this.accounts.ensureToken(account); } catch {}
        }
      }
    }
    throw lastError || errors.upstream('All upstream attempts failed');
  }

  async #runAccount(account, req, emit, signal) {
    const token = await this.accounts.ensureToken(account);
    let chat = null;
    let lastEventId = 0;
    let text = '';
    let usage = null;
    let toolCalls = [];
    let ended = false;
    let endFailure = null;
    const streamIds = new Map();
    let pendingToolParsed = false;

    const emittedText = (delta) => {
      text += delta;
      emit({ type: 'text', text: delta });
    };
    const emulatedTool = (raw) => {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { emulatedText(raw); return; }
      if (!parsed?.name) { emulatedText(raw); return; }
      const id = uid('call_');
      const args = typeof parsed.arguments === 'string' ? parsed.arguments : JSON.stringify(parsed.arguments ?? {});
      const tc = { id, name: parsed.name, arguments: args };
      toolCalls.push(tc);
      emit({ type: 'tool_call', id, name: tc.name, arguments: args, index: toolCalls.length - 1, partial: false });
      emit({ type: 'tool_call_done', id });
    };
    const emulatedText = (raw) => {
      text += raw;
      emit({ type: 'text', text: raw });
    };
    const tagParser = new TagStreamParser([
      { open: '<<THINK>>', close: '<</THINK>>', type: 'thinking' },
      { open: '<<TOOL>>', close: '<</TOOL>>', type: 'tool_call' }
    ], (type, value) => {
      if (type === 'thinking') emit({ type: 'thinking', text: value });
      else if (type === 'tool_call') emulatedTool(value);
      else emulatedText(value);
    });

    const abortHandler = async () => {
      if (chat?.id) {
        try { await this.client.stop(token, chat.id); } catch {}
      }
    };
    signal?.addEventListener('abort', abortHandler, { once: true });

    try {
      chat = await this.client.createChat(token);
      const chatId = chat.id;
      let prompt = messagesToPrompt(req.messages);
      const extra = toolInstruction(req);
      if (extra) prompt += `\n\n${extra}`;
      const payload = buildPromptPayload(req, prompt, req.tools?.length ? req.tools : null);
      await this.client.sendPrompt(token, chatId, payload);
      this.accounts.recordUsage(account, req.inputTokens, 0);

      const res = await this.client.events(token, chatId, { after: 0, signal });
      if (!res.ok) {
        const text = await res.text();
        let data = null;
        try { data = JSON.parse(text); } catch { data = text; }
        const { parseUpstreamError } = await import('../core/util.js');
        throw parseUpstreamError(res.status, data, res.headers.get('retry-after'));
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        if (signal?.aborted) throw new Error('aborted');
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          let ev;
          try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          const result = this.#handleEvent(ev, {
            emit, streamIds, lastEventId, textRef: { v: text }, usageRef: { v: usage },
            toolCalls, req, account, signal, chatId, token, tagParser
          });
          usage = result.usage;
          lastEventId = result.lastEventId ?? lastEventId;
          if (ev.type === 'appended' && Array.isArray(ev.events)) {
            const endEv = ev.events.find((e) => e.type === 'ended');
            if (endEv) {
              ended = true;
              if (endEv.outcome?.type === 'failed') endFailure = endEv.outcome.failure || 'failed';
            }
          }
        }
        if (ended) {
          try { reader.cancel(); } catch {}
          break;
        }
      }

      if (!ended) {
        const history = await this.client.json(`/chats/${chatId}/history?after=${lastEventId}`, { token }).catch(() => null);
        if (history?.events) {
          for (const ev of history.events) {
            if (ev.type === 'response' && ev.usage) usage = this.#mapUsage(ev.usage);
            if (ev.type === 'ended') {
              ended = true;
              if (ev.outcome?.type === 'failed') endFailure = ev.outcome.failure || 'failed';
            }
          }
        }
      }

      tagParser.end();

      if (endFailure) {
        const err = new ApiError(400, 'upstream_failed', `Vicena ended with failure: ${endFailure}`, { reason: endFailure });
        err.reason = endFailure;
        throw err;
      }

      const finalUsage = usage || estimateUsage(req, text);
      emit({ type: 'usage', usage: finalUsage });
      emit({ type: 'done' });
      this.accounts.stats.inputTokens += finalUsage.prompt_tokens || 0;
      this.accounts.stats.outputTokens += finalUsage.completion_tokens || 0;
      await this.accounts.saveStats().catch(() => {});
      return { text, usage: finalUsage, toolCalls };
    } finally {
      signal?.removeEventListener('abort', abortHandler);
      if (chat?.id) {
        try { await this.client.deleteChat(token, chat.id); } catch {}
      }
    }
  }

  #mapUsage(u) {
    return {
      prompt_tokens: u.input_tokens ?? 0,
      completion_tokens: u.output_tokens ?? 0,
      total_tokens: (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
      reasoning_tokens: u.reasoning_tokens ?? 0,
      cached_input_tokens: u.cached_input_tokens ?? 0,
      cost_usd: u.cost_usd ?? 0
    };
  }

  #handleEvent(ev, ctx) {
    const { emit, streamIds, toolCalls, req, tagParser } = ctx;
    let text = ctx.textRef.v;
    let usage = ctx.usageRef.v;
    let lastEventId = ctx.lastEventId;

    if (ev.type === 'opened' && ev.session?.last_event_id != null) {
      lastEventId = ev.session.last_event_id;
    }

    if (ev.type === 'live' && ev.kind === 'delta') {
      const stream = ev.stream || {};
      const streamId = ev.stream_id || 'default';
      const delta = ev.delta ?? '';
      if (stream.type === 'text') {
        tagParser.push(delta);
      } else if (stream.type === 'reasoning' || stream.type === 'thinking') {
        emit({ type: 'thinking', text: delta, streamId });
      } else if (stream.type === 'tool_input') {
        const name = stream.name || 'tool';
        if (!streamIds.has(streamId)) {
          const id = uid('call_');
          streamIds.set(streamId, { id, name, args: '' });
          toolCalls.push({ id, name, arguments: '' });
        }
        const rec = streamIds.get(streamId);
        rec.args += delta;
        const tc = toolCalls.find((t) => t.id === rec.id);
        if (tc) {
          tc.arguments = rec.args;
          emit({ type: 'tool_call', id: tc.id, name: tc.name, arguments: delta, index: toolCalls.indexOf(tc), partial: true });
        }
      }
      return { text, usage, lastEventId };
    }

    if (ev.type === 'appended' && Array.isArray(ev.events)) {
      for (const event of ev.events) {
        if (event.id != null) lastEventId = Math.max(lastEventId, event.id);
        if (event.type === 'response' && event.usage) {
          usage = this.#mapUsage(event.usage);
        } else if (event.type === 'message' && event.role === 'assistant' && !text) {
          const parts = Array.isArray(event.content) ? event.content : [];
          const t = parts.map((b) => (b?.type === 'text' ? b.text : '')).join('');
          if (t) {
            tagParser.push(t);
          }
        } else if (event.type === 'tool_call') {
          const name = event.name;
          const declared = req.tools?.some((t) => t.name === name);
          if (declared) {
            const id = uid('call_');
            const args = typeof event.arguments === 'string' ? event.arguments : JSON.stringify(event.arguments ?? {});
            toolCalls.push({ id, name, arguments: args });
            emit({ type: 'tool_call', id, name, arguments: args, index: toolCalls.length - 1, partial: false });
            emit({ type: 'tool_call_done', id });
          }
        }
      }
      return { text, usage, lastEventId };
    }

    return { text, usage, lastEventId };
  }
}
