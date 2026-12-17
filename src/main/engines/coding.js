'use strict';
// The coding loop: plan → plan check → you approve → checkpoint → build →
// tests → cross review → fix (repeat) → you keep, commit or undo.
// The builder and reviewer each keep one CLI session that is resumed at every
// step, so neither has to re-read the project from scratch (saves tokens).

const fs = require('fs');
const path = require('path');
const store = require('../store');
const git = require('./git');
const { runShell } = require('../proc');
const cli = require('../agents/cliAgents');
const usage = require('../usage');
const secrets = require('../secrets');

const NAME = { claude: 'Claude', gpt: 'GPT' };
const other = (s) => (s === 'claude' ? 'gpt' : 'claude');
const KEY = { claude: 'anthropic', gpt: 'openai' };
const MAX_LOG = 4000;
const MAX_DIFF_PROMPT = 80000;

// ------------------------------------------------------------------ prompts
const SYS_BUILDER = [
  'You are the lead engineer in a two-agent team. A reviewer from a different AI company checks your plans and your code.',
  'You plan and build. Work directly in the project folder. Never run git commit, git push or git reset: the app takes its own checkpoints.',
  'Keep replies short and factual.',
].join(' ');

const SYS_REVIEWER = [
  'You are the reviewer in a two-agent team. Another AI plans and writes the code; you catch problems before the user sees them.',
  'Be concrete, skip praise, and only raise real problems. You never edit files.',
].join(' ');

function planPrompt(request) {
  return `Task from the user:\n<<<\n${request}\n>>>\n\n`
    + 'Look at the project as needed, then write an implementation plan. Do not change any files yet.\n\n'
    + 'Write the plan in Markdown with these sections:\n'
    + '## Goal\n## Approach\n(key design decisions and tech choices)\n## Steps\n(numbered and concrete: which files to create or change, and what goes in them)\n'
    + '## Risks and edge cases\n## How to test it\n\n'
    + 'Be specific to this project. If the folder is empty, plan the project from scratch, including its structure. Reply with the plan only.';
}

function planReviewPrompt(request, plan) {
  return `The user's task:\n<<<\n${request}\n>>>\n\nThe builder's plan:\n<<<\n${plan}\n>>>\n\n`
    + 'Check the plan, reading project files where useful. Reply in this format:\n'
    + 'First line exactly `VERDICT: APPROVE` (the plan is sound; small notes allowed) or `VERDICT: CHANGES` (something important is wrong or missing).\n'
    + 'Then a short numbered list of issues, most important first, each saying what to change.';
}

function planRevisePrompt(feedback, fromUser) {
  return (fromUser ? `The user wants these changes to the plan:\n<<<\n${feedback}\n>>>\n\n` : `The reviewer's feedback on your plan:\n<<<\n${feedback}\n>>>\n\n`)
    + (fromUser ? 'Revise the plan accordingly.' : 'Revise the plan. Accept the valid points. If you disagree with a point, keep your approach and explain why in one line under a final "## Notes on review" section.')
    + ' Reply with the full revised plan in the same format, and nothing else.';
}

function buildPrompt(plan, allowCommands) {
  return `The user approved this plan:\n<<<\n${plan}\n>>>\n\nImplement it now by creating and editing the files directly. `
    + (allowCommands
      ? 'You may run commands to install dependencies, build and test. '
      : 'Do not run shell commands: only read and edit files. ')
    + 'Do not commit to git. When you are done, reply with a short summary: what you built, which files changed, how to run it, and anything left undone.';
}

