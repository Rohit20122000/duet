'use strict';
// Drives the installed Claude Code (`claude -p`) and Codex (`codex exec`) CLIs.
// Both are run headless, the prompt goes in on stdin, and their JSON event
// streams are turned into one simple event shape the UI understands:
//   { kind: 'delta' | 'text' | 'tool' | 'cmd' | 'file' | 'thinking' | 'status' | 'warn', ... }

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, which, buildEnv } = require('../proc');

const SIDES = {
  claude: { bin: 'claude', name: 'Claude Code' },
  gpt: { bin: 'codex', name: 'Codex' },
};

function splitArgs(s) {
  // Split "extra arguments" typed in Settings, honouring simple quotes.
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s || ''))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function resolveBin(side, cfg) {
  const custom = (cfg && cfg.cliPath || '').trim();
  if (custom) return fs.existsSync(custom) ? custom : null;
  return which(SIDES[side].bin);
}

function installHint(side) {
  return side === 'claude'
    ? 'Install Claude Code: open PowerShell and run  irm https://claude.ai/install.ps1 | iex  then run  claude  once to sign in.'
    : 'Install Codex: run  npm install -g @openai/codex  then run  codex  once to sign in.';
}

async function checkCli(side, cfg) {
  const bin = resolveBin(side, cfg);
  if (!bin) return { ok: false, found: false, message: `${SIDES[side].name} not found. ${installHint(side)}` };
  const r = await run(bin, ['--version'], { timeoutMs: 20000 });
  const version = (r.stdout || r.stderr || '').trim().split('\n')[0];
  return { ok: r.code === 0, found: true, path: bin, version, message: r.code === 0 ? version : (r.stderr || 'Could not run it').slice(0, 300) };
}

