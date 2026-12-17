'use strict';
// Process helpers: find CLIs, run them with the prompt on stdin, stream their
// output line by line, and stop the whole process tree when cancelled.
// cross-spawn handles Windows .cmd shims (npm-installed claude/codex) and quoting.

const crossSpawnMod = require('cross-spawn');
const crossSpawn = typeof crossSpawnMod === 'function' ? crossSpawnMod : crossSpawnMod.spawn;
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const isWin = process.platform === 'win32';

/** Extra places CLIs are commonly installed that may be missing from PATH
 * when the app is launched from the Start menu or Explorer. */
function extraPathDirs() {
  const home = os.homedir();
  const dirs = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local')];
  if (isWin) {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'claude'));
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    }
    dirs.push('C:\\Program Files\\Git\\cmd');
  } else {
    dirs.push('/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.npm-global', 'bin'));
  }
  return dirs.filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

function buildEnv(overrides = {}, removeKeys = []) {
  const env = { ...process.env };
  const sep = isWin ? ';' : ':';
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const parts = (env[pathKey] || '').split(sep).filter(Boolean);
  for (const d of extraPathDirs()) if (!parts.includes(d)) parts.push(d);
  env[pathKey] = parts.join(sep);
  for (const k of removeKeys) delete env[k];
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined || v === null) delete env[k]; else env[k] = String(v);
  }
  // Keep CLI output free of colour codes so it parses cleanly.
  env.NO_COLOR = '1';
  env.FORCE_COLOR = '0';
  return env;
}

/** Locate an executable on PATH (plus the common extra folders). Returns a full path or null. */
function which(name) {
  if (!name) return null;
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : null;
  const env = buildEnv();
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const dirs = (env[pathKey] || '').split(isWin ? ';' : ':').filter(Boolean);
  const exts = isWin ? ['.exe', '.cmd', '.bat', '.com', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) return full;
      } catch { /* keep looking */ }
    }
  }
  return null;
}

/** Stop a child and everything it started. */
function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (isWin) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 3000);
    }
  } catch { /* already gone */ }
}

/**
 * Run a command, write `input` to stdin, and call onLine for each stdout line.
 * Resolves with { code, stdout, stderr, aborted, timedOut }.
 */
function run(cmd, args, opts = {}) {
  const { cwd, env, input, onLine, onStderr, signal, timeoutMs, shell = false } = opts;
  return new Promise((resolve) => {
    let child;
    const spawnOpts = {
      cwd: cwd || os.homedir(),
      env: env || buildEnv(),
      windowsHide: true,
      detached: !isWin, // own process group on posix so we can kill the tree
      shell,
    };
    try {
      child = shell ? spawn(cmd, args, spawnOpts) : crossSpawn(cmd, args, spawnOpts);
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err.message || err), aborted: false, timedOut: false, spawnError: true });
      return;
    }

    let stdout = '';
    let stderr = '';
    let buf = '';
    let aborted = false;
    let timedOut = false;
    let settled = false;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (buf.trim() && onLine) { try { onLine(buf); } catch { /* ignore */ } }
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr, aborted, timedOut });
    };

    const onAbort = () => { aborted = true; killTree(child); };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort);
    }
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs) : null;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 4_000_000) stdout = stdout.slice(-2_000_000);
      if (!onLine) return;
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (line.trim()) { try { onLine(line); } catch { /* a bad line must not kill the run */ } }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
      if (onStderr) onStderr(chunk);
    });
    child.on('error', (err) => { stderr += `\n${err.message}`; finish(-1); });
    child.on('close', (code) => finish(code === null ? -1 : code));

    if (child.stdin) {
      child.stdin.on('error', () => { /* process exited before reading stdin */ });
      if (input !== undefined && input !== null) child.stdin.write(input);
      child.stdin.end();
    }
  });
}

/** Run a user-supplied shell command (e.g. the project's test command). */
function runShell(command, opts = {}) {
  return run(command, [], { ...opts, shell: true });
}

module.exports = { run, runShell, which, buildEnv, killTree, isWin };
