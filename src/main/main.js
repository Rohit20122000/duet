'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, session, powerMonitor } = require('electron');
const path = require('path');
const store = require('./store');
const providers = require('./providers');
const { runDebate } = require('./engines/debate');
const { CodingTask } = require('./engines/coding');
const cli = require('./agents/cliAgents');
const git = require('./engines/git');
const security = require('./security');
const usage = require('./usage');
const secrets = require('./secrets');

// ------------------------------------------------------------ IPC wall
// Every request must come from Duet's own page, and while the app is locked
// only the unlock screen's calls are allowed through.
const OPEN_WHEN_LOCKED = new Set(['app:boot', 'security:status', 'security:unlock']);
function validSender(e) {
  const url = (e.senderFrame && e.senderFrame.url) || '';
  return url.startsWith('file://') && /\/renderer\/index\.html$/.test(url.split(/[?#]/)[0]);
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!validSender(e)) { security.log('blocked request', channel); throw new Error('Blocked'); }
    if (security.isLocked() && !OPEN_WHEN_LOCKED.has(channel)) throw new Error('Duet is locked');
    return fn(e, ...args);
  });
}

const THEMES = {
  dark: { bg: '#151A2D', symbol: '#C9CEE3' },
  light: { bg: '#EEF0F6', symbol: '#2A3150' },
};

let win = null;
const debates = new Map(); // chatId -> AbortController
const tasks = new Map();   // taskId -> CodingTask

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  const settings = store.getSettings();
  const t = THEMES[settings.theme] || THEMES.dark;
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: t.bg,
    title: 'Duet',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: t.bg, symbolColor: t.symbol, height: 44 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      devTools: !app.isPackaged,
      webviewTag: false,
      navigateOnDragDrop: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Links in answers open in the normal browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); }
  });
}

// ------------------------------------------------------------ settings & keys
handle('settings:get', () => ({
  settings: store.getSettings(),
  keys: store.keyStatus(),
  platform: process.platform,
  version: app.getVersion(),
}));

handle('settings:save', (_e, patch) => {
  const s = store.saveSettings(patch || {});
  if (patch && patch.theme && win && process.platform !== 'darwin') {
    const t = THEMES[s.theme] || THEMES.dark;
    try { win.setTitleBarOverlay({ color: t.bg, symbolColor: t.symbol }); win.setBackgroundColor(t.bg); } catch { /* older platforms */ }
  }
  return s;
});

handle('keys:set', (_e, { name, value }) => {
  if (!['anthropic', 'openai'].includes(name)) throw new Error('Unknown key');
  store.setKey(name, value || '');
  security.log(value ? 'API key saved' : 'API key removed', name === 'anthropic' ? 'Claude' : 'GPT');
  return store.keyStatus();
});

handle('models:list', (_e, side) => providers.listModels(side));

handle('route:labels', () => {
  const s = store.getSettings();
  return { claude: providers.label('claude', s), gpt: providers.label('gpt', s) };
});

handle('cli:check', async () => {
  const s = store.getSettings();
  const [claude, gpt] = await Promise.all([cli.checkCli('claude', s.claude), cli.checkCli('gpt', s.gpt)]);
  return { claude, gpt, git: { found: !!git.gitBin(), path: git.gitBin() || '' } };
});

