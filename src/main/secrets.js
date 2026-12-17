'use strict';
// Secret guard: finds API keys, tokens, passwords and private keys in text,
// and replaces them with [REDACTED …] before anything is sent to a model.

const PATTERNS = [
  { type: 'private key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { type: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { type: 'OpenAI key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g },
  { type: 'AWS key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g },
  { type: 'Google key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: 'Slack token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { type: 'Stripe key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/g },
  { type: 'access token', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
];

// key = "value" style assignments: only the value is hidden.
const ASSIGN = /\b((?:[A-Za-z0-9_]*?)(?:password|passwd|pwd|secret|api[_-]?key|apikey|auth[_-]?token|access[_-]?token|private[_-]?key|client[_-]?secret)[A-Za-z0-9_]*\s*[:=]\s*)(["'`])([^"'`\s]{6,})\2/gi;
const ENV_LINE = /^(\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|APIKEY|TOKEN|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*)([^\s#'"]{6,})/gm;
const URL_CRED = /\b([a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)([^@\s/]{3,})(@)/gi;

/**
 * @param {string} text
 * @param {string[]} [known]  exact secrets to hide (e.g. the user's saved API keys)
 * @returns {{ text: string, found: { type: string, count: number }[] }}
 */
function redact(text, known = []) {
  let out = String(text || '');
  const counts = new Map();
  const bump = (type) => counts.set(type, (counts.get(type) || 0) + 1);

  for (const k of known) {
    if (k && k.length >= 12 && out.includes(k)) {
      out = out.split(k).join('[REDACTED your saved key]');
      bump('your saved API key');
    }
  }
  for (const { type, re } of PATTERNS) {
    out = out.replace(re, () => { bump(type); return `[REDACTED ${type}]`; });
  }
  out = out.replace(ASSIGN, (m, pre, q, val) => {
    if (/^\[REDACTED/.test(val) || /^(process\.env|os\.environ|getenv|\$\{|<|your[_-]|xxx|changeme$)/i.test(val)) return m;
    bump('password or secret');
    return `${pre}${q}[REDACTED]${q}`;
  });
  out = out.replace(ENV_LINE, (m, pre, val) => {
    if (/^\[REDACTED|^\$|^<|^your/i.test(val)) return m;
    bump('password or secret');
    return `${pre}[REDACTED]`;
  });
  out = out.replace(URL_CRED, (m, a, pw, at) => { bump('password in a URL'); return `${a}[REDACTED]${at}`; });
  return { text: out, found: [...counts].map(([type, count]) => ({ type, count })) };
}

/** Secrets in the lines a diff adds: [{ file, line, type }]. */
function scanDiff(patch) {
  const hits = [];
  let file = '';
  let lineNo = 0;
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('diff --git ')) { const m = line.match(/ b\/(.*)$/); file = m ? m[1] : ''; continue; }
    if (line.startsWith('@@')) { const m = line.match(/\+(\d+)/); lineNo = m ? Number(m[1]) : 0; continue; }
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) {
      const r = redact(line.slice(1));
      for (const f of r.found) hits.push({ file, line: lineNo, type: f.type });
      lineNo++;
    } else if (!line.startsWith('-')) {
      lineNo++;
    }
  }
  return hits.slice(0, 50);
}

module.exports = { redact, scanDiff };