function tmpFile(prefix, content) {
  const f = path.join(os.tmpdir(), `duet-${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
  fs.writeFileSync(f, content, 'utf8');
  return f;
}

function friendlyAuthError(side, text) {
  const t = String(text || '');
  if (side === 'claude' && /(not (signed|logged) in|invalid api key|authentication|\/login|401)/i.test(t)) {
    return 'Claude Code is not signed in. Open a terminal and run  claude  once to sign in, or switch Claude to "API key" in Settings.';
  }
  if (side === 'gpt' && /(401|unauthori[sz]ed|not logged in|codex login|api key)/i.test(t)) {
    return 'Codex is not signed in. Open a terminal and run  codex login , or switch GPT to "API key" in Settings.';
  }
  return null;
}

function summarizeInput(name, input) {
  if (!input || typeof input !== 'object') return '';
  return input.file_path || input.path || input.command || input.pattern || input.description || input.url || '';
}

// Guardrails for Claude Code (deny rules always win over allow rules).
const DANGEROUS_COMMANDS = [
  'Bash(git push *)', 'Bash(git reset --hard *)', 'Bash(git clean *)', 'Bash(git checkout -- *)',
  'Bash(rm -rf / *)', 'Bash(rm -rf ~ *)', 'Bash(rm -rf ~/ *)', 'Bash(shutdown *)', 'Bash(format *)',
  'Bash(curl * | sh)', 'Bash(curl * | bash)', 'Bash(wget * | sh)',
  'PowerShell(Remove-Item -Recurse C:\\*)', 'PowerShell(Format-Volume *)', 'PowerShell(Stop-Computer *)',
  'PowerShell(git push *)', 'PowerShell(git reset --hard *)',
];
const SECRET_FILE_RULES = [
  'Read(**/.env)', 'Read(**/.env.*)', 'Read(**/*.pem)', 'Read(**/*.key)', 'Read(**/id_rsa*)', 'Read(**/id_ed25519*)',
  'Read(~/.ssh/**)', 'Read(~/.aws/**)', 'Read(**/credentials.json)', 'Read(**/secrets/**)',
  'Edit(**/.env)', 'Edit(**/.env.*)', 'Write(**/.env)', 'Write(**/*.pem)', 'Write(**/*.key)',
  'Bash(cat *.env*)', 'Bash(type *.env*)', 'PowerShell(Get-Content *.env*)',
];

// ---------------------------------------------------------------- Claude Code
async function runClaude(o) {
  const { cfg, apiKey, cwd, prompt, system, replaceSystem, access, allowCommands, resumeId, model, onEvent, signal, timeoutMs } = o;
  const bin = resolveBin('claude', cfg);
  if (!bin) return { ok: false, error: `Claude Code not found. ${installHint('claude')}` };

  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--strict-mcp-config'];
  const files = [];
  if (system) {
    const f = tmpFile('sys', system);
    files.push(f);
    args.push(replaceSystem ? '--system-prompt-file' : '--append-system-prompt-file', f);
  }
  if (access === 'none') {
    args.push('--tools', '', '--no-session-persistence');
  } else {
    const allowed = ['Read', 'Glob', 'Grep', 'TodoWrite'];
    if (access === 'write') {
      allowed.push('Edit', 'Write', 'MultiEdit', 'NotebookEdit');
      if (allowCommands) allowed.push('Bash', 'PowerShell');
    }
    // dontAsk: anything not on the allowed list is refused instead of prompting.
    args.push('--permission-mode', 'dontAsk', '--allowedTools', allowed.join(','));
    const deny = [...DANGEROUS_COMMANDS, ...(o.protectFiles ? SECRET_FILE_RULES : [])];
    if (deny.length) args.push('--disallowedTools', ...deny);
  }
  if (resumeId) args.push('--resume', resumeId);
  const m = (model || '').trim();
  if (m) args.push('--model', m);
  args.push(...splitArgs(cfg && cfg.extraArgs));

  const useKey = !!apiKey;
  const env = buildEnv(useKey ? { ANTHROPIC_API_KEY: apiKey } : {}, useKey ? [] : ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);

  let sessionId = resumeId || '';
  let text = '';
  let streamed = false;
  let result = null;
  const emit = (e) => { if (onEvent) { try { onEvent(e); } catch { /* UI errors never stop the agent */ } } };

  const r = await run(bin, args, {
    cwd,
    env,
    input: prompt,
    signal,
    timeoutMs: timeoutMs || 30 * 60 * 1000,
    onLine: (line) => {
      let d;
      try { d = JSON.parse(line); } catch { return; }
      if (d.session_id && !sessionId) sessionId = d.session_id;
      switch (d.type) {
        case 'system':
          if (d.subtype === 'init') emit({ kind: 'status', text: `Started ${d.model || 'Claude'}` });
          break;
        case 'stream_event': {
          const ev = d.event || {};
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
            streamed = true;
            emit({ kind: 'delta', text: ev.delta.text });
          } else if (ev.type === 'message_stop' && streamed) {
            emit({ kind: 'delta', text: '\n\n' });
          }
          break;
        }
        case 'assistant': {
          const content = (d.message && d.message.content) || [];
          for (const b of content) {
            if (b.type === 'text' && b.text && !streamed) emit({ kind: 'text', text: b.text });
            if (b.type === 'tool_use') emit({ kind: 'tool', name: b.name, detail: summarizeInput(b.name, b.input) });
          }
          break;
        }
        case 'user': {
          const content = (d.message && d.message.content) || [];
          for (const b of Array.isArray(content) ? content : []) {
            if (b.type === 'tool_result' && b.is_error) {
              const msg = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
              emit({ kind: 'warn', text: msg.slice(0, 300) });
            }
          }
          break;
        }
        case 'result':
          result = d;
          break;
        default:
      }
    },
  });
  files.forEach((f) => { try { fs.unlinkSync(f); } catch { /* ignore */ } });

  if (r.aborted) return { ok: false, aborted: true, error: 'Stopped', sessionId };
  if (r.timedOut) return { ok: false, error: 'Timed out', sessionId };

  const u = (result && result.usage) || {};
  const usage = {
    input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
    output: u.output_tokens || 0,
  };
  if (result) {
    text = typeof result.result === 'string' ? result.result : '';
    if (result.is_error || (result.subtype && result.subtype !== 'success')) {
      const msg = text || result.subtype || 'Claude Code reported an error';
      return { ok: false, error: friendlyAuthError('claude', msg) || msg, sessionId, usage, cost: result.total_cost_usd || 0 };
    }
    return { ok: true, text, sessionId: result.session_id || sessionId, usage, cost: result.total_cost_usd || 0 };
  }
  const errText = (r.stderr || r.stdout || '').trim().slice(-800) || `Claude Code exited with code ${r.code}`;
  return { ok: false, error: friendlyAuthError('claude', errText) || errText, sessionId };
}

// ---------------------------------------------------------------- Codex
async function runCodex(o) {
  const { cfg, apiKey, cwd, prompt, system, access, resumeId, model, onEvent, signal, timeoutMs, ephemeral } = o;
  const bin = resolveBin('gpt', cfg);
  if (!bin) return { ok: false, error: `Codex not found. ${installHint('gpt')}` };

  let workDir = cwd;
  if (!workDir) {
    workDir = path.join(os.tmpdir(), 'duet-chat');
    fs.mkdirSync(workDir, { recursive: true });
  }
  const sandbox = access === 'write' ? 'workspace-write' : 'read-only';
  const args = ['exec', '--json', '--skip-git-repo-check', '--color', 'never', '-C', workDir, '-s', sandbox];
  if (ephemeral) args.push('--ephemeral');
  const m = (model || '').trim();
  if (m) args.push('-m', m);
  if (cfg && cfg.reasoning) args.push('-c', `model_reasoning_effort=${cfg.reasoning}`);
  args.push(...splitArgs(cfg && cfg.extraArgs));
  if (resumeId) args.push('resume', resumeId);
  args.push('-');

  const input = system ? `<instructions>\n${system}\n</instructions>\n\n${prompt}` : prompt;
  const useKey = !!apiKey;
  const env = buildEnv(useKey ? { CODEX_API_KEY: apiKey } : {}, useKey ? [] : ['CODEX_API_KEY']);

  let sessionId = resumeId || '';
  const messages = [];
  let usage = { input: 0, output: 0 };
  let failure = '';
  const emit = (e) => { if (onEvent) { try { onEvent(e); } catch { /* ignore */ } } };

  const r = await run(bin, args, {
    cwd: workDir,
    env,
    input,
    signal,
    timeoutMs: timeoutMs || 30 * 60 * 1000,
    onLine: (line) => {
      let d;
      try { d = JSON.parse(line); } catch { return; }
      switch (d.type) {
        case 'thread.started':
          sessionId = d.thread_id || sessionId;
          emit({ kind: 'status', text: 'Started Codex' });
          break;
        case 'item.started':
        case 'item.completed': {
          const it = d.item || {};
          const done = d.type === 'item.completed';
          if (it.type === 'agent_message' && done) {
            messages.push(it.text || '');
            emit({ kind: 'text', text: it.text || '' });
          } else if (it.type === 'reasoning' && done && it.text) {
            emit({ kind: 'thinking', text: it.text });
          } else if (it.type === 'command_execution') {
            emit({ kind: 'cmd', command: it.command, done, exitCode: it.exit_code, output: done ? String(it.aggregated_output || '').slice(-1500) : '' });
          } else if (it.type === 'file_change' && done) {
            for (const c of it.changes || []) emit({ kind: 'file', path: c.path, change: c.kind });
          } else if ((it.type === 'mcp_tool_call' || it.type === 'web_search') && !done) {
            emit({ kind: 'tool', name: it.type === 'web_search' ? 'Web search' : `${it.server || 'tool'}:${it.tool || ''}`, detail: it.query || '' });
          } else if (it.type === 'error' && done) {
            emit({ kind: 'warn', text: it.message || 'Codex warning' });
          }
          break;
        }
        case 'turn.completed':
          if (d.usage) usage = { input: d.usage.input_tokens || 0, output: d.usage.output_tokens || 0 };
          break;
        case 'turn.failed':
          failure = (d.error && d.error.message) || 'Codex turn failed';
          break;
        case 'error':
          if (/^Reconnecting/i.test(d.message || '')) emit({ kind: 'status', text: d.message.slice(0, 160) });
          else { failure = d.message || failure; emit({ kind: 'warn', text: (d.message || '').slice(0, 300) }); }
          break;
        default:
      }
    },
  });

  if (r.aborted) return { ok: false, aborted: true, error: 'Stopped', sessionId };
  if (r.timedOut) return { ok: false, error: 'Timed out', sessionId };
  const text = messages.length ? messages[messages.length - 1] : '';
  if (failure && !text) {
    return { ok: false, error: friendlyAuthError('gpt', failure) || failure, sessionId, usage };
  }
  if (!text && r.code !== 0) {
    const errText = (r.stderr || '').trim().slice(-800) || `Codex exited with code ${r.code}`;
    return { ok: false, error: friendlyAuthError('gpt', errText) || errText, sessionId, usage };
  }
  return { ok: true, text, allText: messages.join('\n\n'), sessionId, usage, cost: 0 };
}

function runAgent(side, opts) {
  return side === 'claude' ? runClaude(opts) : runCodex(opts);
}

module.exports = { runAgent, checkCli, resolveBin, installHint, SIDES, DANGEROUS_COMMANDS, SECRET_FILE_RULES };
