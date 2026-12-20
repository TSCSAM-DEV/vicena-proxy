import { randomUUID, createHash } from 'node:crypto';
import { ApiError } from './errors.js';

export const uid = (prefix = '') => prefix + randomUUID().replaceAll('-', '');

export const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export function estimateTokens(value) {
  if (value == null) return 0;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return 0;
  let chars = 0;
  let cjk = 0;
  for (const ch of text) {
    chars++;
    if (/[\u3040-\u30ff\u3400-\u9fff\ua000-\ud7ff]/.test(ch)) cjk++;
  }
  return Math.max(1, Math.ceil((chars - cjk) / 4 + cjk * 0.7));
}

export function countContentTokens(content) {
  if (typeof content === 'string') return estimateTokens(content);
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') total += estimateTokens(block.text || '');
    else if (block.type === 'image' || block.type === 'image_url') total += 1024;
    else if (block.type === 'tool_use' || block.type === 'tool_call') total += estimateTokens(block.input ?? block.arguments ?? {});
    else if (block.type === 'tool_result' || block.type === 'tool') total += estimateTokens(block.content ?? '');
    else total += estimateTokens(JSON.stringify(block));
  }
  return total;
}

export function parseUpstreamError(status, payload, retryAfter = null) {
  let code = null;
  let message = `Upstream HTTP ${status}`;
  if (payload) {
    if (typeof payload === 'string') {
      message = payload.slice(0, 500);
    } else if (typeof payload === 'object') {
      code = payload.code ?? payload.error?.code ?? null;
      message = String(payload.error ?? payload.message ?? payload.detail ?? message).slice(0, 500);
      if (typeof payload.error === 'object') {
        code = payload.error.code ?? code;
        message = String(payload.error.message ?? message).slice(0, 500);
      }
    }
  }
  const lower = `${code ?? ''} ${message}`.toLowerCase();
  let mappedStatus = status;
  let mappedCode = code;
  if (status === 401 || lower.includes('unauthorized') || lower.includes('invalid token')) {
    mappedStatus = 401;
    mappedCode = 'session_expired';
  } else if (status === 429 || lower.includes('rate limit') || lower.includes('quota') || lower.includes('credit') || lower.includes('capacity')) {
    mappedStatus = 429;
    mappedCode = code || 'rate_limit_exceeded';
  } else if (lower.includes('context') || lower.includes('too long') || lower.includes('maximum context')) {
    mappedStatus = 400;
    mappedCode = 'context_length_exceeded';
  } else if (status >= 500) {
    mappedStatus = status === 504 ? 504 : 502;
    mappedCode = 'upstream_error';
  }
  return new ApiError(mappedStatus, mappedCode, message, { retryAfter, upstream: true });
}

export function mergeSystemText(messages) {
  const out = [];
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) {
      out.push(msg);
      continue;
    }
    const text = msg.content
      .filter((b) => b && (b.type === 'text' || b.type === 'input_text'))
      .map((b) => b.text ?? '')
      .join('\n');
    out.push({ ...msg, content: text });
  }
  return out;
}

export function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj?.[k] !== undefined) out[k] = obj[k];
  return out;
}

export function stripUnknown(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  return structuredClone(obj);
}

export function sseLine(event, data) {
  return event ? `event: ${event}\ndata: ${JSON.stringify(data)}\n\n` : `data: ${JSON.stringify(data)}\n\n`;
}

export const keepAlive = ': keep-alive\n\n';

export function formatBackAt(ms) {
  if (!ms) return null;
  return new Date(ms).toISOString();
}

export function normalizeModelId(id) {
  return String(id || '').trim();
}