function codeReviewPrompt(request, plan, diff, tests) {
  let p = `The user's task:\n<<<\n${request}\n>>>\n\n`;
  if (plan) p += `The approved plan:\n<<<\n${plan.slice(0, 12000)}\n>>>\n\n`;
  p += `Changed files:\n${diff.files.map((f) => `- ${f.path} (+${f.add} −${f.del})`).join('\n') || '(none)'}\n\n`;
  const patch = diff.patch.length > MAX_DIFF_PROMPT
    ? `${diff.patch.slice(0, MAX_DIFF_PROMPT)}\n\n[Diff cut short here. Read the changed files directly for the rest.]`
    : diff.patch;
  p += `All changes since the task started:\n\`\`\`diff\n${patch || '(no changes)'}\n\`\`\`\n\n`;
  if (tests) p += `Test command \`${tests.cmd}\` ${tests.ok ? 'passed' : `FAILED (exit ${tests.code})`}. Last output:\n\`\`\`\n${tests.output.slice(-4000)}\n\`\`\`\n\n`;
  p += 'Review the changes against the task and the plan. Look for bugs, missing pieces, code that will not run, security problems and broken edge cases. Read files for context if needed.\n'
    + 'Reply in this format:\nFirst line exactly `VERDICT: APPROVE` or `VERDICT: CHANGES`.\n'
    + 'Then a numbered list of issues, each with severity (high, medium or low), the file, and the fix. '
    + 'Use APPROVE when only low-severity issues remain.';
  return p;
}

function incrementalReviewPrompt(fullDiff, incDiff, tests) {
  let p = `The builder has made fixes since your last review.\n\nAll files changed in this task so far:\n${fullDiff.files.map((f) => `- ${f.path} (+${f.add} −${f.del})`).join('\n')}\n\n`;
  p += `Changes since your last review:\n\`\`\`diff\n${incDiff.patch.slice(0, MAX_DIFF_PROMPT) || '(no changes)'}\n\`\`\`\n\n`;
  if (tests) p += `Test command \`${tests.cmd}\` ${tests.ok ? 'passed' : `FAILED (exit ${tests.code})`}. Last output:\n\`\`\`\n${tests.output.slice(-3000)}\n\`\`\`\n\n`;
  p += 'Check whether your earlier points are fixed and whether the fixes broke anything. Read files if you need more context.\n'
    + 'Reply in this format:\nFirst line exactly `VERDICT: APPROVE` or `VERDICT: CHANGES`.\n'
    + 'Then a numbered list of the issues still open, each with severity (high, medium or low), the file, and the fix. Use APPROVE when only low-severity issues remain.';
  return p;
}

function fixPrompt(round, review, tests) {
  let p = `Round ${round} feedback.\n\n`;
  if (review && review.verdict === 'CHANGES') p += `The reviewer found these problems:\n<<<\n${review.text}\n>>>\n\n`;
  if (tests && !tests.ok) p += `The test command \`${tests.cmd}\` failed (exit ${tests.code}). Last output:\n\`\`\`\n${tests.output.slice(-4000)}\n\`\`\`\n\n`;
  p += 'Fix these problems. If you disagree with a review point, leave that code as it is and say why in one line. '
    + 'Reply with a short summary of what you changed.';
  return p;
}

function morePrompt(text) {
  return `The user wants more changes:\n<<<\n${text}\n>>>\n\nMake them now, then reply with a short summary of what you changed.`;
}

function selfReviewPrompt(diff) {
  return codeReviewPrompt('Review the uncommitted changes in this project.', '', diff, null);
}

function parseVerdict(text) {
  const m = String(text || '').match(/VERDICT:\s*\**\s*(APPROVE|CHANGES)/i);
  return m ? m[1].toUpperCase() : 'UNKNOWN';
}

function detectTestCmd(cwd) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    const t = pkg.scripts && pkg.scripts.test;
    if (t && !/no test specified/i.test(t)) return 'npm test';
  } catch { /* no package.json */ }
  const exists = (p) => fs.existsSync(path.join(cwd, p));
  if (exists('pytest.ini') || exists('pyproject.toml') || exists('tests')) {
    if (exists('pyproject.toml') || exists('pytest.ini') || exists('requirements.txt')) return 'python -m pytest -q';
  }
  if (exists('Cargo.toml')) return 'cargo test';
  if (exists('go.mod')) return 'go test ./...';
  if (exists('pubspec.yaml')) return 'flutter test';
  if (exists('gradlew.bat') || exists('gradlew')) return process.platform === 'win32' ? 'gradlew.bat test' : './gradlew test';
  return '';
}

