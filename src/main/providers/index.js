'use strict';
// Chooses how each side talks for chat: the direct API (fewest tokens) or the
// installed CLI (uses your subscription, no API key needed).

const store = require('../store');
const anthropic = require('./anthropicApi');
const openai = require('./openaiApi');
const { runAgent } = require('../agents/cliAgents');
const usage = require('../usage');
const { redact } = require('../secrets');

const KEY_NAME = { claude: 'anthropic', gpt: 'openai' };
const DISPLAY = { claude: 'Claude', gpt: 'GPT' };

function route(side, settings = store.getSettings()) {
  const cfg = settings[side];
  const key = store.getKey(KEY_NAME[side]);
  let via = cfg.chatVia;
  if (via === 'auto') via = key ? 'api' : 'cli';
  const model = via === 'api' ? cfg.apiModel : (cfg.cliModel || '');
  return { via, key, cfg, model };
}

function label(side, settings) {
  const r = route(side, settings);
  const m = r.model || (side === 'claude' ? 'Claude Code default' : 'Codex default');
  return { side, name: DISPLAY[side], via: r.via, model: m };
}

function flatten(messages) {
  if (messages.length === 1) return messages[0].content;
  return messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`).join('\n\n---\n\n');
}

/**
 * Send one chat request for a side.
 * @returns {Promise<{text:string, usage:{input:number,output:number}, cost:number, via:string, model:string}>}
 */
/** Hide secrets in everything that leaves the PC (when the guard is on). */
function guardMessages(settings, system, messages) {
  if (!settings.guard || !settings.guard.redact) return { system, messages, found: [] };
  const known = [store.getKey('anthropic'), store.getKey('openai')].filter(Boolean);
  const found = [];
  const clean = (t) => { const r = redact(t, known); found.push(...r.found); return r.text; };
  return { system: clean(system), messages: messages.map((m) => ({ ...m, content: clean(m.content) })), found };
}

async function chat(side, { system: rawSystem, messages: rawMessages, maxTokens, onDelta, signal, track }) {
  const settings = store.getSettings();
  const r = route(side, settings);
  const { system, messages } = guardMessages(settings, rawSystem, rawMessages);
  const out = await chatRouted(side, r, { system, messages, maxTokens, onDelta, signal });
  usage.record({
    side,
    kind: (track && track.kind) || 'chat',
    itemId: track && track.itemId,
    via: out.via === 'api' ? 'api' : (r.cfg.codingAuth === 'apikey' ? 'apikey' : 'plan'),
    model: out.model,
    input: out.usage.input,
    output: out.usage.output,
    cost: out.cost,
  });
  return out;
}

async function chatRouted(side, r, { system, messages, maxTokens, onDelta, signal }) {
  if (r.via === 'api') {
    if (!r.key) throw new Error(`${DISPLAY[side]} is set to use an API key, but none is saved. Add one in Settings.`);
    if (!r.model) throw new Error(`Choose a ${DISPLAY[side]} model in Settings.`);
    const fn = side === 'claude' ? anthropic.chat : openai.chat;
    const out = await fn({ key: r.key, model: r.model, system, messages, maxTokens, onDelta, signal, reasoning: r.cfg.reasoning });
    return { ...out, cost: 0, via: 'api', model: r.model };
  }
  const res = await runAgent(side, {
    cfg: r.cfg,
    apiKey: r.cfg.codingAuth === 'apikey' ? r.key : '',
    prompt: flatten(messages),
    system,
    replaceSystem: true,
    access: 'none',
    ephemeral: true,
    model: r.model,
    signal,
    timeoutMs: 15 * 60 * 1000,
    onEvent: (e) => {
      if (!onDelta) return;
      if (e.kind === 'delta') onDelta(e.text);
      else if (e.kind === 'text' && side === 'gpt') onDelta(e.text);
    },
  });
  if (!res.ok) throw new Error(res.aborted ? 'Stopped' : res.error);
  return { text: res.text, usage: res.usage || { input: 0, output: 0 }, cost: res.cost || 0, via: 'cli', model: r.model || 'default' };
}

async function listModels(side) {
  const key = store.getKey(KEY_NAME[side]);
  if (!key) return { ok: false, models: [], message: 'Add an API key to load the model list.' };
  try {
    const models = side === 'claude' ? await anthropic.listModels(key) : await openai.listModels(key);
    return { ok: true, models };
  } catch (e) {
    return { ok: false, models: [], message: e.message };
  }
}

module.exports = { guardMessages, chat, route, label, listModels, KEY_NAME, DISPLAY };
