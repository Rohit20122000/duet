/* Settings: connect Claude and GPT, pick models, and set defaults. Saves as you go. */
(function () {
  'use strict';
  const { h, icon, toast, NAME } = window.UI;

  const KEY_NAME = { claude: 'anthropic', gpt: 'openai' };
  const KEY_URL = { claude: 'https://console.anthropic.com/settings/keys', gpt: 'https://platform.openai.com/api-keys' };
  const CLI_NAME = { claude: 'Claude Code', gpt: 'Codex' };

  function seg(options, value, onChange) {
    const el = h('div.seg', { role: 'radiogroup' });
    const draw = (v) => {
      el.innerHTML = '';
      for (const [val, label, title] of options) {
        el.appendChild(h('button', { class: val === v ? 'on' : '', title: title || '', role: 'radio', 'aria-checked': String(val === v), on: { click: () => { draw(val); onChange(val); } } }, label));
      }
    };
    draw(value);
    return el;
  }

  async function mount(root) {
    const App = window.App;
    const ctrl = { unmount() {} };
    const view = h('div.view');
    const scroll = h('div.scroll');
    const page = h('div.settings');
    const flash = h('span.saved-flash', 'Saved');
    let flashTimer = null;

    async function save(patch) {
      App.state.settings = await window.duet.settings.save(patch);
      App.state.labels = await window.duet.settings.labels();
      flash.classList.add('on');
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => flash.classList.remove('on'), 1200);
    }

    page.appendChild(h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '14px' } }, h('h1', { style: { font: '700 28px/1.15 var(--font-display)', margin: 0, letterSpacing: '-.02em' } }, 'Settings'), flash));
    page.appendChild(h('p.lead', 'Connect each AI with an API key, with the Claude Code and Codex apps you are signed in to on this PC, or both. Changes save automatically.'));

    const sides = h('div.sides');
    for (const side of ['claude', 'gpt']) sides.appendChild(sideCard(side));
    page.appendChild(sides);

    // ---------- side card
    function sideCard(side) {
      const S = App.state;
      const cfg = S.settings[side];
      const card = h(`section.side-card.${side}`);
      card.appendChild(h('h2', NAME[side], h('small', side === 'claude' ? 'Anthropic · Claude Code' : 'OpenAI · Codex')));

      // API key
      const keyBox = h('div');
      const renderKey = () => {
        keyBox.innerHTML = '';
        const st = S.keys[KEY_NAME[side]];
        if (st.set) {
          keyBox.appendChild(h('div.key-set', icon('check'), h('span', 'Key saved, ending in ', h('code', st.hint.replace('…', ''))), h('span', { style: { flex: 1 } }),
            h('button.btn.sm.ghost', { on: { click: async () => { S.keys = await window.duet.settings.setKey(KEY_NAME[side], ''); renderKey(); refreshModels(); App.loadSettings(); } } }, 'Remove')));
        } else {
          const inp = h('input.input', { type: 'password', placeholder: side === 'claude' ? 'sk-ant-…' : 'sk-…', autocomplete: 'off', spellcheck: false });
          const saveKey = async () => {
            if (!inp.value.trim()) return;
            S.keys = await window.duet.settings.setKey(KEY_NAME[side], inp.value.trim());
            renderKey();
            await refreshModels();
            App.loadSettings();
            toast(`${NAME[side]} key saved${S.keys.encrypted ? ' and encrypted' : ''}`);
          };
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
          keyBox.appendChild(h('div.key-row', inp, h('button.btn', { on: { click: saveKey } }, 'Save key')));
        }
      };
      renderKey();
      card.appendChild(h('div.field', h('div.lbl', 'API key'), keyBox,
        h('div.hint', 'Optional. ', h('a', { href: '#', on: { click: (e) => { e.preventDefault(); window.duet.openExternal(KEY_URL[side]); } }, style: { color: 'var(--focus)' } }, 'Get a key'),
          '. Stored encrypted on this PC with Windows protection.')));

      // chat route
      card.appendChild(h('div.field', h('div.lbl', 'Chat uses'),
        seg([['auto', 'Automatic', 'API key if saved, otherwise sign-in'], ['api', 'API key'], ['cli', 'Sign-in']], cfg.chatVia, (v) => save({ [side]: { chatVia: v } })),
        h('div.hint', 'Automatic uses the API key when one is saved, because direct API calls use the fewest tokens. Otherwise it uses your signed-in ', CLI_NAME[side], '.')));

      // API model
      const modelWrap = h('div');
      async function refreshModels() {
        modelWrap.innerHTML = '';
        const current = App.state.settings[side].apiModel;
        const textIn = h('input.input.mono', { value: current, placeholder: side === 'claude' ? 'claude-sonnet-5-5' : 'Model name' });
        textIn.addEventListener('change', () => save({ [side]: { apiModel: textIn.value.trim() } }));
        if (!App.state.keys[KEY_NAME[side]].set) {
          modelWrap.appendChild(textIn);
          return;
        }
        modelWrap.appendChild(h('div', { style: { color: 'var(--faint)', fontSize: '12.5px' } }, 'Loading models…'));
        const r = await window.duet.settings.models(side);
        modelWrap.innerHTML = '';
        if (!r.ok || !r.models.length) {
          modelWrap.appendChild(textIn);
          if (r.message) modelWrap.appendChild(h('div.hint', { style: { color: 'var(--danger)', fontSize: '12.5px', marginTop: '6px' } }, r.message));
          return;
        }
        const ids = r.models.map((m) => m.id);
        const sel = h('select.select', r.models.map((m) => h('option', { value: m.id, selected: m.id === current }, m.label === m.id ? m.id : `${m.label}  (${m.id})`)));
        if (current && !ids.includes(current)) sel.prepend(h('option', { value: current, selected: true }, `${current} (not in list)`));
        if (!current) { sel.value = ids[0]; save({ [side]: { apiModel: ids[0] } }); }
        sel.addEventListener('change', () => save({ [side]: { apiModel: sel.value } }));
        modelWrap.appendChild(sel);
      }
      refreshModels();
      card.appendChild(h('div.field', h('div.lbl', 'Chat model (API)'), modelWrap));

      if (side === 'gpt') {
        card.appendChild(h('div.field', h('div.lbl', 'Reasoning effort'),
          seg([['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], cfg.reasoning, (v) => save({ gpt: { reasoning: v } })),
          h('div.hint', 'For reasoning models. Lower is faster and uses fewer tokens.')));
      }

      // CLI
      const cliIn = h('input.input.mono', { value: cfg.cliModel, placeholder: 'Leave blank for the default' });
      cliIn.addEventListener('change', () => save({ [side]: { cliModel: cliIn.value.trim() } }));
      card.appendChild(h('div.field', h('label', `${CLI_NAME[side]} model`), cliIn,
        h('div.hint', side === 'claude' ? 'Used for building and for chat by sign-in. Aliases like opus or sonnet work.' : 'Used for building and for chat by sign-in, for example a GPT or Codex model name.')));

      card.appendChild(h('div.field', h('div.lbl', 'Building uses'),
        seg([['login', 'Sign-in', `Your ${side === 'claude' ? 'Claude' : 'ChatGPT'} plan through ${CLI_NAME[side]}`], ['apikey', 'API key', 'Billed per token']], cfg.codingAuth, (v) => save({ [side]: { codingAuth: v } })),
        h('div.hint', `Sign-in uses your ${side === 'claude' ? 'Claude' : 'ChatGPT'} plan's limits, with no per-token bill. API key gives ${CLI_NAME[side]} your key instead.`)));

      const status = h('div.cli-status');
      const drawStatus = (c) => {
        status.className = 'cli-status';
        status.innerHTML = '';
        if (!c) { status.appendChild(h('span.st')); status.appendChild(h('div.grow', `Looking for ${CLI_NAME[side]}…`)); return; }
        const s = c[side];
        status.classList.add(s.ok ? 'ok' : 'bad');
        status.appendChild(h('span.st'));
        status.appendChild(h('div.grow', h('div', s.ok ? `${CLI_NAME[side]} found` : `${CLI_NAME[side]} not ready`), h('div.sub', s.ok ? `${s.version} · ${s.path}` : s.message)));
        status.appendChild(h('button.btn.sm', { on: { click: async () => { drawStatus(null); drawStatus(await App.checkCli()); } } }, icon('refresh'), 'Check'));
      };
      drawStatus(App.state.cli);
      ctrl[`draw_${side}`] = drawStatus;
      card.appendChild(status);

      const pathIn = h('input.input.mono', { value: cfg.cliPath, placeholder: side === 'claude' ? 'C:\\Users\\you\\.local\\bin\\claude.exe' : 'C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd' });
      pathIn.addEventListener('change', async () => { await save({ [side]: { cliPath: pathIn.value.trim() } }); drawStatus(await App.checkCli()); });
      const extraIn = h('input.input.mono', { value: cfg.extraArgs, placeholder: side === 'claude' ? '--effort high' : '-c model_verbosity=low' });
      extraIn.addEventListener('change', () => save({ [side]: { extraArgs: extraIn.value } }));
      card.appendChild(h('details.more',
        h('summary', icon('chev'), 'Advanced'),
        h('div.inner',
          h('div.field', h('label', `${CLI_NAME[side]} location`), pathIn, h('div.hint', 'Only needed if it is installed somewhere Duet cannot find.')),
          h('div.field', h('label', 'Extra command-line options'), extraIn, h('div.hint', `Added to every ${CLI_NAME[side]} run.`)))));
      return card;
    }

    ctrl.onCli = (c) => { if (ctrl.draw_claude) ctrl.draw_claude(c); if (ctrl.draw_gpt) ctrl.draw_gpt(c); };

    // ---------- security
    const secSec = h('section.sec');
    page.appendChild(secSec);
    async function renderSecurity() {
      const st = await window.duet.security.status();
      const S1 = App.state.settings;
      secSec.innerHTML = '';
      secSec.appendChild(h('h2', { style: { display: 'flex', alignItems: 'center', gap: '9px' } }, icon('shield'), 'Security'));
      const guardT = h('input', { type: 'checkbox', checked: S1.guard.redact });
      guardT.addEventListener('change', () => save({ guard: { redact: guardT.checked } }));
      const filesT = h('input', { type: 'checkbox', checked: S1.guard.protectFiles });
      filesT.addEventListener('change', () => save({ guard: { protectFiles: filesT.checked } }));
      const enc = App.state.keys.encrypted;
      const warnIco = () => { const i = icon('alert'); i.style.color = 'var(--danger)'; return i; };
      secSec.appendChild(h('div.shield-list',
        enc ? h('div', icon('check'), h('span', h('b', 'API keys encrypted. '), 'Locked to your Windows account with Windows protection (DPAPI).'))
          : h('div', warnIco(), h('span', h('b', 'API keys not encrypted. '), 'This system has no encryption service, so keys are only obscured.')),
        enc ? h('div', icon('check'), h('span', h('b', 'History encrypted. '), 'Chats and builds are stored encrypted, so copied files are unreadable on another PC or Windows account.'))
          : h('div', warnIco(), h('span', h('b', 'History not encrypted. '), 'This system has no encryption service.')),
        h('div', icon('check'), h('span', h('b', 'Sealed app. '), 'No web pages load inside Duet, no camera, microphone or location, no developer tools, and every request is checked.')),
        h('div', icon('check'), h('span', h('b', 'Safe building. '), 'The reviewer can only read. The builder cannot push to git, wipe the drive or run piped installers.'))));
      secSec.appendChild(h('div.row-between', h('div.txt', h('b', 'Secret guard'), h('span', 'Hides API keys, tokens, passwords and private keys before anything is sent to Claude or GPT.')), h('label.toggle', guardT)));
      secSec.appendChild(h('div.row-between', h('div.txt', h('b', 'Protect secret files'), h('span', 'Claude Code may not open .env, key or credential files in your projects. Codex runs in its own sandbox with no internet access.')), h('label.toggle', filesT)));

      // passcode
      const box = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', paddingTop: '6px', borderTop: '1px solid var(--line-soft)' } });
      if (!st.hasPasscode) {
        const a = h('input.input', { type: 'password', placeholder: 'New passcode (6+ characters)', autocomplete: 'new-password', style: { maxWidth: '260px' } });
        const b = h('input.input', { type: 'password', placeholder: 'Type it again', autocomplete: 'new-password', style: { maxWidth: '260px' } });
        const turnOn = async () => {
          if (a.value !== b.value) { toast('The two passcodes do not match.', true); return; }
          try { await window.duet.security.setPasscode('', a.value); toast('App lock is on'); renderSecurity(); } catch (e) { toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); }
        };
        box.appendChild(h('div.txt', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } }, h('b', { style: { fontSize: '13.5px' } }, 'App lock is off'), h('span', { style: { fontSize: '12.5px', color: 'var(--muted)' } }, 'Set a passcode so nobody can open Duet on your PC without it. Duet locks when you lock Windows, when the PC sleeps, and after the idle time you choose.')));
        box.appendChild(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, a, b, h('button.btn.primary', { on: { click: turnOn } }, icon('lock'), 'Turn on app lock')));
        box.appendChild(h('div', { style: { fontSize: '12.5px', color: 'var(--muted)' } }, 'If you forget it, delete security.json in %APPDATA%\\Duet to remove the lock. Your encrypted history stays protected by your Windows account.'));
      } else {
        const idle = h('select.select', { style: { width: '170px' } }, [[0, 'Never'], [1, 'After 1 minute'], [5, 'After 5 minutes'], [15, 'After 15 minutes'], [30, 'After 30 minutes'], [60, 'After 1 hour']].map(([v, l]) => h('option', { value: v, selected: v === st.autoLockMin }, l)));
        idle.addEventListener('change', async () => { await window.duet.security.setAutoLock(Number(idle.value)); flash.classList.add('on'); setTimeout(() => flash.classList.remove('on'), 1200); });
        box.appendChild(h('div.row-between', h('div.txt', h('b', 'App lock is on'), h('span', 'Also locks when you lock Windows or the PC sleeps. Ctrl+L locks it now.')),
          h('div', { style: { display: 'flex', gap: '8px' } }, h('button.btn', { on: { click: () => window.duet.security.lock() } }, icon('lock'), 'Lock now'))));
        box.appendChild(h('div.row-between', h('div.txt', h('b', 'Lock when idle')), idle));
        const cur = h('input.input', { type: 'password', placeholder: 'Current passcode', autocomplete: 'current-password' });
        const nw = h('input.input', { type: 'password', placeholder: 'New passcode', autocomplete: 'new-password' });
        const clean = (e) => e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        box.appendChild(h('details.more',
          h('summary', icon('chev'), 'Change or remove the passcode'),
          h('div.inner',
            h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, cur, nw,
              h('button.btn', { on: { click: async () => { try { await window.duet.security.setPasscode(cur.value, nw.value); toast('Passcode changed'); renderSecurity(); } catch (e) { toast(clean(e), true); } } } }, 'Change'),
              h('button.btn.danger', { on: { click: async () => { try { await window.duet.security.removePasscode(cur.value); toast('App lock turned off'); renderSecurity(); } catch (e) { toast(clean(e), true); } } } }, 'Turn off lock')),
            h('div', { style: { fontSize: '12.5px', color: 'var(--muted)' } }, 'To turn the lock off, type the current passcode only.'))));
      }
      secSec.appendChild(box);

      if (st.log && st.log.length) {
        secSec.appendChild(h('details.more',
          h('summary', icon('chev'), 'Security log'),
          h('div.inner', h('div.sec-log', st.log.map((l) => h('div', h('span', new Date(l.t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })), h('span', h('b', l.event), l.detail ? ` · ${l.detail}` : '')))))));
      }
    }
    renderSecurity();

    // ---------- chat defaults
    const S0 = App.state.settings;
    const lenSel = h('select.select', { style: { width: '200px' } }, [[2000, 'Short'], [4000, 'Normal'], [8000, 'Long'], [16000, 'Very long']].map(([v, l]) => h('option', { value: v, selected: v === S0.debate.maxTokens }, `${l} (${v / 1000}k tokens)`)));
    lenSel.addEventListener('change', () => save({ debate: { maxTokens: Number(lenSel.value) } }));
    page.appendChild(h('section.sec',
      h('h2', 'Chat'),
      h('div.row-between', h('div.txt', h('b', 'Answer length'), h('span', 'The most each answer can be. Longer allows detailed answers but can use more tokens.')), lenSel),
      h('div.row-between', h('div.txt', h('b', 'Default judge'), h('span', 'Writes the final answer in Debate mode and the draft in Writer + critic.')),
        seg([['claude', 'Claude'], ['gpt', 'GPT']], S0.debate.judge, (v) => save({ debate: { judge: v } })))));

    // ---------- build defaults
    const gitT = h('input', { type: 'checkbox', checked: S0.coding.autoGitInit });
    gitT.addEventListener('change', () => save({ coding: { autoGitInit: gitT.checked } }));
    const testIn = h('input.input.mono', { value: S0.coding.testCmd, placeholder: 'Detect automatically', style: { width: '280px' } });
    testIn.addEventListener('change', () => save({ coding: { testCmd: testIn.value.trim() } }));
    page.appendChild(h('section.sec',
      h('h2', 'Building'),
      h('div.row-between', h('div.txt', h('b', 'Create a git repo if needed'), h('span', 'Git is how Duet saves a checkpoint and undoes changes. It never touches your branches or commits unless you choose "Keep and commit".')), h('label.toggle', gitT)),
      h('div.row-between', h('div.txt', h('b', 'Default test command'), h('span', 'Used when a build does not set its own.')), testIn)));

    // ---------- appearance
    page.appendChild(h('section.sec',
      h('h2', 'Appearance'),
      h('div.row-between', h('div.txt', h('b', 'Theme')),
        seg([['dark', 'Dark'], ['light', 'Light']], S0.theme, async (v) => { document.documentElement.dataset.theme = v; await save({ theme: v }); }))));

    // ---------- token tips
    page.appendChild(h('section.sec',
      h('h2', 'How Duet keeps token use low'),
      h('div.tip',
        h('p', h('b', 'Smart mode '), 'checks first whether Claude and GPT already agree. If they do, you get the merged answer after 3 calls. If not, they only argue the points they disagree on, in short replies, instead of rewriting whole answers.'),
        h('p', h('b', 'Chat with API keys '), 'sends only your question and the answers, with a short system prompt. That is the cheapest way to get two opinions.'),
        h('p', h('b', 'Each review round is one call per model: '), 'the critique and the improved answer come back together, and rounds stop early when both agree.'),
        h('p', h('b', 'Building reuses each model\'s session, '), 'so the builder and reviewer do not re-read your project at every step. The reviewer gets the diff, not the whole codebase, and after the first review only the changes since it last looked. Failing tests go straight back to the builder without paying for a review.'),
        h('p', { style: { margin: 0 } }, h('b', 'Building by sign-in '), 'runs on your Claude and ChatGPT plans, so long coding sessions do not add a per-token bill.'))));

    page.appendChild(h('div', { style: { color: 'var(--faint)', fontSize: '12px' } }, `Duet ${App.state.version}`));

    scroll.appendChild(page);
    view.appendChild(scroll);
    root.appendChild(view);
    return ctrl;
  }

  window.SettingsView = { mount };
})();
