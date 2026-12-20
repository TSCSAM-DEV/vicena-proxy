import { countContentTokens, estimateTokens } from '../../core/util.js';

export function normalizeOpenAI(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const tools = [];
  for (const t of body.tools ?? []) {
    if (t?.type === 'function' && t.function) tools.push({ type: 'function', ...t.function });
    else if (t?.name) tools.push({ type: 'function', name: t.name, description: t.description, parameters: t.parameters });
  }
  for (const f of body.functions ?? []) {
    tools.push({ type: 'function', name: f.name, description: f.description, parameters: f.parameters });
  }
  let toolChoice = body.tool_choice ?? 'auto';
  if (toolChoice && typeof toolChoice === 'object' && toolChoice.function?.name) toolChoice = toolChoice.function.name;

  return {
    api: 'openai',
    model: body.model || 'openai/gpt-6.3-astra',
    messages,
    tools,
    toolChoice,
    maxTokens: body.max_completion_tokens ?? body.max_tokens ?? null,
    temperature: body.temperature ?? null,
    topP: body.top_p ?? null,
    stop: body.stop ?? null,
    reasoningEffort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
    responseFormat: body.response_format ?? null,
    stream: !!body.stream,
    includeUsage: !!(body.stream_options?.include_usage || body.stream_options),
    seed: body.seed ?? null,
    user: body.user ?? null,
    inputTokens: messages.reduce((n, m) => n + countContentTokens(m?.content) + estimateTokens(m?.role || ''), 0)
  };
}

export function normalizeAnthropic(body) {
  const messages = [];
  if (body.system) {
    const sys = Array.isArray(body.system)
      ? body.system.map((b) => (typeof b === 'string' ? b : b?.text ?? '')).join('\n')
      : String(body.system);
    messages.push({ role: 'system', content: sys });
  }
  for (const m of body.messages ?? []) {
    let role = m.role;
    let content = m.content;
    if (role === 'assistant' && Array.isArray(content)) {
      const parts = [];
      for (const b of content) {
        if (b?.type === 'text') parts.push({ type: 'text', text: b.text });
        else if (b?.type === 'thinking') parts.push({ type: 'thinking', thinking: b.thinking });
        else if (b?.type === 'tool_use') parts.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input });
      }
      content = parts;
    }
    if (role === 'user' && Array.isArray(content)) {
      content = content.map((b) => {
        if (b?.type === 'tool_result') {
          return {
            type: 'tool_result',
            tool_call_id: b.tool_use_id,
            content: Array.isArray(b.content) ? b.content.map((x) => (x?.type === 'text' ? x.text : x)).join('\n') : String(b.content ?? ''),
            is_error: !!b.is_error
          };
        }
        if (b?.type === 'image') return { type: 'image_url', image_url: { url: `data:${b.source?.media_type || 'image/png'};base64,${b.source?.data || ''}` } };
        return b;
      });
    }
    messages.push({ role, content });
  }
  const tools = (body.tools ?? []).map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.input_schema ?? t.parameters ?? { type: 'object', properties: {} }
  }));
  let toolChoice = body.tool_choice ?? 'auto';
  if (typeof toolChoice === 'object') {
    if (toolChoice.type === 'tool' && toolChoice.name) toolChoice = toolChoice.name;
    else if (toolChoice.type === 'any') toolChoice = 'required';
    else if (toolChoice.type === 'auto') toolChoice = 'auto';
    else toolChoice = 'none';
  }
  const thinking = body.thinking;
  return {
    api: 'anthropic',
    model: body.model || 'anthropic/claude-opus-5.5',
    messages,
    tools,
    toolChoice,
    maxTokens: body.max_tokens ?? null,
    temperature: body.temperature ?? null,
    topP: body.top_p ?? null,
    stop: body.stop_sequences ?? null,
    reasoningEffort: thinking?.type === 'enabled' ? (thinking.budget_tokens > 8000 ? 'high' : 'medium') : null,
    responseFormat: null,
    stream: !!body.stream,
    includeUsage: true,
    seed: null,
    user: body.metadata?.user_id ?? null,
    inputTokens: messages.reduce((n, m) => n + countContentTokens(m?.content) + estimateTokens(m?.role || ''), 0)
  };
}

export function normalizeResponses(body) {
  const messages = [];
  const instructions = body.instructions;
  if (instructions) messages.push({ role: 'system', content: instructions });
  const input = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : (body.input ?? []);
  for (const item of input) {
    if (item?.type === 'message' || item?.role) {
      const content = Array.isArray(item.content)
        ? item.content.map((b) => (b?.type === 'input_text' ? { type: 'text', text: b.text } : b))
        : item.content;
      messages.push({ role: item.role || 'user', content });
    } else if (item?.type === 'function_call') {
      messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: item.call_id, name: item.name, input: JSON.parse(item.arguments || '{}') }] });
    } else if (item?.type === 'function_call_output') {
      messages.push({ role: 'tool', content: [{ type: 'tool_result', tool_call_id: item.call_id, content: item.output }] });
    }
  }
  const tools = (body.tools ?? []).filter((t) => t?.type === 'function').map((t) => ({
    type: 'function', name: t.name, description: t.description, parameters: t.parameters
  }));
  return {
    api: 'responses',
    model: body.model || 'openai/gpt-6.3-astra',
    messages,
    tools,
    toolChoice: body.tool_choice ?? 'auto',
    maxTokens: body.max_output_tokens ?? null,
    temperature: body.temperature ?? null,
    topP: body.top_p ?? null,
    stop: null,
    reasoningEffort: body.reasoning?.effort ?? null,
    responseFormat: body.text?.format ?? null,
    stream: !!body.stream,
    includeUsage: true,
    seed: null,
    user: null,
    inputTokens: messages.reduce((n, m) => n + countContentTokens(m?.content) + estimateTokens(m?.role || ''), 0)
  };
}

export function normalizeRequest(api, body) {
  if (api === 'anthropic') return normalizeAnthropic(body);
  if (api === 'responses') return normalizeResponses(body);
  return normalizeOpenAI(body);
}