// ------------------------------------------------------------ chat debate
handle('debate:run', async (_e, req) => {
  const { chatId, question } = req;
  const settings = store.getSettings();
  const mode = req.mode || settings.debate.mode;
  let chat = (chatId && store.loadItem(chatId)) || null;
  if (!chat) {
    chat = { id: chatId || `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, kind: 'chat', title: question.split('\n')[0].slice(0, 80), turns: [], createdAt: Date.now() };
  }
  const turn = {
    id: `t${Date.now().toString(36)}`,
    question,
    mode,
    rounds: req.rounds || settings.debate.rounds,
    judge: req.judge || settings.debate.judge,
    labels: { claude: providers.label('claude', settings), gpt: providers.label('gpt', settings) },
    steps: [],
    phase: 'answer',
    final: null,
    meta: null,
    note: '',
    notes: [],
    status: 'running',
    createdAt: Date.now(),
  };
  const history = chat.turns.filter((t) => t.final).map((t) => ({ q: t.question, a: t.final }));
  chat.turns.push(turn);
  store.saveItem(chat);

  const ctrl = new AbortController();
  debates.set(chat.id, ctrl);
  const emit = (evt) => {
    switch (evt.type) {
      case 'step': turn.steps.push(evt.step); break;
      case 'stepDone': {
        const i = turn.steps.findIndex((s) => s.id === evt.step.id);
        if (i >= 0) turn.steps[i] = { ...turn.steps[i], ...evt.step };
        break;
      }
      case 'stepParsed': {
        const s = turn.steps.find((x) => x.id === evt.id);
        if (s) { const { type, id, ...rest } = evt; Object.assign(s, rest); }
        break;
      }
      case 'phase': turn.phase = evt.phase; break;
      case 'note': turn.notes.push(evt.text); break;
      case 'final': Object.assign(turn, { final: evt.final, meta: evt.meta, note: evt.note, judge: evt.judge || turn.judge, usage: evt.usage }); break;
      default:
    }
    send('debate:event', { chatId: chat.id, turnId: turn.id, evt });
  };

  // Run in the background; the renderer follows along through events.
  (async () => {
    try {
      await runDebate({ question, history, mode, rounds: turn.rounds, judge: turn.judge, maxTokens: settings.debate.maxTokens, emit, signal: ctrl.signal, track: { kind: 'chat', itemId: chat.id } });
      turn.status = ctrl.signal.aborted ? 'stopped' : 'done';
    } catch (err) {
      turn.status = 'error';
      turn.note = err.message;
    } finally {
      debates.delete(chat.id);
      store.saveItem(chat);
      send('debate:event', { chatId: chat.id, turnId: turn.id, evt: { type: 'end', status: turn.status, note: turn.note } });
    }
  })();

  return { chatId: chat.id, turn, title: chat.title };
});

handle('debate:stop', (_e, chatId) => {
  const c = debates.get(chatId);
  if (c) c.abort();
  return true;
});

// ------------------------------------------------------------ coding tasks
function taskEmit(type, payload) { send(type, payload); }

function getTask(id) {
  if (tasks.has(id)) return tasks.get(id);
  const saved = store.loadItem(id);
  if (!saved || saved.kind !== 'task') return null;
  // A task that was mid-run when the app closed can't continue that step.
  const running = ['starting', 'planning', 'plan-review', 'checkpoint', 'building', 'testing', 'reviewing', 'fixing'];
  if (running.includes(saved.status)) {
    saved.status = saved.checkpoint ? 'awaiting-final' : (saved.plan ? 'awaiting-plan' : 'stopped');
    saved.log = saved.log || [];
    saved.log.push({ t: Date.now(), kind: 'status', text: 'Duet was closed while this step ran. Pick up from here.' });
  }
  const t = new CodingTask(saved, taskEmit);
  tasks.set(id, t);
  return t;
}

handle('task:create', (_e, opts) => {
  if (opts.cwd) store.saveSettings({ lastProject: opts.cwd });
  const t = CodingTask.create(opts, taskEmit);
  tasks.set(t.s.id, t);
  t.save();
  t.start();
  return t.publicState();
});

handle('task:get', (_e, id) => {
  const t = getTask(id);
  return t ? { ...t.s, busy: t.busy } : null;
});

handle('task:action', (_e, { id, action, payload }) => {
  const t = getTask(id);
  if (!t) throw new Error('Task not found');
  switch (action) {
    case 'approvePlan': t.approvePlan(payload && payload.plan); break;
    case 'revisePlan': t.revisePlan(payload && payload.feedback); break;
    case 'more': t.moreChanges(payload && payload.text); break;
    case 'stop': t.stop(); break;
    case 'keep': t.finish('keep'); break;
    case 'commit': t.finish('commit', payload && payload.message); break;
    case 'undo': t.finish('undo'); break;
    case 'retryPlan': t.start(); break;
    default: throw new Error(`Unknown action ${action}`);
  }
  return true;
});

// ------------------------------------------------------------ security
handle('app:boot', () => ({ theme: store.getSettings().theme, security: security.status() }));
handle('security:status', () => security.status());
handle('security:unlock', async (_e, code) => {
  await new Promise((r) => setTimeout(r, 350)); // slows down guessing
  return security.unlock(code);
});
handle('security:lock', () => security.lock('locked by you'));
handle('security:setPasscode', (_e, { current, next }) => security.setPasscode(current, next));
handle('security:removePasscode', (_e, current) => security.removePasscode(current));
handle('security:autoLock', (_e, min) => security.setAutoLock(min));
handle('secrets:scan', (_e, text) => secrets.redact(text, [store.getKey('anthropic'), store.getKey('openai')].filter(Boolean)));

// ------------------------------------------------------------ usage
handle('usage:summary', (_e, days) => usage.summary(days));
handle('usage:clear', () => { usage.clear(); security.log('usage history cleared'); return true; });

// ------------------------------------------------------------ history & misc
handle('history:list', () => store.listItems());
handle('history:load', (_e, id) => store.loadItem(id));
handle('history:delete', (_e, id) => {
  const t = tasks.get(id);
  if (t && t.busy) throw new Error('Stop the task before deleting it.');
  tasks.delete(id);
  store.deleteItem(id);
  return store.listItems();
});
handle('history:rename', (_e, { id, title }) => {
  const item = store.loadItem(id);
  if (!item) return null;
  item.title = String(title || '').slice(0, 120) || item.title;
  return store.saveItem(item);
});

handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Choose your project folder' });
  return r.canceled ? '' : r.filePaths[0];
});
handle('shell:openPath', (_e, p) => shell.openPath(p));
handle('shell:openExternal', (_e, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });

// ------------------------------------------------------------ app lifecycle
app.setAppUserModelId('app.duet.desktop');
const single = app.requestSingleInstanceLock();
if (!single) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    nativeTheme.themeSource = store.getSettings().theme === 'light' ? 'light' : 'dark';
    // No camera, microphone, location, notifications or other permissions, ever.
    const allow = new Set(['clipboard-sanitized-write']);
    session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allow.has(perm)));
    session.defaultSession.setPermissionCheckHandler((_wc, perm) => allow.has(perm));
    // The page only loads local files; block any other request it might make.
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_d, cb) => cb({ cancel: true }));
    security.start(powerMonitor);
    security.onChange((st) => send('security:state', st));
    try { store.encryptExistingHistory(); } catch { /* best effort */ }
    createWindow();
  });
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (ev) => ev.preventDefault());
  });
}

app.on('window-all-closed', () => {
  for (const c of debates.values()) c.abort();
  for (const t of tasks.values()) t.stop();
  app.quit();
});
