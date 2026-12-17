'use strict';
// GPT through the OpenAI Responses API (streaming).

const { errorFromResponse, readSSE } = require('./http');

const BASE = process.env.DUET_OPENAI_BASE || 'https://api.openai.com';

const SKIP = /(audio|realtime|transcribe|tts|image|embedding|moderation|dall-e|whisper|instruct|search-preview|computer-use|davinci|babbage)/i;

async function listModels(key) {
  const res = await fetch(`${BASE}/v1/models`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw await errorFromResponse(res, 'OpenAI');
  const j = await res.json();
  return (j.data || [])
    .filter((m) => /^(gpt-|o\d|chatgpt-|codex)/i.test(m.id) && !SKIP.test(m.id))
    .sort((a, b) => (b.created || 0) - (a.created || 0))
    .map((m) => ({ id: m.id, label: m.id }));
}

function isReasoningModel(model) {
  return /^(o\d|gpt-5|codex)/i.test(model || '');
}

async function chat({ key, model, system, messages, maxTokens = 4000, reasoning = 'medium', onDelta, signal }) {
  const body = {
    model,
    instructions: system,
    input: messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true,
    store: false,
  };
  if (isReasoningModel(model)) {
    body.reasoning = { effort: reasoning };
    // Reasoning tokens count against the limit, so leave generous headroom.
    body.max_output_tokens = Math.max(maxTokens * 4, 16000);
  } else {
    body.max_output_tokens = maxTokens;
  }

  let res = await fetch(`${BASE}/v1/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  // Some models reject the reasoning setting; retry once without it.
  if (res.status === 400 && body.reasoning) {
    const err = await errorFromResponse(res, 'OpenAI');
    if (/reasoning/i.test(err.message)) {
      delete body.reasoning;
      res = await fetch(`${BASE}/v1/responses`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } else {
      throw err;
    }
  }
  if (!res.ok) throw await errorFromResponse(res, 'OpenAI');

  let text = '';
  const usage = { input: 0, output: 0 };
  let truncated = false;
  await readSSE(res, ({ data }) => {
    switch (data.type) {
      case 'response.output_text.delta':
        text += data.delta || '';
        if (onDelta && data.delta) onDelta(data.delta);
        break;
      case 'response.completed':
      case 'response.incomplete': {
        const u = data.response && data.response.usage;
        if (u) { usage.input = u.input_tokens || 0; usage.output = u.output_tokens || 0; }
        if (data.type === 'response.incomplete') truncated = true;
        break;
      }
      case 'response.failed':
        throw new Error(`OpenAI error: ${(data.response && data.response.error && data.response.error.message) || 'request failed'}`);
      case 'error':
        throw new Error(`OpenAI error: ${data.message || (data.error && data.error.message) || 'unknown'}`);
      default:
    }
  });
  return { text, usage, truncated };
}

module.exports = { listModels, chat, isReasoningModel };
