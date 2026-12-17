'use strict';
// Engine tests with fake CLIs and a fake API server. Run: node test/run-tests.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { execSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-test-'));
process.env.DUET_DATA_DIR = path.join(tmp, 'data');
process.env.FAKE_STATE = path.join(tmp, 'state');

// ---- fake API server (Anthropic + OpenAI streaming)
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const sse = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (req.url.startsWith('/v1/models')) {
      res.setHeader('content-type', 'application/json');
      if (req.headers['x-api-key']) return res.end(JSON.stringify({ data: [{ id: 'claude-test-1', display_name: 'Claude Test' }] }));
      return res.end(JSON.stringify({ data: [{ id: 'gpt-test-1', created: 2 }, { id: 'whisper-1', created: 3 }, { id: 'tts-1', created: 1 }] }));
    }
    const j = JSON.parse(body || '{}');
    const prompt = JSON.stringify(j.messages || j.input);
    let text = 'API answer: 4';
    if (/Answer A:/.test(prompt)) text = 'Judge says 4\n```json\n{"agreement": 70, "confidence": "high", "agreed": ["4"], "disagreements": []}\n```';
    else if (/Another expert/.test(prompt)) text = 'VERDICT: DISAGREE\n## Critique\n- missing units\n## Improved answer\nImproved API answer: 4';
    if (req.headers['x-api-key'] === 'bad') { res.writeHead(401); return res.end('{"error":{"message":"invalid x-api-key"}}'); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url === '/v1/messages') {
      sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 11 } } });
      for (const p of text.match(/.{1,7}/gs)) sse('content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: p } });
      sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } });
      sse('message_stop', { type: 'message_stop' });
    } else {
      for (const p of text.match(/.{1,7}/gs)) sse('response.output_text.delta', { type: 'response.output_text.delta', delta: p });
      sse('response.completed', { type: 'response.completed', response: { usage: { input_tokens: 9, output_tokens: 4 } } });
    }
    res.end();
  });
});