// ------------------------------------------------------------------ task runner
class CodingTask {
  constructor(state, emit) {
    this.s = state;
    this.emit = emit; // (type, payload)
    this.ctrl = null;
    this.busy = false;
  }

  static create(opts, emit) {
    const settings = store.getSettings();
    const builder = opts.builder || settings.coding.builder;
    const id = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const state = {
      id,
      kind: 'task',
      mode: opts.mode === 'review' ? 'review' : 'build',
      title: (opts.request || 'Review my changes').split('\n')[0].slice(0, 80),
      cwd: opts.cwd,
      request: opts.request || '',
      builder,
      reviewer: other(builder),
      opts: {
        maxRounds: Math.max(1, Math.min(6, Number(opts.maxRounds || settings.coding.maxRounds) || 3)),
        planReviewRounds: Math.max(0, Math.min(3, Number(opts.planReviewRounds ?? settings.coding.planReviewRounds) || 0)),
        allowCommands: opts.allowCommands ?? settings.coding.allowCommands,
        testCmd: (opts.testCmd ?? '').trim() || settings.coding.testCmd || detectTestCmd(opts.cwd),
        autoGitInit: settings.coding.autoGitInit,
      },
      status: 'starting',
      plan: '',
      planVerdict: '',
      planNotes: [],
      sessions: { claude: '', gpt: '' },
      checkpoint: null,
      rounds: [],
      reviews: null,
      diff: null,
      summary: '',
      usage: { claude: { input: 0, output: 0, cost: 0 }, gpt: { input: 0, output: 0, cost: 0 } },
      log: [],
      error: '',
      createdAt: Date.now(),
    };
    return new CodingTask(state, emit);
  }

  // ---------- plumbing
  save() {
    const copy = { ...this.s, log: this.s.log.slice(-MAX_LOG) };
    if (copy.diff && copy.diff.patch && copy.diff.patch.length > 300000) copy.diff = { ...copy.diff, patch: `${copy.diff.patch.slice(0, 300000)}\n[cut]` };
    store.saveItem(copy);
  }

  publicState() {
    return { ...this.s, log: undefined, logCount: this.s.log.length };
  }

  update(patch) {
    Object.assign(this.s, patch);
    this.save();
    this.emit('task:state', this.publicState());
  }

  log(entry) {
    const e = { t: Date.now(), ...entry };
    // Merge streaming text deltas into the previous entry so the log stays compact.
    const last = this.s.log[this.s.log.length - 1];
    if (e.kind === 'delta' && last && last.kind === 'delta' && last.side === e.side && last.step === e.step) {
      last.text += e.text;
    } else {
      this.s.log.push(e);
      if (this.s.log.length > MAX_LOG * 1.5) this.s.log = this.s.log.slice(-MAX_LOG);
    }
    this.emit('task:log', { id: this.s.id, entry: e });
  }

