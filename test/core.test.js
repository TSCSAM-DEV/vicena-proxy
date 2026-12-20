import test from 'node:test';
import assert from 'node:assert/strict';
import { TagStreamParser } from '../src/upstream/tag-parser.js';
import { normalizeOpenAI, normalizeAnthropic, normalizeResponses } from '../src/adapters/inbound/normalize.js';
import { OpenAIStreamEncoder, openaiNonStream } from '../src/adapters/outbound/openai.js';
import { AnthropicStreamEncoder, anthropicNonStream } from '../src/adapters/outbound/anthropic.js';
import { parseUpstreamError, estimateTokens } from '../src/core/util.js';
import { responsesNonStream, ResponsesStreamEncoder } from '../src/adapters/outbound/responses.js';

test('tag parser keeps tags intact across chunk boundaries', () => {
  const out = [];
  const p = new TagStreamParser([
    { open: '<<THINK>>', close: '<</THINK>>', type: 'thinking' },
    { open: '<<TOOL>>', close: '<</TOOL>>', type: 'tool_call' }
  ], (type, text) => out.push([type, text]));
  for (const ch of ['Hel', 'lo <<THI', 'NK>>deep ', 'thought<', '</THINK>> world', ' <<TOOL>>{"a":1}', '<</TO', 'OL>>!']) p.push(ch);
  p.end();
  assert.deepEqual(out.filter((x) => x[0] === 'thinking').map((x) => x[1]), ['deep thought']);
  assert.deepEqual(out.filter((x) => x[0] === 'tool_call').map((x) => x[1]), ['{"a":1}']);
  assert.equal(out.filter((x) => x[0] === 'text').map((x) => x[1]).join(''), 'Hello  world !');
});

test('tag parser handles unterminated tag at end without leaking', () => {
  const out = [];
  const p = new TagStreamParser([{ open: '<<THINK>>', close: '<</THINK>>', type: 'thinking' }], (t, x) => out.push([t, x]));
  p.push('text <<THINK>>partial');
  p.end();
  assert.equal(out.filter((x) => x[0] === 'thinking').length, 0);
  assert.equal(out.map((x) => x[1]).join(''), 'text <<THINK>>partial');
});

test('normalizeOpenAI preserves tools, tool_choice and system arrays', () => {
  const req = normalizeOpenAI({
    model: 'm', messages: [{ role: 'system', content: [{ type: 'text', text: 'sys' }] }, { role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object', properties: { a: { anyOf: [{ type: 'string' }, { type: 'number' }] } } } } }],
    tool_choice: { type: 'function', function: { name: 'f' } },
    stream: true, stream_options: { include_usage: true }
  });
  assert.equal(req.tools[0].name, 'f');
  assert.equal(req.toolChoice, 'f');
  assert.equal(req.stream, true);
  assert.equal(req.includeUsage, true);
  assert.ok(req.inputTokens > 0);
});

test('normalizeAnthropic maps tool_result, thinking and image blocks', () => {
  const req = normalizeAnthropic({
    model: 'm', system: 'be concise',
    messages: [
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'tool_use', id: 't1', name: 'calc', input: { x: 1 } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '2' }, { type: 'image', source: { media_type: 'image/png', data: 'AAA' } }] }
    ],
    tools: [{ name: 'calc', input_schema: { type: 'object' } }],
    thinking: { type: 'enabled', budget_tokens: 12000 }
  });
  assert.equal(req.messages[0].role, 'system');
  assert.equal(req.messages[1].content[1].type, 'tool_use');
  assert.equal(req.messages[2].content[0].tool_call_id, 't1');
  assert.equal(req.messages[2].content[1].image_url.url, 'data:image/png;base64,AAA');
  assert.equal(req.reasoningEffort, 'high');
});

test('normalizeResponses maps function_call and output', () => {
  const req = normalizeResponses({
    model: 'm', instructions: 'sys', input: [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      { type: 'function_call_output', call_id: 'c1', output: 'ok' }
    ]
  });
  assert.equal(req.messages[0].role, 'system');
  assert.equal(req.messages[2].role, 'tool');
  assert.equal(req.messages[2].content[0].tool_call_id, 'c1');
});