async function main() {
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.DUET_ANTHROPIC_BASE = base;
  process.env.DUET_OPENAI_BASE = base;

  const store = require('../src/main/store');
  const providers = require('../src/main/providers');
  const { runDebate, parseReview, parseVerdict } = require('../src/main/engines/debate');
  const { CodingTask } = require('../src/main/engines/coding');
  const cli = require('../src/main/agents/cliAgents');

  const fakeClaude = path.join(__dirname, 'fakes', 'fake-claude.js');
  const fakeCodex = path.join(__dirname, 'fakes', 'fake-codex.js');
  fs.chmodSync(fakeClaude, 0o755);
  fs.chmodSync(fakeCodex, 0o755);
  store.saveSettings({ claude: { cliPath: fakeClaude, chatVia: 'cli' }, gpt: { cliPath: fakeCodex, chatVia: 'cli' } });

  let passed = 0;
  const ok = (name) => { passed++; console.log(`  ✓ ${name}`); };

  // ---- parsers
  const pr = parseReview('VERDICT: DISAGREE\n\n## Critique\n- x wrong\n\n## Improved answer\nBetter.');
  assert.strictEqual(pr.verdict, 'DISAGREE'); assert.strictEqual(pr.critique, '- x wrong'); assert.strictEqual(pr.improved, 'Better.');
  const pv = parseVerdict('Hello\n```json\n{"agreement":50}\n```');
  assert.strictEqual(pv.answer, 'Hello'); assert.strictEqual(pv.meta.agreement, 50);
  ok('review and verdict parsing');

  // ---- CLI check
  const chk = await cli.checkCli('claude', store.getSettings().claude);
  assert.ok(chk.ok && /Fake/.test(chk.version), JSON.stringify(chk));
  ok('CLI detection');

  // ---- debate over CLIs
  const events = [];
  const res = await runDebate({ question: 'What is 2+2?', mode: 'debate', rounds: 2, judge: 'claude', emit: (e) => events.push(e) });
  assert.ok(res.final && /4/.test(res.final), res.final);
  assert.strictEqual(res.meta.agreement, 90);
  assert.strictEqual(res.meta.disagreements.length, 1);
  assert.ok(events.some((e) => e.type === 'note' && /skipped/.test(e.text)), 'early stop when both agree');
  assert.ok(events.filter((e) => e.type === 'delta').length > 3, 'streams deltas');
  assert.ok(res.usage.claude.input > 0 && res.usage.gpt.output > 0);
  ok('debate via CLIs (answers, review, early stop, verdict)');

  const quick = await runDebate({ question: 'Hi', mode: 'quick', emit: () => {} });
  assert.strictEqual(quick.steps.length, 2); assert.strictEqual(quick.final, null);
  ok('quick compare');

  const critic = await runDebate({ question: 'Hi', mode: 'critic', judge: 'gpt', emit: () => {} });
  assert.strictEqual(critic.steps.length, 3); assert.ok(critic.final);
  ok('writer + critic');

  // ---- smart mode
  const smartAgree = await runDebate({ question: 'What is 2+2?', mode: 'smart', judge: 'claude', emit: () => {} });
  assert.strictEqual(smartAgree.steps.length, 3, 'agree path = 2 answers + 1 check');
  assert.ok(/Both say 4/.test(smartAgree.final), smartAgree.final);
  assert.strictEqual(smartAgree.meta.agreement, 95);
  ok('smart mode: they agree → 3 calls');
  process.env.FAKE_DISAGREE = '1';
  const smartDis = await runDebate({ question: 'What is 2+2?', mode: 'smart', judge: 'gpt', emit: () => {} });
  delete process.env.FAKE_DISAGREE;
  assert.deepStrictEqual(smartDis.steps.map((x) => x.kind), ['answer', 'answer', 'check', 'settle', 'settle', 'verdict']);
  assert.ok(/Final from GPT judge/.test(smartDis.final));
  ok('smart mode: they disagree → only contested points debated');

  // ---- secret guard on chat
  store.saveSettings({ guard: { redact: true } });
  const g = providers.guardMessages(store.getSettings(), 'sys', [{ role: 'user', content: `my key is ${['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123'].join('-')} ok` }]);
  assert.ok(!g.messages[0].content.includes('sk-ant-api03'), g.messages[0].content);
  ok('secret guard redacts chat messages');

  // ---- security lock
  const security = require('../src/main/security');
  assert.strictEqual(security.status().hasPasscode, false);
  assert.throws(() => security.setPasscode('', '123456'), /too easy/);
  security.setPasscode('', 'blue-river-42');
  assert.ok(security.lock('test').locked);
  assert.strictEqual(security.unlock('nope').ok, false);
  assert.strictEqual(security.unlock('blue-river-42').ok, true);
  for (let i = 0; i < 5; i++) security.unlock('wrong');
  security.lock('test');
  assert.ok(security.status().waitMs > 0, 'throttled after 5 wrong tries');
  assert.ok(/Wait/.test(security.unlock('blue-river-42').message), 'even right code waits while throttled');
  assert.throws(() => security.removePasscode('wrong'), /wrong/);
  const secFile = fs.readFileSync(path.join(process.env.DUET_DATA_DIR, 'security.json'), 'utf8');
  assert.ok(!secFile.includes('blue-river-42'), 'passcode never stored in plain text');
  ok('passcode lock, throttling, no plain-text storage');

  // ---- debate over APIs
  store.setKey('anthropic', 'test-key');
  store.setKey('openai', 'test-key');
  store.saveSettings({ claude: { chatVia: 'auto', apiModel: 'claude-test-1' }, gpt: { chatVia: 'auto', apiModel: 'gpt-test-1' } });
  assert.strictEqual(providers.route('claude').via, 'api');
  const apiRes = await runDebate({ question: 'API?', mode: 'debate', rounds: 1, judge: 'gpt', emit: () => {} });
  assert.ok(/Judge says 4/.test(apiRes.final), apiRes.final);
  assert.strictEqual(apiRes.meta.agreement, 70);
  assert.strictEqual(apiRes.usage.claude.input, 22);
  ok('debate via APIs (streaming SSE, usage)');

  const models = await providers.listModels('gpt');
  assert.deepStrictEqual(models.models.map((m) => m.id), ['gpt-test-1']);
  ok('model list filtering');

  store.setKey('anthropic', 'bad');
  const half = await runDebate({ question: 'x', mode: 'debate', judge: 'claude', emit: () => {} });
  assert.ok(/Only GPT answered/.test(half.note), half.note);
  assert.ok(half.steps[0].error && /401/.test(half.steps[0].error));
  ok('one side failing still gives an answer');
  store.setKey('anthropic', 'test-key');

  // ---- coding loop with a real git repo
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -e "process.exit(0)"' } }));
  fs.writeFileSync(path.join(proj, 'keep.txt'), 'original\n');

  const states = [];
  const logs = [];
  const emit = (type, p) => { if (type === 'task:state') states.push(p.status); else logs.push(p.entry); };
  const task = CodingTask.create({ cwd: proj, request: 'Make a hello script', planReviewRounds: 2 }, emit);
  await task.start();
  assert.strictEqual(task.s.status, 'awaiting-plan', task.s.error);
  assert.ok(/revised/.test(task.s.plan), 'plan was revised after reviewer asked for changes');
  assert.strictEqual(task.s.planNotes.length, 2);
  assert.strictEqual(task.s.opts.testCmd, 'npm test');
  ok('plan → plan check → revise → approve gate');

  fs.writeFileSync(path.join(proj, 'keep.txt'), 'user edit before build\n');
  await task.approvePlan();
  assert.strictEqual(task.s.status, 'awaiting-final', task.s.error);
  assert.strictEqual(task.s.rounds.length, 2, 'one fix round after CHANGES');
  assert.strictEqual(task.s.rounds[0].review.verdict, 'CHANGES');
  assert.strictEqual(task.s.rounds[1].review.verdict, 'APPROVE');
  assert.ok(task.s.rounds[0].tests.ok);
  assert.ok(task.s.diff.files.some((f) => f.path === 'hello.js'));
  assert.ok(/fixed/.test(fs.readFileSync(path.join(proj, 'hello.js'), 'utf8')));
  assert.ok(task.s.sessions.claude && task.s.sessions.gpt, 'sessions kept for resume');
  assert.ok(logs.some((l) => l.kind === 'cmd'), 'codex command events logged');
  ok('build → test → review → fix → approve');

  // undo restores exactly the checkpoint (including the user edit made before build)
  await task.finish('undo');
  assert.strictEqual(task.s.status, 'undone');
  assert.ok(!fs.existsSync(path.join(proj, 'hello.js')), 'new file removed');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'keep.txt'), 'utf8'), 'user edit before build\n');
  assert.strictEqual(execSync('git status --porcelain', { cwd: proj }).toString().includes('hello.js'), false);
  ok('undo restores the folder');

  // commit path
  const t2 = CodingTask.create({ cwd: proj, request: 'Again', planReviewRounds: 0, maxRounds: 1 }, emit);
  await t2.start();
  await t2.approvePlan('## Goal\nEdited by user');
  assert.strictEqual(t2.s.plan, '## Goal\nEdited by user');
  await t2.finish('commit', 'Add hello');
  assert.ok(/Add hello/.test(execSync('git log --oneline -1', { cwd: proj }).toString()));
  ok('edited plan + keep and commit');

  // review-only mode
  fs.writeFileSync(path.join(proj, 'hello.js'), 'console.log("changed")\n');
  const t3 = CodingTask.create({ cwd: proj, mode: 'review' }, emit);
  await t3.start();
  assert.strictEqual(t3.s.status, 'done', t3.s.error);
  assert.ok(t3.s.reviews.claude && t3.s.reviews.gpt);
  assert.strictEqual(t3.s.reviews.gpt.verdict, 'APPROVE');
  ok('review my changes (both models)');

  // auth failure message
  process.env.FAKE_CODEX_FAIL = '1';
  const t4 = CodingTask.create({ cwd: proj, request: 'x', builder: 'gpt' }, emit);
  await t4.start();
  delete process.env.FAKE_CODEX_FAIL;
  assert.strictEqual(t4.s.status, 'failed');
  assert.ok(/codex login/.test(t4.s.error), t4.s.error);
  ok('friendly sign-in error');

  // stop mid-run
  const t5 = CodingTask.create({ cwd: proj, request: 'x' }, emit);
  const p = t5.start();
  setTimeout(() => t5.stop(), 30);
  await p;
  assert.ok(['stopped', 'awaiting-plan'].includes(t5.s.status), t5.s.status);
  ok('stop');

  // failing tests skip the review and go straight to a fix
  fs.writeFileSync(path.join(proj, 'flag.txt'), '');
  const t6 = CodingTask.create({ cwd: proj, request: 'x', planReviewRounds: 0, maxRounds: 2, testCmd: 'node -e "process.exit(require(\'fs\').readFileSync(\'hello.js\',\'utf8\').includes(\'fixed\')?0:1)"' }, emit);
  await t6.start();
  await t6.approvePlan();
  assert.strictEqual(t6.s.rounds[0].review.verdict, 'SKIPPED', JSON.stringify(t6.s.rounds[0]));
  assert.ok(t6.s.rounds[1].tests.ok);
  ok('failing tests go back to the builder without a review');

  // secret written by the builder is flagged
  fs.writeFileSync(path.join(proj, 'config.py'), `API_KEY = "${['sk', 'proj', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab'].join('-')}"\n`);
  await t6.refreshDiff();
  assert.ok(t6.s.secretHits.some((h0) => h0.file === 'config.py'), JSON.stringify(t6.s.secretHits));
  ok('secrets in changed files are flagged');
  await t6.finish('undo');

  // usage
  const usage = require('../src/main/usage');
  const sum = usage.summary(30);
  assert.ok(sum.totals.claude.input > 0 && sum.totals.gpt.input > 0);
  assert.ok(sum.byKind.build.calls > 0 && sum.byKind.chat.calls > 0);
  assert.ok(sum.items.length > 0 && sum.byDay.length === 30);
  store.saveSettings({ prices: { claude: { in: '3', out: '15' } } });
  const apiRec = { side: 'claude', via: 'api', in: 1e6, out: 1e6 };
  assert.strictEqual(usage.estCost(apiRec, store.getSettings().prices), 18);
  assert.strictEqual(usage.estCost({ ...apiRec, via: 'plan' }, store.getSettings().prices), 0);
  ok('usage recorded and summarised');

  // history
  assert.ok(store.listItems().length >= 5);
  ok('history saved');

  console.log(`\n${passed} checks passed`);
  server.close();
}

main().catch((e) => { console.error(e); server.close(); process.exit(1); });