  async agent(side, step, access, prompt, { resume = true, contextOnRetry = '' } = {}) {
    const settings = store.getSettings();
    const cfg = settings[side];
    const apiKey = cfg.codingAuth === 'apikey' ? store.getKey(KEY[side]) : '';
    if (cfg.codingAuth === 'apikey' && !apiKey) {
      throw new Error(`${NAME[side]} is set to use an API key for coding, but none is saved. Add one in Settings, or switch it to "Sign-in".`);
    }
    const system = side === this.s.builder ? SYS_BUILDER : SYS_REVIEWER;
    this.log({ side, step, kind: 'start', text: STEP_LABEL[step] || step });

    // Secret guard: hide keys and passwords in what we send (diffs, test output, your request).
    if (settings.guard && settings.guard.redact) {
      const r = secrets.redact(prompt, [store.getKey('anthropic'), store.getKey('openai')].filter(Boolean));
      if (r.found.length) {
        prompt = r.text;
        this.log({ side, step, kind: 'status', text: `Secret guard hid ${r.found.map((f) => `${f.count} ${f.type}`).join(', ')} before sending.` });
      }
    }
    const exec = (resumeId, text) => cli.runAgent(side, {
      cfg,
      apiKey,
      cwd: this.s.cwd,
      prompt: text,
      system,
      access,
      protectFiles: !settings.guard || settings.guard.protectFiles !== false,
      allowCommands: this.s.opts.allowCommands,
      resumeId,
      model: cfg.cliModel,
      signal: this.ctrl.signal,
      onEvent: (ev) => this.log({ side, step, ...ev }),
    });

    let res = await exec(resume ? this.s.sessions[side] : '', prompt);
    // A session that cannot be resumed: start a fresh one with enough context.
    if (!res.ok && !res.aborted && resume && this.s.sessions[side] && /(session|resume|conversation|not found|no such)/i.test(res.error || '')) {
      this.log({ side, step, kind: 'status', text: 'Could not resume the earlier session, starting a fresh one.' });
      this.s.sessions[side] = '';
      res = await exec('', `${contextOnRetry}${prompt}`);
    }
    if (res.sessionId) this.s.sessions[side] = res.sessionId;
    const u = this.s.usage[side];
    if (res.usage) { u.input += res.usage.input || 0; u.output += res.usage.output || 0; }
    u.cost += res.cost || 0;
    if (res.usage) {
      usage.record({ side, kind: 'build', itemId: this.s.id, via: cfg.codingAuth === 'apikey' ? 'apikey' : 'plan', model: cfg.cliModel || 'default', input: res.usage.input, output: res.usage.output, cost: res.cost });
    }
    if (!res.ok) {
      if (res.aborted) throw Object.assign(new Error('Stopped'), { aborted: true });
      throw new Error(`${NAME[side]}: ${res.error}`);
    }
    this.log({ side, step, kind: 'end', text: res.text });
    return res.text;
  }

  contextPrefix() {
    let c = `Context: you are working on this task for the user:\n<<<\n${this.s.request}\n>>>\n\n`;
    if (this.s.plan) c += `The plan:\n<<<\n${this.s.plan}\n>>>\n\n`;
    return c;
  }

  async guard(fn) {
    if (this.busy) return;
    this.busy = true;
    this.ctrl = new AbortController();
    try {
      await fn();
    } catch (e) {
      if (e.aborted || (this.ctrl && this.ctrl.signal.aborted)) {
        this.log({ kind: 'status', text: 'Stopped.' });
        this.update({ status: this.s.checkpoint ? 'awaiting-final' : 'stopped', error: '' });
        if (this.s.checkpoint) await this.refreshDiff().catch(() => {});
      } else {
        this.log({ kind: 'error', text: e.message });
        this.update({ status: this.s.checkpoint ? 'awaiting-final' : 'failed', error: e.message });
        if (this.s.checkpoint) await this.refreshDiff().catch(() => {});
      }
    } finally {
      this.busy = false;
    }
  }

  stop() { if (this.ctrl) this.ctrl.abort(); }

  // ---------- stages
  start() {
    return this.guard(async () => {
      const cwd = this.s.cwd;
      if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error('Choose a project folder that exists.');
      if (!git.gitBin()) throw new Error('Git is not installed. Install it from https://git-scm.com/download/win and restart Duet. Duet uses git to undo changes safely.');
      const repo = await git.ensureRepo(cwd, this.s.opts.autoGitInit);
      if (repo.created) this.log({ kind: 'status', text: 'Created a git repository in this folder so changes can be undone.' });

      if (this.s.mode === 'review') return this.reviewOnly();

      // Plan
      this.update({ status: 'planning' });
      let plan = await this.agent(this.s.builder, 'plan', 'read', planPrompt(this.s.request), { resume: false });
      this.update({ plan });

      // Plan check by the other side
      for (let i = 0; i < this.s.opts.planReviewRounds; i++) {
        this.update({ status: 'plan-review' });
        const rv = await this.agent(this.s.reviewer, 'planReview', 'read', planReviewPrompt(this.s.request, plan), { resume: i > 0 });
        const verdict = parseVerdict(rv);
        this.s.planNotes.push({ round: i + 1, verdict, text: rv });
        this.update({ planVerdict: verdict, planNotes: this.s.planNotes });
        if (verdict !== 'CHANGES') break;
        this.update({ status: 'planning' });
        plan = await this.agent(this.s.builder, 'planRevise', 'read', planRevisePrompt(rv, false), { contextOnRetry: this.contextPrefix() });
        this.update({ plan });
      }
      this.update({ status: 'awaiting-plan' });
    });
  }

