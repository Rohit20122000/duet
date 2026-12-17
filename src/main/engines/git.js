'use strict';
// Git safety net for the coding loop.
// A checkpoint is a snapshot commit of the whole working folder (tracked and
// new files, respecting .gitignore) built with a temporary index, so it never
// touches the user's branch, staging area or history. Undo restores the
// folder to that snapshot.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, which, buildEnv } = require('../proc');

function gitBin() { return which('git'); }

async function git(cwd, args, extraEnv = {}, input) {
  const bin = gitBin();
  if (!bin) throw new Error('Git is not installed. Install it from https://git-scm.com/download/win and restart Duet.');
  const r = await run(bin, args, { cwd, env: buildEnv({ GIT_TERMINAL_PROMPT: '0', ...extraEnv }), input, timeoutMs: 120000 });
  if (r.code !== 0) {
    const e = new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
    e.result = r;
    throw e;
  }
  return r.stdout;
}

async function isRepo(cwd) {
  try { return (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'; } catch { return false; }
}

async function repoRoot(cwd) {
  return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
}

async function ensureRepo(cwd, allowInit) {
  if (await isRepo(cwd)) return { created: false };
  if (!allowInit) throw new Error('This folder is not a git repository. Turn on "Create a git repo if needed" in Settings, or run  git init  in it.');
  await git(cwd, ['init', '-q']);
  return { created: true };
}

async function headSha(cwd) {
  try { return (await git(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])).trim(); } catch { return ''; }
}

const IDENT = {
  GIT_AUTHOR_NAME: 'Duet', GIT_AUTHOR_EMAIL: 'duet@localhost',
  GIT_COMMITTER_NAME: 'Duet', GIT_COMMITTER_EMAIL: 'duet@localhost',
};

/** Snapshot the working folder into a tree (and commit) without touching the real index. */
async function snapshot(cwd, message = 'Duet checkpoint') {
  const root = await repoRoot(cwd);
  const idx = path.join(os.tmpdir(), `duet-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const env = { GIT_INDEX_FILE: idx };
  try {
    const head = await headSha(root);
    if (head) await git(root, ['read-tree', head], env);
    await git(root, ['add', '-A', '--', '.'], env);
    const tree = (await git(root, ['write-tree'], env)).trim();
    const args = ['commit-tree', tree, '-m', message];
    if (head) args.splice(2, 0, '-p', head);
    const commit = (await git(root, args, IDENT)).trim();
    return { root, tree, commit, head };
  } finally {
    try { fs.unlinkSync(idx); } catch { /* ignore */ }
  }
}

/** Save a checkpoint and keep a ref to it so git never garbage-collects it. */
async function checkpoint(cwd, taskId) {
  const snap = await snapshot(cwd, `Duet checkpoint before task ${taskId}`);
  await git(snap.root, ['update-ref', `refs/duet/checkpoints/${taskId}`, snap.commit]);
  return snap;
}

/** Diff between a checkpoint and the folder as it is now (new files included). */
async function diffSince(cwd, checkpointTree) {
  const now = await snapshot(cwd, 'Duet current state');
  const patch = await git(now.root, ['diff', '--no-color', '-M', checkpointTree, now.tree]);
  const stat = await git(now.root, ['diff', '--no-color', '--numstat', '-M', checkpointTree, now.tree]);
  const files = stat.trim().split('\n').filter(Boolean).map((l) => {
    const [add, del, ...rest] = l.split('\t');
    return { path: rest.join('\t'), add: add === '-' ? 0 : Number(add), del: del === '-' ? 0 : Number(del) };
  });
  return { patch, files, tree: now.tree };
}

/** Diff of uncommitted work against HEAD (for "Review my changes"). */
async function diffWorking(cwd) {
  const head = await headSha(cwd);
  if (!head) {
    const snap = await snapshot(cwd);
    const empty = (await git(snap.root, ['hash-object', '-t', 'tree', '--stdin'], {}, '')).trim();
    return diffSince(cwd, empty);
  }
  const headTree = (await git(cwd, ['rev-parse', `${head}^{tree}`])).trim();
  return diffSince(cwd, headTree);
}

/** Put every file back exactly as it was at the checkpoint. */
async function restore(cwd, checkpointCommit) {
  const root = await repoRoot(cwd);
  const keep = new Set((await git(root, ['ls-tree', '-r', '--name-only', '-z', checkpointCommit])).split('\0').filter(Boolean));
  const present = (await git(root, ['ls-files', '-co', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  for (const f of present) {
    if (!keep.has(f)) { try { fs.unlinkSync(path.join(root, f)); } catch { /* already gone */ } }
  }
  if (keep.size) await git(root, ['restore', `--source=${checkpointCommit}`, '--worktree', '--', '.']);
  return { removed: present.filter((f) => !keep.has(f)).length };
}

/** Commit everything in the folder with a message (when the user chooses "Keep and commit"). */
async function commitAll(cwd, message) {
  await git(cwd, ['add', '-A']);
  const env = {};
  try { await git(cwd, ['config', 'user.email']); } catch { Object.assign(env, IDENT); }
  await git(cwd, ['commit', '-q', '-m', message], env);
  return (await headSha(cwd));
}

async function dropCheckpoint(cwd, taskId) {
  try { await git(cwd, ['update-ref', '-d', `refs/duet/checkpoints/${taskId}`]); } catch { /* fine */ }
}

module.exports = { gitBin, isRepo, ensureRepo, checkpoint, diffSince, diffWorking, restore, commitAll, dropCheckpoint, headSha };
