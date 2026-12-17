'use strict';
// Small helpers for calling the model APIs: friendly errors and a
// server-sent-events reader for streaming responses.

async function errorFromResponse(res, who) {
  let detail = '';
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body);
      detail = (j.error && (j.error.message || j.error.type)) || j.message || body;
    } catch { detail = body; }
  } catch { /* no body */ }
  const hints = {
    401: 'The API key was rejected. Check it in Settings.',
    403: 'This key is not allowed to use that model.',
    404: 'That model name was not found. Pick another in Settings.',
    429: 'Rate limit or credit limit reached. Wait a moment or check your billing.',
    529: 'The service is overloaded right now. Try again shortly.',
  };
  const hint = hints[res.status] ? ` ${hints[res.status]}` : '';
  const err = new Error(`${who} error ${res.status}: ${String(detail).slice(0, 400)}${hint}`);
  err.status = res.status;
  return err;
}

/** Read an SSE stream, calling onEvent({event, data}) with parsed JSON data. */
async function readSSE(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
      let event = 'message';
      const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (!dataLines.length) continue;
      const raw = dataLines.join('\n');
      if (raw === '[DONE]') continue;
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      onEvent({ event, data });
    }
  }
}

module.exports = { errorFromResponse, readSSE };