  revisePlan(feedback) {
    return this.guard(async () => {
      this.update({ status: 'planning' });
      const plan = await this.agent(this.s.builder, 'planRevise', 'read', planRevisePrompt(feedback, true), { contextOnRetry: this.contextPrefix() });
      this.update({ plan, status: 'awaiting-plan' });
    });
  }

  approvePlan(editedPlan) {
    return this.guard(async () => {
      if (typeof editedPlan === 'string' && editedPlan.trim()) this.s.plan = editedPlan.trim();
      this.update({ status: 'checkpoint' });
      const cp = await git.checkpoint(this.s.cwd, this.s.id);
      this.update({ checkpoint: { commit: cp.commit, tree: cp.tree } });
      this.log({ kind: 'status', text: 'Saved a checkpoint of your folder. You can undo everything at the end.' });

      this.update({ status: 'building' });
      const summary = await this.agent(this.s.builder, 'build', 'write', buildPrompt(this.s.plan, this.s.opts.allowCommands), { contextOnRetry: this.contextPrefix() });
      this.update({ summary });
      await this.qualityLoop(1, summary);
    });
  }

  moreChanges(text) {
    return this.guard(async () => {
      if (!this.s.checkpoint) throw new Error('Nothing has been built yet.');
      this.update({ status: 'building', error: '' });
      const summary = await this.agent(this.s.builder, 'more', 'write', morePrompt(text), { contextOnRetry: this.contextPrefix() });
      this.update({ summary });
      await this.qualityLoop(this.s.rounds.length + 1, summary, this.s.rounds.length + this.s.opts.maxRounds);
    });
  }

  async qualityLoop(startRound, summary, lastRound) {
    const maxRound = lastRound || this.s.opts.maxRounds;
    let round = startRound;
    for (;;) {
      const r = { n: round, summary, tests: null, review: null };
      this.s.rounds.push(r);

      if (this.s.opts.testCmd) {
        this.update({ status: 'testing', rounds: this.s.rounds });
        r.tests = await this.runTests();
      }

      const diff = await this.refreshDiff();

      // Failing tests go straight back to the builder: no point paying for a review yet.
      if (r.tests && !r.tests.ok && round < maxRound) {
        r.review = { verdict: 'SKIPPED', text: 'Review skipped this round: the tests failed, so the builder fixes them first.' };
        this.log({ kind: 'status', text: 'Tests failed, so the builder fixes them before the review (saves tokens).' });
        this.update({ status: 'fixing', rounds: this.s.rounds });
        summary = await this.agent(this.s.builder, 'fix', 'write', fixPrompt(round, null, r.tests), { contextOnRetry: this.contextPrefix() });
        round++;
        continue;
      }

      this.update({ status: 'reviewing', rounds: this.s.rounds });
      // After the first review the reviewer only gets what changed since it last looked.
      let reviewDiff = diff;
      let incremental = false;
      if (this.s.lastReviewedTree && this.s.sessions[this.s.reviewer]) {
        const inc = await git.diffSince(this.s.cwd, this.s.lastReviewedTree);
        if (inc.patch.length < diff.patch.length) { reviewDiff = inc; incremental = true; }
      }
      const reviewText = await this.agent(this.s.reviewer, 'review', 'read',
        incremental ? incrementalReviewPrompt(diff, reviewDiff, r.tests) : codeReviewPrompt(this.s.request, this.s.plan, diff, r.tests),
        { contextOnRetry: this.contextPrefix() });
      this.s.lastReviewedTree = diff.tree;
      r.review = { verdict: parseVerdict(reviewText), text: reviewText, incremental };
      this.update({ rounds: this.s.rounds });

      const testsOk = !r.tests || r.tests.ok;
      if (r.review.verdict !== 'CHANGES' && testsOk) {
        this.log({ kind: 'status', text: `${NAME[this.s.reviewer]} approved the changes${r.tests ? ' and the tests pass' : ''}.` });
        break;
      }
      if (round >= maxRound) {
        this.log({ kind: 'status', text: `Reached the limit of ${maxRound} rounds. Look at the open points before you keep the changes.` });
        break;
      }
      this.update({ status: 'fixing' });
      summary = await this.agent(this.s.builder, 'fix', 'write', fixPrompt(round, r.review, r.tests), { contextOnRetry: this.contextPrefix() });
      round++;
    }
    await this.refreshDiff();
    this.update({ status: 'awaiting-final' });
  }

