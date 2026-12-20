import { estimateTokens } from '../core/util.js';

const SYSTEM_LABEL = (role) => {
  const r = String(role || '').toLowerCase();
  if (r === 'developer') return 'Developer instruction';
  if (r === 'system') return 'System instruction';
  if (r === 'tool') return 'Tool result';
  return null;
};

function blockText(block) {
  if (typeof block === 'string') return block;
  if (!block || typeof block !== 'object') return '';
  switch (block.type) {
    case 'text':
    case 'input_text':
    case 'output_text':
      return block.text ?? '';
    case 'thinking':
      return `[reasoning] ${block.thinking ?? block.text ?? ''}`;
    case 'image_url':
      return `[image: ${block.image_url?.url?.slice(0, 80) ?? 'url'}]`;
    case 'image':
      return `[image: ${block.source?.media_type ?? 'image'}]`;
    case 'tool_use':
      return `[tool call ${block.name}: ${JSON.stringify(block.input ?? {})}]`;
    case 'tool_result':
      return `[tool result ${block.tool_call_id ?? ''}: ${typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '')}]`;
    default:
      return JSON.stringify(block);
  }
}

export function messagesToPrompt(messages) {
  const parts = [];
  for (const msg of messages ?? []) {
    if (!msg) continue;
    const role = String(msg.role || 'user').toLowerCase();
    const label = SYSTEM_LABEL(role);
    const content = msg.content;
    if (Array.isArray(content)) {
      const text = content.map(blockText).filter(Boolean).join('\n');
      parts.push(label ? `## ${label}\n${text}` : text);
    } else if (typeof content === 'string' && content) {
      parts.push(label ? `## ${label}\n${content}` : content);
    }
  }
  return parts.join('\n\n');
}

export function buildPromptPayload(req, content, tools) {
  const data = {};
  if (req.maxTokens) data.max_tokens = req.maxTokens;
  if (req.reasoningEffort) data.reasoning_effort = req.reasoningEffort;
  if (req.responseFormat) data.response_format = req.responseFormat;
  if (req.temperature != null) data.temperature = req.temperature;
  if (req.topP != null) data.top_p = req.topP;
  if (req.stop) data.stop = req.stop;
  if (req.seed != null) data.seed = req.seed;
  if (tools?.length) data.tools = tools;
  if (req.toolChoice && req.toolChoice !== 'auto') data.tool_choice = req.toolChoice;
  return {
    submission_id: `bp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    content,
    model: req.model,
    data
  };
}

export function toCanonicalEvent(type, payload) {
  switch (type) {
    case 'text':
      return { type: 'text', text: payload };
    case 'thinking':
      return { type: 'thinking', text: payload };
    case 'tool_call':
      return { type: 'tool_call', id: payload.id, name: payload.name, arguments: payload.arguments };
    case 'usage':
      return { type: 'usage', usage: payload };
    case 'error':
      return { type: 'error', error: payload };
    case 'done':
      return { type: 'done' };
    default:
      return null;
  }
}

export function estimateUsage(req, text) {
  const output = estimateTokens(text);
  return {
    prompt_tokens: req.inputTokens || 0,
    completion_tokens: output,
    total_tokens: (req.inputTokens || 0) + output
  };
}
