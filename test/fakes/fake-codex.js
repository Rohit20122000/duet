#!/usr/bin/env node
// Stand-in for `codex exec --json`.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('codex-cli 0.0.0-fake'); process.exit(0); }
const ri = args.indexOf('resume');
const tid = ri >= 0 ? args[ri + 1] : crypto.randomUUID();
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const stateDir = process.env.FAKE_STATE || '/tmp/fake-state';
fs.mkdirSync(stateDir, { recursive: true });
const counter = (name) => {
  const f = path.join(stateDir, name);
  const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1;
  fs.writeFileSync(f, String(n));
  return n;
};

let prompt = '';
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  out({ type: 'thread.started', thread_id: tid });
  out({ type: 'turn.started' });
  if (process.env.FAKE_CODEX_FAIL) {
    out({ type: 'error', message: 'unexpected status 401 Unauthorized' });
    out({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } });
    process.exit(1);
  }
  let text;
  if (/disagree on anything that matters/.test(prompt)) {
    text = process.env.FAKE_DISAGREE
      ? '```json\n{"agreement": 40, "disputes": [{"point": "Months required", "a": "12", "b": "so far"}]}\n```'
      : 'Both say 4.\n```json\n{"agreement": 95, "confidence": "high", "agreed": ["4"], "disputes": []}\n```';
  } else if (/KEEP or CONCEDE/.test(prompt)) {
    text = '1. CONCEDE: they are right.';
  } else if (/Answer A:/.test(prompt)) {
    text = 'Final from GPT judge: 4\n```json\n{"agreement": 80, "confidence": "medium", "agreed": [], "disagreements": []}\n```';
  } else if (/Another expert's answer/.test(prompt)) {
    text = 'VERDICT: AGREE\n## Critique\n- ok\n## Improved answer\nThe answer is 4 (GPT, improved).';
  } else if (/List the concrete problems in this draft/.test(prompt)) {
    text = '1. Add an example.';
  } else if (/builder's plan/.test(prompt)) {
    text = counter('planreview') === 1 ? 'VERDICT: CHANGES\n1. Add a test step.' : 'VERDICT: APPROVE';
  } else if (/All changes since the task started|uncommitted changes|Changes since your last review/.test(prompt)) {
    out({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'cat hello.js', status: 'in_progress' } });
    out({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'cat hello.js', aggregated_output: 'console.log("hello")', exit_code: 0, status: 'completed' } });
    text = counter('codereview') === 1 && !/uncommitted/.test(prompt) ? 'VERDICT: CHANGES\n1. medium: hello.js: add a comment.' : 'VERDICT: APPROVE\n1. low: looks good.';
  } else {
    text = 'GPT answer: 4.';
  }
  if (process.env.FAKE_RICH) text = require('./rich')('gpt', prompt, text);
  const finish = () => {
    out({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'thinking...' } });
    out({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text } });
    out({ type: 'turn.completed', usage: { input_tokens: 200, cached_input_tokens: 100, output_tokens: 30 } });
  };
  const delay = Number(process.env.FAKE_DELAY || 0);
  if (delay) setTimeout(finish, delay * 25); else finish();
});
