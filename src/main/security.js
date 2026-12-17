'use strict';
// App lock: a passcode (scrypt-hashed, never stored), throttled attempts,
// auto-lock on idle / system lock / sleep, and a small security log.
// The lock is enforced in the main process: while locked, every IPC call
// except unlock is refused, so the UI cannot be bypassed.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');

const SCRYPT = { N: 1 << 15, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const FREE_TRIES = 5;

let state = null;
let locked = false;
let listeners = [];

function file() { return path.join(store.dataDir(), 'security.json'); }

function load() {
  if (state) return state;
  try { state = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { state = {}; }
  state = { passcode: null, autoLockMin: 15, fails: 0, lockUntil: 0, log: [], ...state };
  return state;
}

function save() {
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file());
}

function log(event, detail = '') {
  load();
  state.log.unshift({ t: Date.now(), event, detail });
  state.log = state.log.slice(0, 200);
  save();
}

function hash(code, saltB64) {
  const salt = saltB64 ? Buffer.from(saltB64, 'base64') : crypto.randomBytes(16);
  const h = crypto.scryptSync(String(code), salt, SCRYPT.keylen, SCRYPT);
  return { salt: salt.toString('base64'), hash: h.toString('base64'), algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
}

function check(code) {
  const pc = load().passcode;
  if (!pc) return true;
  const h = crypto.scryptSync(String(code), Buffer.from(pc.salt, 'base64'), SCRYPT.keylen, { N: pc.N, r: pc.r, p: pc.p, maxmem: SCRYPT.maxmem });
  const want = Buffer.from(pc.hash, 'base64');
  return want.length === h.length && crypto.timingSafeEqual(want, h);
}

function validNew(code) {
  const c = String(code || '');
  if (c.length < 6) throw new Error('Use at least 6 characters.');
  if (/^(\d)\1+$/.test(c) || ['123456', '1234567', '12345678', 'password', 'qwerty'].includes(c.toLowerCase())) throw new Error('That passcode is too easy to guess.');
}

function status() {
  const s = load();
  return {
    hasPasscode: !!s.passcode,
    locked,
    autoLockMin: s.autoLockMin,
    waitMs: Math.max(0, s.lockUntil - Date.now()),
    fails: s.fails,
    log: s.log.slice(0, 30),
  };
}

function emit() { const st = status(); listeners.forEach((fn) => { try { fn(st); } catch { /* ignore */ } }); }
function onChange(fn) { listeners.push(fn); }

function isLocked() { return locked; }

function lock(reason = 'manual') {
  if (!load().passcode || locked) return status();
  locked = true;
  log('locked', reason);
  emit();
  return status();
}

function unlock(code) {
  const s = load();
  if (!s.passcode) { locked = false; emit(); return { ok: true, ...status() }; }
  const wait = s.lockUntil - Date.now();
  if (wait > 0) return { ok: false, message: `Too many wrong tries. Wait ${Math.ceil(wait / 1000)} seconds.`, ...status() };
  if (check(code)) {
    s.fails = 0;
    s.lockUntil = 0;
    save();
    locked = false;
    log('unlocked');
    emit();
    return { ok: true, ...status() };
  }
  s.fails += 1;
  if (s.fails >= FREE_TRIES) s.lockUntil = Date.now() + Math.min(15 * 60, 30 * 2 ** (s.fails - FREE_TRIES)) * 1000;
  save();
  log('wrong passcode', `attempt ${s.fails}`);
  const left = FREE_TRIES - s.fails;
  return { ok: false, message: left > 0 ? `Wrong passcode. ${left} ${left === 1 ? 'try' : 'tries'} left before a wait.` : 'Wrong passcode.', ...status() };
}

function setPasscode(current, next) {
  const s = load();
  const had = !!s.passcode;
  if (had && !check(current)) { log('passcode change refused', 'wrong current passcode'); throw new Error('The current passcode is wrong.'); }
  validNew(next);
  s.passcode = hash(next);
  s.fails = 0;
  s.lockUntil = 0;
  save();
  log(had ? 'passcode changed' : 'passcode set');
  emit();
  return status();
}

function removePasscode(current) {
  const s = load();
  if (!s.passcode) return status();
  if (!check(current)) { log('passcode removal refused', 'wrong passcode'); throw new Error('The passcode is wrong.'); }
  s.passcode = null;
  save();
  locked = false;
  log('passcode removed');
  emit();
  return status();
}

function setAutoLock(min) {
  load().autoLockMin = Math.max(0, Math.min(240, Number(min) || 0));
  save();
  emit();
  return status();
}

/** Lock at startup if a passcode is set, and watch for idle / system lock / sleep. */
function start(powerMonitor) {
  load();
  locked = !!state.passcode;
  if (locked) log('app started locked');
  if (!powerMonitor) return;
  const lockIfSet = (why) => () => lock(why);
  powerMonitor.on('lock-screen', lockIfSet('Windows locked'));
  powerMonitor.on('suspend', lockIfSet('PC went to sleep'));
  setInterval(() => {
    const min = load().autoLockMin;
    if (!min || locked || !state.passcode) return;
    if (powerMonitor.getSystemIdleTime() >= min * 60) lock(`idle ${min} min`);
  }, 20000).unref();
}

// Test hook
function _reset() { state = null; locked = false; listeners = []; }

module.exports = { status, isLocked, lock, unlock, setPasscode, removePasscode, setAutoLock, start, onChange, log, _reset };
