#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`. Behaviour depends on the prompt.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('9.9.9 (Fake Claude Code)'); process.exit(0); }
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const sid = val('--resume') || crypto.randomUUID();
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const stateDir = process.env.FAKE_STATE || '/tmp/fake-state';
fs.mkdirSync(stateDir, { recursive: true });
const sysFile = val('--system-prompt-file') || val('--append-system-prompt-file');
const sys = sysFile ? fs.readFileSync(sysFile, 'utf8') : '';

let prompt = '';
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'fake-claude', cwd: process.cwd() });
  let text;
  if (process.env.FAKE_CLAUDE_FAIL) {
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', session_id: sid, total_cost_usd: 0, usage: {} });
    return;
  }
  if (/disagree on anything that matters/.test(prompt)) {
    text = process.env.FAKE_DISAGREE
      ? '```json\n{"agreement": 40, "disputes": [{"point": "Months required", "a": "12", "b": "so far"}]}\n```'
      : 'Both say 4, combined.\n```json\n{"agreement": 95, "confidence": "high", "agreed": ["4"], "disputes": []}\n```';
  } else if (/KEEP or CONCEDE/.test(prompt)) {
    text = '1. KEEP: because reasons.';
  } else if (/Answer A:/.test(prompt)) {
    text = 'The answer is **4**.\n\n```json\n{"agreement": 90, "confidence": "high", "agreed": ["2+2=4"], "disagreements": [{"point":"wording","a":"short","b":"long","resolution":"short is fine"}]}\n```';
  } else if (/Another expert's answer/.test(prompt)) {
    text = 'VERDICT: AGREE\n\n## Critique\n- The other answer is fine.\n\n## Improved answer\nThe answer is 4 (Claude, improved).';
  } else if (/List the concrete problems in this draft/.test(prompt)) {
    text = '1. Too short.';
  } else if (/write an implementation plan/.test(prompt)) {
    text = '## Goal\nMake hello.js\n## Steps\n1. Create hello.js';
  } else if (/Revise the plan|revised plan/i.test(prompt)) {
    text = '## Goal\nMake hello.js (revised)\n## Steps\n1. Create hello.js\n2. Add a test';
  } else if (/Implement it now/.test(prompt)) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'hello.js' } }] } });
    fs.writeFileSync(path.join(process.cwd(), 'hello.js'), 'console.log("hello")\n');
    text = 'Built hello.js.';
  } else if (/feedback\.|wants more changes/.test(prompt)) {
    fs.appendFileSync(path.join(process.cwd(), 'hello.js'), '// fixed\n');
    text = 'Fixed the review points.';
  } else if (/VERDICT: APPROVE/.test(prompt)) {
    text = 'VERDICT: APPROVE\n1. low: fine.';
  } else {
    text = `Claude answer: 2 + 2 = 4. ${sys ? '(sys ok)' : ''}`;
  }
  if (process.env.FAKE_RICH) text = require('./rich')('claude', prompt, text);
  const parts = text.match(/.{1,12}/gs);
  const delay = Number(process.env.FAKE_DELAY || 0);
  let i = 0;
  const tick = () => {
    if (i < parts.length) {
      out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: parts[i++] } } });
      return delay ? setTimeout(tick, delay) : tick();
    }
    out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, total_cost_usd: 0.0012, usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 } });
  };
  tick();
});
