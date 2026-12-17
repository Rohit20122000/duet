/* App shell: navigation, history sidebar, connection status, event routing. */
(function () {
  'use strict';
  const { h, icon, toast, confirmDialog, timeGroup } = window.UI;

  const App = {
    state: {
      settings: null,
      keys: null,
      labels: null,
      cli: null,
      history: [],
      filter: 'all',
      view: null,
      currentId: null,
      platform: '',
      version: '',
    },
    ctrl: null, // active view controller
  };
  window.App = App;

  const $ = (id) => document.getElementById(id);

  // ---------- data
  App.loadSettings = async () => {
    const r = await window.duet.settings.get();
    Object.assign(App.state, { settings: r.settings, keys: r.keys, platform: r.platform, version: r.version });
    document.documentElement.dataset.theme = r.settings.theme === 'light' ? 'light' : 'dark';
    App.state.labels = await window.duet.settings.labels();
    renderTitle();
    renderConn();
  };

  App.checkCli = async () => {
    if (App.isLocked()) return null;
    try { App.state.cli = await window.duet.settings.checkCli(); } catch { App.state.cli = null; }
    renderConn();
    if (App.ctrl && App.ctrl.onCli) App.ctrl.onCli(App.state.cli);
    return App.state.cli;
  };

  App.isLocked = () => !document.getElementById('lockScreen').hidden;
  App.refreshHistory = async () => {
    if (App.isLocked()) return;
    try { App.state.history = await window.duet.history.list(); } catch { return; }
    renderHistory();
  };

  App.isReady = (side) => {
    const s = App.state;
    if (!s.settings) return false;
    const keyName = side === 'claude' ? 'anthropic' : 'openai';
    const hasKey = s.keys && s.keys[keyName] && s.keys[keyName].set;
    const cliOk = s.cli && s.cli[side] && s.cli[side].ok;
    const via = s.settings[side].chatVia;
    if (via === 'api') return !!hasKey;
    if (via === 'cli') return !!cliOk;
    return !!(hasKey || cliOk);
  };

  // ---------- navigation
  App.go = async (view, id = null) => {
    if (App.ctrl && App.ctrl.unmount) App.ctrl.unmount();
    App.ctrl = null;
    App.state.view = view;
    App.state.currentId = id;
    const main = $('main');
    main.innerHTML = '';
    document.querySelectorAll('.side-new').forEach((b) => b.classList.toggle('on', b.dataset.view === view && !id));
    $('settingsBtn').classList.toggle('on', view === 'settings');
    $('usageBtn').classList.toggle('on', view === 'usage');
    if (view === 'chat') App.ctrl = await window.ChatView.mount(main, id);
    else if (view === 'build') App.ctrl = await window.BuildView.mount(main, id);
    else if (view === 'settings') App.ctrl = await window.SettingsView.mount(main);
    else if (view === 'usage') App.ctrl = await window.UsageView.mount(main);
    renderHistory();
    renderTitle();
  };

  App.setCurrent = (id) => {
    App.state.currentId = id;
    renderHistory();
  };

  // ---------- rendering
  function renderTitle() {
    const c = $('titlebarCenter');
    c.innerHTML = '';
    const L = App.state.labels;
    if (!L || App.state.view === 'settings' || App.state.view === 'usage') return;
    const via = (v) => (v === 'api' ? 'API' : 'Sign-in');
    for (const side of ['claude', 'gpt']) {
      const l = L[side];
      c.appendChild(h('button.chip', { title: 'Change in Settings', on: { click: () => App.go('settings') } },
        h(`span.sw.${side}`), h('b', l.name), String(l.model).replace(/^claude-/, ''), h('span', { style: { color: 'var(--faint)' } }, via(l.via))));
    }
  }

  function renderConn() {
    const el = $('connStatus');
    el.innerHTML = '';
    for (const [side, cls] of [['claude', 'c'], ['gpt', 'g']]) {
      const ready = App.isReady(side);
      el.appendChild(h(`span.dot.${cls}`, { class: ready ? 'ready' : '', title: `${side === 'claude' ? 'Claude' : 'GPT'}: ${ready ? 'ready' : 'not set up yet'}` }));
    }
  }

  function renderHistory() {
    const nav = $('history');
    nav.innerHTML = '';
    const items = App.state.history.filter((i) => App.state.filter === 'all' || i.kind === App.state.filter);
    if (!items.length) {
      nav.appendChild(h('div.hist-empty', App.state.filter === 'task' ? 'Your builds will show up here.' : 'Your chats and builds will show up here.'));
      return;
    }
    let group = '';
    const running = ['planning', 'plan-review', 'building', 'testing', 'reviewing', 'fixing', 'checkpoint', 'starting'];
    for (const it of items) {
      const g = timeGroup(it.updatedAt);
      if (g !== group) { group = g; nav.appendChild(h('div.hist-group', g)); }
      const on = it.id === App.state.currentId;
      const del = h('button.del', {
        title: 'Delete',
        on: {
          click: async (e) => {
            e.stopPropagation();
            const yes = await confirmDialog({ title: 'Delete this from history?', body: `"${it.title}" will be removed from Duet. Files in your project are not touched.`, ok: 'Delete', danger: true });
            if (!yes) return;
            try {
              App.state.history = await window.duet.history.remove(it.id);
              if (on) App.go(it.kind === 'task' ? 'build' : 'chat');
              renderHistory();
            } catch (err) { toast(err.message, true); }
          },
        },
      }, icon('trash'));
      const k = icon(it.kind === 'task' ? 'code' : 'chat');
      k.classList.add('k');
      nav.appendChild(h('button.hist-item', { class: on ? 'on' : '', title: it.title, on: { click: () => App.go(it.kind === 'task' ? 'build' : 'chat', it.id) } },
        k, h('span.t', it.title), running.includes(it.status) ? h('span.live') : null, del));
    }
  }

  // ---------- events from the main process
  window.duet.debate.onEvent((p) => {
    if (App.ctrl && App.ctrl.onDebate) App.ctrl.onDebate(p);
    if (p.evt.type === 'end') App.refreshHistory();
  });
  window.duet.task.onState((s) => {
    if (App.ctrl && App.ctrl.onTaskState) App.ctrl.onTaskState(s);
    const h0 = App.state.history.find((i) => i.id === s.id);
    if (!h0 || h0.status !== s.status) App.refreshHistory();
  });
  window.duet.task.onLog((p) => {
    if (App.ctrl && App.ctrl.onTaskLog) App.ctrl.onTaskLog(p);
  });

  // ---------- wiring
  function wire() {
    document.querySelectorAll('[data-mark]').forEach((el) => el.appendChild(window.UI.mark()));
    document.querySelectorAll('[data-icon]').forEach((el) => {
      const i = icon(el.dataset.icon);
      el.replaceWith(i);
    });
    $('newChatBtn').addEventListener('click', () => App.go('chat'));
    $('newBuildBtn').addEventListener('click', () => App.go('build'));
    $('settingsBtn').addEventListener('click', () => App.go('settings'));
    $('usageBtn').addEventListener('click', () => App.go('usage'));
    $('lockBtn').addEventListener('click', () => window.duet.security.lock());
    document.querySelectorAll('.side-filter button').forEach((b) => b.addEventListener('click', () => {
      App.state.filter = b.dataset.filter;
      document.querySelectorAll('.side-filter button').forEach((x) => x.classList.toggle('on', x === b));
      renderHistory();
    }));
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); App.go(e.shiftKey ? 'build' : 'chat'); }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); App.go('settings'); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l' && App.state.security && App.state.security.hasPasscode) { e.preventDefault(); window.duet.security.lock(); }
    });
  }

  // ---------- lock screen
  let booted = false;
  let resumeTo = { view: 'chat', id: null };

  function hideEverything() {
    if (App.ctrl && App.ctrl.unmount) App.ctrl.unmount();
    App.ctrl = null;
    $('main').innerHTML = '';
    $('history').innerHTML = '';
    $('titlebarCenter').innerHTML = '';
    document.querySelectorAll('.modal-scrim').forEach((m) => m.remove());
  }

  function showLock(st) {
    const scr = $('lockScreen');
    if (!scr.hidden) { if (App.renderLockWait) App.renderLockWait(st); return; }
    if (booted && App.state.view) resumeTo = { view: App.state.view, id: App.state.currentId };
    hideEverything();
    scr.innerHTML = '';
    const input = h('input.input', { type: 'password', placeholder: 'Passcode', autocomplete: 'off', 'aria-label': 'Passcode' });
    const btn = h('button.btn.primary', { type: 'submit' }, 'Unlock');
    const err = h('div.lock-err', { role: 'alert' });
    const box = h('div.lock-box',
      h('span.lock-mark', window.UI.mark()),
      h('h1', 'Duet is locked'),
      h('p', 'Enter your passcode to open your chats and builds.'),
      h('form', { on: { submit: async (e) => {
        e.preventDefault();
        if (!input.value) return;
        btn.disabled = true;
        const r = await window.duet.security.unlock(input.value);
        btn.disabled = false;
        input.value = '';
        if (r.ok) { unlockDone(); return; }
        err.textContent = r.message || 'Wrong passcode.';
        box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
        App.renderLockWait(r);
        input.focus();
      } } }, input, btn),
      err);
    let timer = null;
    App.renderLockWait = (s) => {
      clearInterval(timer);
      if (!s || !s.waitMs) { input.disabled = false; return; }
      let left = Math.ceil(s.waitMs / 1000);
      input.disabled = true;
      const tick = () => {
        if (left <= 0) { clearInterval(timer); input.disabled = false; err.textContent = 'You can try again now.'; input.focus(); return; }
        err.textContent = `Too many wrong tries. Try again in ${left} s.`;
        left--;
      };
      tick();
      timer = setInterval(tick, 1000);
    };
    scr.appendChild(box);
    scr.hidden = false;
    App.renderLockWait(st);
    setTimeout(() => input.focus(), 50);
  }

  async function unlockDone() {
    $('lockScreen').hidden = true;
    $('lockScreen').innerHTML = '';
    if (!booted) { await fullBoot(); return; }
    await App.loadSettings();
    await App.refreshHistory();
    await App.go(resumeTo.view, resumeTo.id);
  }

  window.duet.security.onState((st) => {
    App.state.security = st;
    $('lockBtn').hidden = !st.hasPasscode;
    if (st.locked) showLock(st);
  });

  async function fullBoot() {
    booted = true;
    await App.loadSettings();
    await App.refreshHistory();
    await App.go('chat');
    App.checkCli();
  }

  async function boot() {
    wire();
    const b = await window.duet.boot();
    document.documentElement.dataset.theme = b.theme === 'light' ? 'light' : 'dark';
    App.state.security = b.security;
    $('lockBtn').hidden = !b.security.hasPasscode;
    if (b.security.locked) showLock(b.security);
    else await fullBoot();
  }
  boot().catch((e) => toast(`Startup problem: ${e.message}`, true));
})();