test('OpenAI streaming encoder keeps one block per type and stable ids', () => {
  const enc = new OpenAIStreamEncoder({ model: 'm', includeUsage: true }, 'field');
  const frames = [];
  const collect = (e) => { const f = enc.encode(e); if (f) frames.push(...[].concat(f)); };
  collect({ type: 'role' });
  collect({ type: 'thinking', text: 'reason' });
  collect({ type: 'thinking', text: 'ing' });
  collect({ type: 'text', text: 'hello' });
  collect({ type: 'text', text: ' world' });
  collect({ type: 'tool_call', id: 'c1', name: 'f', arguments: '{"a":', partial: true });
  collect({ type: 'tool_call', id: 'c1', name: 'f', arguments: '1}', partial: false });
  collect({ type: 'usage', usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } });
  collect({ type: 'done' });
  assert.equal(frames[0].choices[0].delta.role, 'assistant');
  const reasoning = frames.filter((f) => f.choices[0]?.delta?.reasoning_content);
  assert.equal(reasoning.length, 2);
  assert.equal(reasoning[0].id, reasoning[1].id);
  const content = frames.filter((f) => typeof f.choices[0]?.delta?.content === 'string' && f.choices[0].delta.content);
  assert.equal(content.length, 2);
  const ids = new Set(frames.filter((f) => f.choices[0]?.delta?.tool_calls).map((f) => f.choices[0].delta.tool_calls[0].id).filter(Boolean));
  assert.equal(ids.size, 1);
  const finishes = frames.filter((f) => f.choices[0]?.finish_reason);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0].choices[0].finish_reason, 'tool_calls');
  const usageFrames = frames.filter((f) => f.usage);
  assert.equal(usageFrames.length, 1);
});

test('Anthropic streaming encoder emits full event cycle', () => {
  const enc = new AnthropicStreamEncoder({ model: 'm', inputTokens: 10 });
  const frames = [];
  const collect = (e) => frames.push(...enc.encode(e));
  collect({ type: 'thinking', text: 'h' });
  collect({ type: 'text', text: 'a' });
  collect({ type: 'text', text: 'b' });
  collect({ type: 'tool_call', id: 'c1', name: 'f', arguments: '{}', partial: false });
  collect({ type: 'usage', usage: { completion_tokens: 5 } });
  collect({ type: 'done' });
  const events = frames.map((f) => f.event);
  assert.ok(events.includes('message_start'));
  assert.ok(events.includes('content_block_start'));
  assert.ok(events.includes('content_block_delta'));
  assert.ok(events.includes('content_block_stop'));
  assert.ok(events.includes('message_delta'));
  assert.ok(events.includes('message_stop'));
  assert.equal(events.filter((e) => e === 'message_stop').length, 1);
  const deltas = frames.filter((f) => f.event === 'content_block_delta');
  const textIdx = new Set(deltas.filter((f) => f.data.delta.type === 'text_delta').map((f) => f.data.index));
  assert.equal(textIdx.size, 1);
  assert.ok(deltas.some((f) => f.data.delta.type === 'thinking_delta'));
  assert.ok(deltas.some((f) => f.data.delta.type === 'input_json_delta'));
});

test('non-stream outputs include usage and tool calls', () => {
  const result = { text: 'hi', usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 }, toolCalls: [{ id: 'c1', name: 'f', arguments: '{"a":1}' }] };
  const o = openaiNonStream({ model: 'm' }, result);
  assert.equal(o.choices[0].finish_reason, 'tool_calls');
  assert.equal(o.choices[0].message.tool_calls[0].function.name, 'f');
  const a = anthropicNonStream({ model: 'm' }, result);
  assert.equal(a.stop_reason, 'tool_use');
  assert.equal(a.content.find((c) => c.type === 'tool_use').name, 'f');
  const r = responsesNonStream({ model: 'm' }, result);
  assert.ok(r.output.find((o) => o.type === 'function_call'));
});

test('error translation maps rate limit, context length and session expiry', () => {
  assert.equal(parseUpstreamError(429, { code: 'rate_limited' }).status, 429);
  assert.equal(parseUpstreamError(400, { error: { message: 'maximum context length exceeded' } }).code, 'context_length_exceeded');
  assert.equal(parseUpstreamError(401, { error: 'invalid token' }).code, 'session_expired');
  assert.equal(parseUpstreamError(503, { error: 'busy' }).status, 502);
});

test('estimateTokens returns positive integer', () => {
  assert.ok(estimateTokens('hello world') > 0);
  assert.equal(estimateTokens(''), 0);
});

test('Responses stream encoder emits lifecycle', () => {
  const enc = new ResponsesStreamEncoder({ model: 'm' });
  const frames = [...enc.encode({ type: 'text', text: 'hi' }), ...enc.encode({ type: 'done' })];
  const types = frames.map((f) => f.type);
  assert.ok(types.includes('response.created'));
  assert.ok(types.includes('response.output_text.delta'));
  assert.ok(types.includes('response.completed'));
});