  async runTests() {
    const cmd = this.s.opts.testCmd;
    this.log({ kind: 'test-start', text: cmd });
    const r = await runShell(cmd, {
      cwd: this.s.cwd,
      signal: this.ctrl.signal,
      timeoutMs: 10 * 60 * 1000,
      env: require('../proc').buildEnv({ CI: '1' }),
    });
    if (r.aborted) throw Object.assign(new Error('Stopped'), { aborted: true });
    const output = `${r.stdout}\n${r.stderr}`.trim().slice(-8000);
    const res = { cmd, ok: r.code === 0 && !r.timedOut, code: r.timedOut ? 'timeout' : r.code, output };
    this.log({ kind: 'test-end', ok: res.ok, text: output.slice(-3000) });
    return res;
  }

  async refreshDiff() {
    if (!this.s.checkpoint) return null;
    const d = await git.diffSince(this.s.cwd, this.s.checkpoint.tree);
    const secretHits = secrets.scanDiff(d.patch);
    this.update({ diff: { files: d.files, patch: d.patch }, secretHits });
    return d;
  }

  async reviewOnly() {
    this.update({ status: 'reviewing' });
    const diff = await git.diffWorking(this.s.cwd);
    this.update({ diff: { files: diff.files, patch: diff.patch } });
    if (!diff.files.length) {
      this.log({ kind: 'status', text: 'There are no uncommitted changes to review.' });
      this.update({ status: 'done', reviews: { claude: null, gpt: null } });
      return;
    }
    const prompt = selfReviewPrompt(diff);
    const results = await Promise.allSettled(['claude', 'gpt'].map((s) => this.agent(s, 'review', 'read', prompt, { resume: false })));
    const reviews = {};
    ['claude', 'gpt'].forEach((s, i) => {
      const r = results[i];
      reviews[s] = r.status === 'fulfilled'
        ? { verdict: parseVerdict(r.value), text: r.value }
        : { verdict: 'ERROR', text: r.reason && r.reason.message };
    });
    this.update({ status: 'done', reviews });
  }

  finish(action, commitMessage) {
    return this.guard(async () => {
      if (!this.s.checkpoint) throw new Error('Nothing to keep or undo.');
      if (action === 'undo') {
        const r = await git.restore(this.s.cwd, this.s.checkpoint.commit);
        this.log({ kind: 'status', text: `Undid all changes from this task${r.removed ? ` and removed ${r.removed} new file(s)` : ''}.` });
        this.update({ status: 'undone' });
      } else if (action === 'commit') {
        const msg = (commitMessage || this.s.title).trim();
        const sha = await git.commitAll(this.s.cwd, msg);
        this.log({ kind: 'status', text: `Committed as ${sha.slice(0, 8)}.` });
        this.update({ status: 'done', committed: sha });
      } else {
        this.log({ kind: 'status', text: 'Kept the changes in your folder (not committed).' });
        this.update({ status: 'done' });
      }
      await git.dropCheckpoint(this.s.cwd, this.s.id);
    });
  }
}

const STEP_LABEL = {
  plan: 'Planning',
  planReview: 'Checking the plan',
  planRevise: 'Revising the plan',
  build: 'Building',
  review: 'Reviewing the changes',
  fix: 'Fixing review points',
  more: 'Making your extra changes',
};

module.exports = { CodingTask, detectTestCmd, parseVerdict, STEP_LABEL };
