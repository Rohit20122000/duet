'use strict';
// Claude through the Anthropic Messages API (streaming).

const { errorFromResponse, readSSE } = require('./http');

const BASE = process.env.DUET_ANTHROPIC_BASE || 'https://api.anthropic.com';

function headers(key) {
  return { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
}

async function listModels(key) {
  const res = await fetch(`${BASE}/v1/models?limit=100`, { headers: headers(key) });
  if (!res.ok) throw await errorFromResponse(res, 'Anthropic');
  const j = await res.json();
  return (j.data || []).map((m) => ({ id: m.id, label: m.display_name || m.id }));
}

/**
 * @param {object} o
 * @param {string} o.key
 * @param {string} o.model
 * @param {string} o.system
 * @param {{role:string, content:string}[]} o.messages
 * @param {number} o.maxTokens
 * @param {(t:string)=>void} o.onDelta
 * @param {AbortSignal} o.signal
 */
async function chat({ key, model, system, messages, maxTokens = 4000, onDelta, signal }) {
  const res = await fetch(`${BASE}/v1/messages`, {
    method: 'POST',
    headers: headers(key),
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, stream: true }),
    signal,
  });
  if (!res.ok) throw await errorFromResponse(res, 'Anthropic');
  let text = '';
  const usage = { input: 0, output: 0 };
  let stopReason = '';
  await readSSE(res, ({ data }) => {
    switch (data.type) {
      case 'message_start': {
        const u = data.message && data.message.usage;
        if (u) usage.input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        break;
      }
      case 'content_block_delta':
        if (data.delta && data.delta.type === 'text_delta') {
          text += data.delta.text;
          if (onDelta) onDelta(data.delta.text);
        }
        break;
      case 'message_delta':
        if (data.usage && data.usage.output_tokens) usage.output = data.usage.output_tokens;
        if (data.delta && data.delta.stop_reason) stopReason = data.delta.stop_reason;
        break;
      case 'error':
        throw new Error(`Anthropic stream error: ${(data.error && data.error.message) || 'unknown'}`);
      default:
    }
  });
  return { text, usage, truncated: stopReason === 'max_tokens' };
}

module.exports = { listModels, chat };
