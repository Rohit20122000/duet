'use strict';
// Settings, encrypted API keys and chat/task history, all kept in the app's
// user-data folder (%APPDATA%\Duet on Windows).

const fs = require('fs');
const path = require('path');

let app = null;
let safeStorage = null;
try { ({ app, safeStorage } = require('electron')); } catch { /* running under plain node in tests */ }

const DEFAULTS = {
  theme: 'dark',
  claude: {
    chatVia: 'auto',        // auto | api | cli
    apiModel: 'claude-sonnet-5-5',
    cliModel: '',           // blank = Claude Code's default
    codingAuth: 'login',    // login (your Claude plan) | apikey
    cliPath: '',
    extraArgs: '',
  },
  gpt: {
    chatVia: 'auto',
    apiModel: '',
    cliModel: '',
    codingAuth: 'login',    // login (your ChatGPT plan) | apikey
    cliPath: '',
    extraArgs: '',
    reasoning: 'medium',    // low | medium | high (reasoning models only)
  },
  debate: { mode: 'smart', rounds: 1, judge: 'claude', maxTokens: 4000 },
  guard: { redact: true, protectFiles: true },
  prices: { claude: { in: '', out: '' }, gpt: { in: '', out: '' } },
  coding: {
    builder: 'claude',
    maxRounds: 3,
    planReviewRounds: 1,
    allowCommands: true,
    autoGitInit: true,
    testCmd: '',
  },
  lastProject: '',
};

let baseDir = null;
function dir() {
  if (baseDir) return baseDir;
  baseDir = process.env.DUET_DATA_DIR || (app ? app.getPath('userData') : path.join(require('os').tmpdir(), 'duet-data'));
  fs.mkdirSync(path.join(baseDir, 'history'), { recursive: true });
  return baseDir;
}

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') out[k] = deepMerge(base[k], v);
    else out[k] = v;
  }
  return out;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- settings ----------
function getSettings() {
  return deepMerge(DEFAULTS, readJson(path.join(dir(), 'settings.json'), {}));
}

function saveSettings(patch) {
  const next = deepMerge(getSettings(), patch);
  writeJsonAtomic(path.join(dir(), 'settings.json'), next);
  return next;
}

// ---------- secrets ----------
function secretsFile() { return path.join(dir(), 'keys.bin'); }

function readSecrets() {
  let raw;
  try { raw = fs.readFileSync(secretsFile()); } catch { return {}; }
  try {
    if (raw.slice(0, 4).toString() === 'PLN:') return JSON.parse(Buffer.from(raw.slice(4).toString(), 'base64').toString('utf8'));
    if (canEncrypt()) return JSON.parse(safeStorage.decryptString(raw));
  } catch { /* unreadable: treat as empty */ }
  return {};
}

function writeSecrets(obj) {
  const json = JSON.stringify(obj);
  if (canEncrypt()) {
    fs.writeFileSync(secretsFile(), safeStorage.encryptString(json));
  } else {
    fs.writeFileSync(secretsFile(), Buffer.concat([Buffer.from('PLN:'), Buffer.from(Buffer.from(json).toString('base64'))]));
  }
}

function getKey(name) { return (readSecrets()[name] || '').trim(); }

function setKey(name, value) {
  const s = readSecrets();
  if (value) s[name] = value.trim(); else delete s[name];
  writeSecrets(s);
}

/** What the renderer may see: whether a key is set and its last 4 characters, never the key. */
function keyStatus() {
  const s = readSecrets();
  const show = (k) => (s[k] ? { set: true, hint: `…${s[k].slice(-4)}` } : { set: false, hint: '' });
  return {
    anthropic: show('anthropic'),
    openai: show('openai'),
    encrypted: canEncrypt(),
  };
}

// ---------- history ----------
function histFile(id) {
  if (!/^[\w-]+$/.test(id)) throw new Error('Bad history id');
  return path.join(dir(), 'history', `${id}.json`);
}

// History files are encrypted at rest with Windows DPAPI (via safeStorage):
// only your Windows account on this PC can read them, even if the files are copied.
const ENC_MAGIC = Buffer.from('DUETENC1');

function canEncrypt() {
  try { return !!(safeStorage && safeStorage.isEncryptionAvailable()); } catch { return false; }
}

function writeSecureJson(file, data) {
  const json = JSON.stringify(data);
  const body = canEncrypt() ? Buffer.concat([ENC_MAGIC, safeStorage.encryptString(json)]) : Buffer.from(json);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, file);
}

function readSecureJson(file) {
  let raw;
  try { raw = fs.readFileSync(file); } catch { return null; }
  try {
    if (raw.slice(0, ENC_MAGIC.length).equals(ENC_MAGIC)) {
      if (!canEncrypt()) return null;
      return JSON.parse(safeStorage.decryptString(raw.slice(ENC_MAGIC.length)));
    }
    return JSON.parse(raw.toString('utf8'));
  } catch { return null; }
}

function saveItem(item) {
  item.updatedAt = Date.now();
  writeSecureJson(histFile(item.id), item);
  return { id: item.id, kind: item.kind, title: item.title, updatedAt: item.updatedAt };
}

function loadItem(id) { return readSecureJson(histFile(id)); }

/** Re-save any old unencrypted history files in encrypted form. */
function encryptExistingHistory() {
  if (!canEncrypt()) return 0;
  const hdir = path.join(dir(), 'history');
  let n = 0;
  for (const f of fs.readdirSync(hdir)) {
    if (!f.endsWith('.json')) continue;
    const full = path.join(hdir, f);
    const raw = fs.readFileSync(full);
    if (raw.slice(0, ENC_MAGIC.length).equals(ENC_MAGIC)) continue;
    const d = readSecureJson(full);
    if (d) { writeSecureJson(full, d); n++; }
  }
  return n;
}

function deleteItem(id) { try { fs.unlinkSync(histFile(id)); } catch { /* already gone */ } }

function listItems() {
  const hdir = path.join(dir(), 'history');
  const out = [];
  for (const f of fs.readdirSync(hdir)) {
    if (!f.endsWith('.json')) continue;
    const d = readSecureJson(path.join(hdir, f));
    if (d && d.id) out.push({ id: d.id, kind: d.kind, title: d.title || 'Untitled', updatedAt: d.updatedAt || 0, status: d.status || '' });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

module.exports = { canEncrypt, encryptExistingHistory, DEFAULTS, getSettings, saveSettings, getKey, setKey, keyStatus, saveItem, loadItem, deleteItem, listItems, dataDir: dir };
