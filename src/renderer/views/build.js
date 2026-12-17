/* Build view: describe what to build, approve the plan, watch them work, keep or undo. */
(function () {
  'use strict';
  const { h, icon, md, copy, toast, confirmDialog, fmtTokens, autosize, dots, NAME, other, stripVerdict } = window.UI;

  const RUNNING = ['starting', 'planning', 'plan-review', 'checkpoint', 'building', 'testing', 'reviewing', 'fixing'];
  const STATUS_TEXT = {
    starting: 'Starting',
    planning: 'Planning',
    'plan-review': 'Checking the plan',
    'awaiting-plan': 'Waiting for your approval',
    checkpoint: 'Saving a checkpoint',
    building: 'Building',
    testing: 'Running tests',
    reviewing: 'Reviewing',
    fixing: 'Fixing review points',
    'awaiting-final': 'Ready for you',
    done: 'Finished',
    undone: 'Undone',
    stopped: 'Stopped',
    failed: 'Needs attention',
  };

  // ------------------------------------------------------------------ new build form
  function renderNew(root, ctrl) {
    const S = window.App.state;
    const c = S.settings.coding;
    let folder = S.settings.lastProject || '';
    let builder = c.builder;

    const view = h('div.view');
    const scroll = h('div.scroll');
    const form = h('div.build-new');

    form.appendChild(h('h1', 'Build something together'));
    form.appendChild(h('p.lead', 'One AI plans and writes the code, the other checks the plan and reviews every change. You approve the plan first, and you can undo everything at the end.'));

    const status = h('div');
    form.appendChild(status);

    // folder
    const pathEl = h('div.path', { class: folder ? 'set' : '' }, folder || 'No folder chosen');
    const pick = h('button.btn', { on: { click: async () => {
      const f = await window.duet.pickFolder();
      if (f) { folder = f; pathEl.textContent = f; pathEl.classList.add('set'); updateStart(); }
    } } }, icon('folder'), folder ? 'Change' : 'Choose folder');
    form.appendChild(h('div.field', h('div.lbl', 'Project folder'), h('div.folder-pick', pathEl, pick),
      h('div.hint', 'An empty folder is fine for a new project. Duet adds git to it if it has none, so changes can be undone.')));

    // request
    const req = h('textarea.textarea', { rows: 5, placeholder: 'For example: Make a Windows tool in Python that renames the photos in a folder by the date they were taken, with a dry-run option and tests.' });
    req.addEventListener('input', () => { autosize(req, 360); updateStart(); });
    req.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start(); });
    form.appendChild(h('div.field', h('label', 'What should they build or change?'), req));

    // roles
    const roles = h('div.roles');
    function renderRoles() {
      roles.innerHTML = '';
      for (const b of ['claude', 'gpt']) {
        roles.appendChild(h('button.role', { class: b === builder ? 'on' : '', on: { click: () => { builder = b; renderRoles(); } } },
          h('div.r1', h(`span.sw.${b}`, { style: { width: '10px', height: '10px', borderRadius: '50%', display: 'inline-block' } }), `${NAME[b]} builds, ${NAME[other(b)]} reviews`),
          h('div.r2', b === 'claude' ? 'Good default: Claude Code handles large multi-file changes well; Codex reviews defensively.' : 'Codex writes the code and Claude Code reviews it.')));
      }
    }
    renderRoles();
    form.appendChild(h('div.field', h('div.lbl', 'Who does what'), roles));

    // options
    const testIn = h('input.input.mono', { value: c.testCmd || '', placeholder: 'Leave blank to detect it (npm test, pytest, cargo test…)' });
    const maxR = h('select.select', [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: n === c.maxRounds }, `${n} round${n > 1 ? 's' : ''}`)));
    const planR = h('select.select', [0, 1, 2].map((n) => h('option', { value: n, selected: n === c.planReviewRounds }, n === 0 ? 'Skip the plan check' : `${n} check${n > 1 ? 's' : ''}`)));
    const cmds = h('input', { type: 'checkbox', checked: c.allowCommands });
    const more = h('details.more',
      h('summary', icon('chev'), 'More options'),
      h('div.inner',
        h('div.field', h('label', 'Test command'), testIn, h('div.hint', 'Runs after each build round. The reviewer sees the result, and failing tests send the work back for a fix.')),
        h('div.grid2',
          h('div.field', h('label', 'Fix rounds, at most'), maxR, h('div.hint', 'Build, test and review repeat until approved or this limit.')),
          h('div.field', h('label', 'Plan check'), planR, h('div.hint', 'The reviewer checks the plan before you see it.'))),
        h('label.toggle', cmds, h('span', h('b', 'Let the builder run commands'), h('br'), h('span', { style: { color: 'var(--muted)', fontSize: '12.5px' } }, 'Installing packages, building and testing. Turn off to allow file edits only.')))));
    form.appendChild(more);

    const startBtn = h('button.btn.primary', { on: { click: () => start() } }, icon('play'), 'Start planning');
    const reviewBtn = h('button.btn', { title: 'Both models review the uncommitted changes in this folder', on: { click: () => startReview() } }, icon('eye'), 'Review my uncommitted changes');
    form.appendChild(h('div.actions', startBtn, reviewBtn, h('span.grow'), h('span', { style: { fontSize: '12px', color: 'var(--faint)' } }, 'Ctrl+Enter to start')));

    function updateStart() {
      startBtn.disabled = !folder || !req.value.trim();
      reviewBtn.disabled = !folder;
    }
    updateStart();

    function renderStatus(cli) {
      status.innerHTML = '';
      if (!cli) { status.appendChild(h('div.callout.info', icon('info'), h('div.grow', 'Checking for Claude Code, Codex and git on this PC…'))); return; }
      const problems = [];
      for (const s of ['claude', 'gpt']) if (!cli[s].ok) problems.push(h('div', h('b', `${NAME[s]}: `), cli[s].message));
      if (!cli.git.found) problems.push(h('div', h('b', 'Git: '), 'not found. Install it from git-scm.com, then restart Duet.'));
      if (problems.length) {
        status.appendChild(h('div.callout', icon('alert'), h('div.grow', h('div', { style: { fontWeight: 650, marginBottom: '4px' } }, 'Building needs Claude Code, Codex and git on this PC.'), problems),
          h('button.btn.sm', { on: { click: async () => { renderStatus(null); renderStatus(await window.App.checkCli()); } } }, icon('refresh'), 'Check again')));
      }
    }
    renderStatus(S.cli);
    ctrl.onCli = renderStatus;

    async function start() {
      if (startBtn.disabled) return;
      const opts = {
        cwd: folder,
        request: req.value.trim(),
        builder,
        testCmd: testIn.value.trim(),
        maxRounds: Number(maxR.value),
        planReviewRounds: Number(planR.value),
        allowCommands: cmds.checked,
      };
      window.duet.settings.save({ coding: { builder, maxRounds: opts.maxRounds, planReviewRounds: opts.planReviewRounds, allowCommands: opts.allowCommands } });
      try {
        const st = await window.duet.task.create(opts);
        await window.App.refreshHistory();
        window.App.go('build', st.id);
      } catch (e) { toast(e.message, true); }
    }
    async function startReview() {
      if (!folder) return;
      try {
        const st = await window.duet.task.create({ cwd: folder, mode: 'review' });
        await window.App.refreshHistory();
        window.App.go('build', st.id);
      } catch (e) { toast(e.message, true); }
    }

    scroll.appendChild(form);
    view.appendChild(scroll);
    root.appendChild(view);
    setTimeout(() => req.focus(), 50);
  }

  // ------------------------------------------------------------------ diff viewer
  function parseDiff(patch) {
    const files = [];
    let cur = null;
    for (const line of String(patch || '').split('\n')) {
      if (line.startsWith('diff --git ')) {
        const m = line.match(/ b\/(.*)$/);
        cur = { path: m ? m[1] : line.slice(11), lines: [], add: 0, del: 0, binary: false };
        files.push(cur);
        continue;
      }
      if (!cur) continue;
      if (/^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename from|rename to|old mode|new mode)/.test(line)) {
        if (line.startsWith('new file')) cur.isNew = true;
        if (line.startsWith('deleted file')) cur.isDel = true;
        continue;
      }
      if (line.startsWith('Binary files')) { cur.binary = true; continue; }
      cur.lines.push(line);
      if (line.startsWith('+')) cur.add++;
      else if (line.startsWith('-')) cur.del++;
    }
    return files;
  }

  function renderDiff(diff) {
    const wrap = h('div');
    if (!diff || !diff.files || !diff.files.length) {
      wrap.appendChild(h('div.callout.info', icon('info'), h('div.grow', 'No changes yet.')));
      return wrap;
    }
    const files = parseDiff(diff.patch);
    const add = diff.files.reduce((a, f) => a + f.add, 0);
    const del = diff.files.reduce((a, f) => a + f.del, 0);
    wrap.appendChild(h('div.diff-sum', h('span', `${diff.files.length} file${diff.files.length > 1 ? 's' : ''} changed`), h('span.a', `+${add}`), h('span.d', `−${del}`)));
    const list = h('div.files');
    let budget = 6000; // lines rendered in total, to keep the view fast
    files.forEach((f, i) => {
      const det = h('details.dfile', { open: i < 6 });
      det.appendChild(h('summary', icon('chev'), h('span.p', f.path), f.isNew ? h('span.pill.ok', 'new') : null, f.isDel ? h('span.pill.fail', 'deleted') : null, h('span.a', `+${f.add}`), h('span.d', `−${f.del}`)));
      const code = h('div.dcode');
      if (f.binary) code.appendChild(h('div.dl', h('span.ln'), h('span.tx', 'Binary file')));
      let oldN = 0;
      let newN = 0;
      for (const l of f.lines) {
        if (budget-- <= 0) { code.appendChild(h('div.dl.hunk', h('span.ln'), h('span.tx', '… more lines not shown'))); break; }
        if (l.startsWith('@@')) {
          const m = l.match(/@@ -(\d+)(?:,\d+)? \+(\d+)/);
          if (m) { oldN = Number(m[1]); newN = Number(m[2]); }
          code.appendChild(h('div.dl.hunk', h('span.ln'), h('span.tx', l)));
        } else if (l.startsWith('+')) {
          code.appendChild(h('div.dl.add', h('span.ln', newN++), h('span.tx', l)));
        } else if (l.startsWith('-')) {
          code.appendChild(h('div.dl.del', h('span.ln', oldN++), h('span.tx', l)));
        } else if (l.startsWith('\\')) {
          code.appendChild(h('div.dl', h('span.ln'), h('span.tx', l)));
        } else if (l !== '' || oldN) {
          oldN++;
          code.appendChild(h('div.dl', h('span.ln', newN++), h('span.tx', l)));
        }
      }
      det.appendChild(code);
      list.appendChild(det);
    });
    wrap.appendChild(list);
    return wrap;
  }

  // ------------------------------------------------------------------ task view
  async function renderTask(root, ctrl, id) {
    let t = await window.duet.task.get(id);
    if (!t) { toast('That build could not be found.', true); renderNew(root, ctrl); return; }
    let tab = null;
    let editing = false;
    let followLive = true;

    const view = h('div.view');
    const head = h('div.task-head');
    const body = h('div.task-body');
    const main = h('div.task-main');
    const tabs = h('div.tabs');
    const tabBody = h('div.tab-body');
    const planBar = h('div');
    const live = h('div.live');
    const feed = h('div.live-feed');
    const final = h('div');

    main.appendChild(tabs);
    main.appendChild(tabBody);
    main.appendChild(planBar);
    const liveHead = h('div.live-head', 'Live activity', h('span.grow'));
    live.appendChild(liveHead);
    live.appendChild(feed);
    body.appendChild(main);
    body.appendChild(live);
    view.appendChild(head);
    view.appendChild(body);
    view.appendChild(final);
    root.appendChild(view);

    feed.addEventListener('scroll', () => { followLive = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80; });
    // Keep the newest activity in view when the panel changes size (e.g. the final bar appears).
    const ro = new ResizeObserver(() => { if (followLive) feed.scrollTop = feed.scrollHeight; });
    ro.observe(feed);
    ctrl.unmount = () => ro.disconnect();

    const isRunning = () => RUNNING.includes(t.status);

    // ---- head + stepper
    function stepsFor() {
      if (t.mode === 'review') return [{ k: 'review', label: 'Both review', who: 'both' }, { k: 'done', label: 'Done', who: 'you' }];
      const s = [{ k: 'plan', label: 'Plan', who: t.builder }];
      if (t.opts.planReviewRounds > 0) s.push({ k: 'check', label: 'Check plan', who: t.reviewer });
      s.push({ k: 'approve', label: 'Your approval', who: 'you' });
      s.push({ k: 'build', label: 'Build', who: t.builder });
      if (t.opts.testCmd) s.push({ k: 'test', label: 'Test', who: 'tests' });
      s.push({ k: 'review', label: 'Review', who: t.reviewer });
      s.push({ k: 'final', label: 'Keep or undo', who: 'you' });
      return s;
    }
    function currentStep() {
      if (t.mode === 'review') return t.status === 'done' ? 'done' : 'review';
      const map = { starting: 'plan', planning: 'plan', 'plan-review': 'check', 'awaiting-plan': 'approve', checkpoint: 'build', building: 'build', fixing: 'build', testing: 'test', reviewing: 'review', 'awaiting-final': 'final', done: 'END', undone: 'END' };
      if (map[t.status]) return map[t.status];
      if (t.checkpoint) return 'final';
      return t.plan ? 'approve' : 'plan';
    }
    function renderHead() {
      head.innerHTML = '';
      const stLabel = STATUS_TEXT[t.status] || t.status;
      const pillCls = isRunning() ? 'live' : ['awaiting-plan', 'awaiting-final'].includes(t.status) ? 'neutral' : t.status === 'failed' ? 'fail' : t.status === 'done' ? 'ok' : 'neutral';
      const row = h('div.row1',
        h('h1', { title: t.request || t.title }, t.mode === 'review' ? 'Review of uncommitted changes' : t.title),
        h('button.folder', { title: 'Open folder', on: { click: () => window.duet.openPath(t.cwd) } }, icon('folder'), h('span', t.cwd)),
        h(`span.pill.${pillCls}`, stLabel));
      if (isRunning()) row.appendChild(h('button.btn.sm.danger', { on: { click: () => window.duet.task.action(t.id, 'stop') } }, icon('stop'), 'Stop'));
      head.appendChild(row);

      const steps = stepsFor();
      const cur = currentStep();
      const idx = cur === 'END' ? steps.length : steps.findIndex((s) => s.k === cur);
      const failed = t.status === 'failed' || t.status === 'stopped';
      const stepper = h('div.stepper');
      steps.forEach((s, i) => {
        if (i) stepper.appendChild(h('span.stp-line', { class: i <= idx ? 'done' : '' }));
        const cls = i < idx ? 'done' : i === idx ? `now ${failed ? 'fail' : (s.who === 'you' ? 'you' : s.who === 'both' || s.who === 'tests' ? '' : s.who)}` : '';
        stepper.appendChild(h('span.stp', { class: cls }, h('span.n', i < idx ? '✓' : String(i + 1)), s.label,
          s.who === 'claude' || s.who === 'gpt' ? h('span', { style: { color: `var(--${s.who})`, fontSize: '11.5px', fontWeight: 600 } }, NAME[s.who]) : null));
      });
      head.appendChild(stepper);
    }

    // ---- tabs
    function defaultTab() {
      if (t.mode === 'review') return t.status === 'done' ? 'reviews' : 'changes';
      if (['awaiting-final', 'done', 'undone'].includes(t.status)) return 'changes';
      if (t.rounds && t.rounds.length) return 'rounds';
      return 'plan';
    }
    function renderTabs() {
      if (!tab) tab = defaultTab();
      tabs.innerHTML = '';
      const list = t.mode === 'review'
        ? [['reviews', 'Reviews'], ['changes', 'Changes', t.diff && t.diff.files.length]]
        : [['plan', 'Plan'], ['rounds', 'Build rounds', t.rounds && t.rounds.length], ['changes', 'Changes', t.diff && t.diff.files.length]];
      for (const [k, label, n] of list) {
        tabs.appendChild(h('button.tab', { class: tab === k ? 'on' : '', on: { click: () => { tab = k; renderTabs(); renderTabBody(); } } }, label, n ? h('span.cnt', n) : null));
      }
    }

    function renderTabBody() {
      const keep = tabBody.scrollTop;
      tabBody.innerHTML = '';
      planBar.innerHTML = '';
      if (tab === 'plan') renderPlan();
      else if (tab === 'rounds') renderRounds();
      else if (tab === 'changes') { if (secretWarn()) tabBody.appendChild(secretWarn()); tabBody.appendChild(renderDiff(t.diff)); }
      else if (tab === 'reviews') renderReviews();
      tabBody.scrollTop = keep;
    }

    function renderPlan() {
      if (t.error && !t.plan) tabBody.appendChild(h('div.callout.err', icon('alert'), h('div.grow', t.error)));
      if (!t.plan) {
        tabBody.appendChild(h('div.waiting', { style: { display: 'flex', gap: '10px', alignItems: 'center', color: 'var(--muted)' } },
          isRunning() ? dots() : null, isRunning() ? `${NAME[t.builder]} is reading the project and writing a plan…` : 'No plan yet.'));
        if (!isRunning()) planBar.appendChild(h('div.plan-actions', h('div.row', h('button.btn.primary', { on: { click: () => window.duet.task.action(t.id, 'retryPlan') } }, icon('refresh'), 'Try planning again'))));
        return;
      }
      const editable = t.status === 'awaiting-plan';
      let ta = null;
      if (editing && editable) {
        ta = h('textarea.textarea.mono', { value: t.plan, style: { minHeight: '420px' } });
        tabBody.appendChild(ta);
      } else {
        tabBody.appendChild(md(t.plan));
      }
      if (t.planNotes && t.planNotes.length) {
        tabBody.appendChild(h('h3', { style: { font: '650 14px/1.3 var(--font-ui)', margin: '26px 0 10px' } }, `${NAME[t.reviewer]}'s check of the plan`));
        for (const n of t.planNotes) {
          tabBody.appendChild(h('div.note-card',
            h('div.hd', h(`span.nm.${t.reviewer}`, NAME[t.reviewer]), h('span', `Check ${n.round}`), h(`span.pill.${n.verdict === 'APPROVE' ? 'approve' : 'changes'}`, n.verdict === 'APPROVE' ? 'Approved' : 'Asked for changes')),
            md(stripVerdict(n.text), 'small')));
        }
      }
      if (editable) {
        const fb = h('input.input', { placeholder: `Ask ${NAME[t.builder]} to change the plan…` });
        const sendFb = () => { if (!fb.value.trim()) return; window.duet.task.action(t.id, 'revisePlan', { feedback: fb.value.trim() }); editing = false; };
        fb.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendFb(); });
        planBar.appendChild(h('div.plan-actions',
          h('div.row',
            h('span.waiting-you', h('span.sw'), 'Your turn: approve the plan to start building'),
            h('span', { style: { flex: 1 } }),
            h('button.btn', { on: { click: () => { editing = !editing; renderTabBody(); } } }, icon(editing ? 'eye' : 'edit'), editing ? 'Preview' : 'Edit plan'),
            h('button.btn.primary', { on: { click: () => { const plan = ta ? ta.value : undefined; editing = false; window.duet.task.action(t.id, 'approvePlan', { plan }); } } }, icon('check'), 'Approve and build')),
          h('div.row', fb, h('button.btn', { on: { click: sendFb } }, 'Request changes'))));
      }
    }

    function renderRounds() {
      if (t.summary && !(t.rounds && t.rounds.length)) tabBody.appendChild(h('div.note-card', h('div.hd', h(`span.nm.${t.builder}`, NAME[t.builder]), 'Build summary'), md(t.summary, 'small')));
      if (!t.rounds || !t.rounds.length) {
        if (!t.summary) tabBody.appendChild(h('div', { style: { color: 'var(--muted)' } }, isRunning() && t.status !== 'planning' ? h('span', { style: { display: 'inline-flex', gap: '10px', alignItems: 'center' } }, dots(), `${NAME[t.builder]} is building. Follow along on the right.`) : 'Build rounds appear here after you approve the plan.'));
        return;
      }
      for (const r of [...t.rounds].reverse()) {
        const card = h('div.round-card');
        const verdict = r.review ? r.review.verdict : '';
        card.appendChild(h('div.hd', h('h3', `Round ${r.n}`), h('span.grow'),
          r.tests ? h(`span.pill.${r.tests.ok ? 'ok' : 'fail'}`, r.tests.ok ? 'Tests pass' : 'Tests fail') : null,
          verdict === 'SKIPPED' ? h('span.pill.neutral', 'Review skipped')
            : verdict ? h(`span.pill.${verdict === 'APPROVE' ? 'approve' : verdict === 'CHANGES' ? 'changes' : 'neutral'}`, verdict === 'APPROVE' ? `${NAME[t.reviewer]} approved` : verdict === 'CHANGES' ? `${NAME[t.reviewer]} asked for changes` : 'Reviewed') : h('span.pill.live', 'In progress')));
        if (r.summary) card.appendChild(h('div', h('div', { style: { fontSize: '12.5px', color: 'var(--muted)', marginBottom: '4px' } }, h('b', { style: { color: `var(--${t.builder})` } }, NAME[t.builder]), r.n === 1 ? ' built it' : ' made fixes'), md(r.summary, 'small')));
        if (r.tests) {
          const det = h('details', h('summary', { style: { cursor: 'pointer', fontSize: '12.5px', color: 'var(--muted)' } }, `Test output: ${r.tests.cmd}`), h('pre.out', r.tests.output || '(no output)'));
          det.open = !r.tests.ok;
          card.appendChild(det);
        }
        if (r.review && r.review.verdict === 'SKIPPED') card.appendChild(h('div', { style: { fontSize: '12.5px', color: 'var(--muted)' } }, 'The tests failed, so the builder fixed them first and the review waited for the next round. This saves tokens.'));
        else if (r.review) card.appendChild(h('div', h('div', { style: { fontSize: '12.5px', color: 'var(--muted)', marginBottom: '4px' } }, h('b', { style: { color: `var(--${t.reviewer})` } }, NAME[t.reviewer]), r.review.incremental ? "'s review of the latest fixes" : "'s review"), md(stripVerdict(r.review.text), 'small')));
        tabBody.appendChild(card);
      }
    }

    function renderReviews() {
      if (!t.reviews) {
        tabBody.appendChild(h('div', { style: { color: 'var(--muted)', display: 'flex', gap: '10px', alignItems: 'center' } }, dots(), 'Both are reviewing your changes…'));
        return;
      }
      if (!t.reviews.claude && !t.reviews.gpt) { tabBody.appendChild(h('div.callout.info', icon('info'), h('div.grow', 'There were no uncommitted changes to review.'))); return; }
      for (const s of ['claude', 'gpt']) {
        const r = t.reviews[s];
        if (!r) continue;
        const pill = r.verdict === 'APPROVE' ? h('span.pill.approve', 'Looks good') : r.verdict === 'CHANGES' ? h('span.pill.changes', 'Found problems') : r.verdict === 'ERROR' ? h('span.pill.fail', 'Error') : null;
        tabBody.appendChild(h('div.note-card', h('div.hd', h(`span.nm.${s}`, NAME[s]), pill, h('span', { style: { flex: 1 } }), h('button.btn.sm.icon.ghost', { title: 'Copy', on: { click: (e) => copy(r.text, e.currentTarget) } }, icon('copy'))), md(stripVerdict(r.text || ''), 'small')));
      }
    }

    // ---- live feed
    let lastSpeech = null;
    const cmdEls = new Map();
    function addEntry(e, batch) {
      const side = e.side || '';
      if (e.kind === 'delta' || e.kind === 'text') {
        if (!e.text || !e.text.trim() && e.kind === 'text') return;
        if (lastSpeech && lastSpeech.key === `${side}|${e.step}`) {
          lastSpeech.el.textContent += e.kind === 'text' ? `\n\n${e.text}` : e.text;
        } else {
          const sp = h('div.speech', { title: 'Click to expand', on: { click: () => sp.classList.toggle('full') } }, e.text);
          feed.appendChild(h('div.ev', { class: side }, h('span.d'), h('div.b', sp)));
          lastSpeech = { key: `${side}|${e.step}`, el: sp };
        }
        return scrollFeed(batch);
      }
      lastSpeech = null;
      let row = null;
      switch (e.kind) {
        case 'start':
          row = h('div.ev.start', { class: side }, h('span.d'), h('div.b', `${NAME[side] || ''} · ${e.text}`));
          break;
        case 'end':
          row = h('div.ev', { class: side }, h('span.d', { style: { background: 'transparent' } }), h('div.b', { style: { color: 'var(--faint)', fontSize: '12px' } }, 'Done'));
          break;
        case 'tool':
          row = h('div.ev', { class: side }, h('span.d'), h('div.b', h('b', e.name), ' ', e.detail ? h('code', String(e.detail).slice(0, 160)) : null));
          break;
        case 'cmd': {
          const key = `${side}|${e.command}`;
          if (e.done && cmdEls.has(key)) {
            const b = cmdEls.get(key);
            b.appendChild(h('span', { style: { color: e.exitCode === 0 ? 'var(--ok)' : 'var(--danger)', marginLeft: '6px', fontSize: '12px' } }, e.exitCode === 0 ? 'ok' : `exit ${e.exitCode}`));
            if (e.output && e.exitCode !== 0) b.appendChild(h('pre', e.output));
            cmdEls.delete(key);
            return;
          }
          const b = h('div.b', h('b', 'Ran '), h('code', String(e.command).slice(0, 200)));
          row = h('div.ev', { class: side }, h('span.d'), b);
          if (!e.done) cmdEls.set(key, b);
          else if (e.output && e.exitCode !== 0) b.appendChild(h('pre', e.output));
          break;
        }
        case 'file':
          row = h('div.ev', { class: side }, h('span.d'), h('div.b', h('b', e.change === 'add' ? 'Created ' : e.change === 'delete' ? 'Deleted ' : 'Changed '), h('code', e.path)));
          break;
        case 'thinking':
          return;
        case 'status':
          row = h('div.ev', { class: side }, h('span.d', { style: { background: 'transparent' } }), h('div.b', { style: { fontSize: '12.5px' } }, e.text));
          break;
        case 'warn':
          row = h('div.ev', { class: side }, h('span.d'), h('div.b', { style: { color: 'var(--faint)', fontSize: '12.5px' } }, e.text));
          break;
        case 'error':
          row = h('div.ev.err', h('span.d', { style: { background: 'var(--danger)' } }), h('div.b', e.text));
          break;
        case 'test-start':
          row = h('div.ev.start', h('span.d'), h('div.b', 'Running tests ', h('code', e.text)));
          break;
        case 'test-end':
          row = h('div.ev', { class: e.ok ? 'ok' : 'err' }, h('span.d', { style: { background: e.ok ? 'var(--ok)' : 'var(--danger)' } }), h('div.b', e.ok ? 'Tests pass' : 'Tests fail', e.ok ? null : h('pre', e.text)));
          break;
        default:
          return;
      }
      feed.appendChild(row);
      scrollFeed(batch);
    }
    function scrollFeed(batch) { if (!batch && followLive) feed.scrollTop = feed.scrollHeight; }
    function renderFeed(entries) {
      feed.innerHTML = '';
      lastSpeech = null;
      cmdEls.clear();
      const list = entries.slice(-900);
      if (entries.length > list.length) feed.appendChild(h('div.ev', h('span.d', { style: { background: 'transparent' } }), h('div.b', { style: { fontSize: '12px' } }, `${entries.length - list.length} earlier events hidden`)));
      for (const e of list) addEntry(e, true);
      if (!list.length) feed.appendChild(h('div', { style: { color: 'var(--faint)', fontSize: '13px', padding: '4px' } }, 'Activity from both models shows up here as they work.'));
      feed.scrollTop = feed.scrollHeight;
    }
    function renderUsage() {
      liveHead.querySelectorAll('.usage').forEach((x) => x.remove());
      for (const s of ['claude', 'gpt']) {
        const u = t.usage && t.usage[s];
        if (u && (u.input || u.output)) {
          liveHead.appendChild(h('span.usage', { title: 'Tokens in / out', style: { fontWeight: 500, fontSize: '12px', color: 'var(--faint)' } },
            h('span', { style: { color: `var(--${s})` } }, '● '), `${fmtTokens(u.input)} / ${fmtTokens(u.output)}`));
        }
      }
    }

    function secretWarn() {
      const hits = t.secretHits || [];
      if (!hits.length) return null;
      const list = hits.slice(0, 5).map((x) => `${x.file}:${x.line} (${x.type})`).join(', ');
      return h('div.warn-bar', { style: { marginBottom: '14px' } }, icon('key'),
        h('div', h('b', `Possible secret in the new code. `), `Check before you commit: ${list}${hits.length > 5 ? ` and ${hits.length - 5} more` : ''}. Move secrets to a .env file that git ignores.`));
    }

    // ---- final bar
    function renderFinal() {
      final.innerHTML = '';
      if (t.mode === 'review') return;
      const bar = h('div.final-bar');
      if (t.status === 'awaiting-final') {
        const last = t.rounds && t.rounds[t.rounds.length - 1];
        const approved = last && last.review && last.review.verdict !== 'CHANGES' && (!last.tests || last.tests.ok);
        let msg;
        if (t.error) msg = h('span', { style: { color: 'var(--danger)' } }, `Stopped with a problem: ${t.error}`);
        else if (approved) msg = h('span', `${NAME[t.reviewer]} approved the changes${last.tests ? ' and the tests pass' : ''}. Keep them or undo.`);
        else if (last) msg = h('span', 'Some review points or failing tests are still open. Check the Build rounds tab before keeping the changes.');
        else msg = h('span', 'Work stopped part way. Check the changes, then keep or undo them.');
        bar.appendChild(h('div.status-line', h('span.sw', { style: { width: '9px', height: '9px', borderRadius: '50%', background: approved ? 'var(--ok)' : 'var(--claude)', display: 'inline-block' } }), msg));
        if (secretWarn()) bar.appendChild(secretWarn());

        const commitMsg = h('input.input', { value: t.title, placeholder: 'Commit message' });
        bar.appendChild(h('div.row',
          h('button.btn.primary', { on: { click: () => window.duet.task.action(t.id, 'keep') } }, icon('check'), 'Keep changes'),
          commitMsg,
          h('button.btn', { on: { click: () => window.duet.task.action(t.id, 'commit', { message: commitMsg.value }) } }, icon('commit'), 'Keep and commit'),
          h('span.grow'),
          h('button.btn.danger', { on: { click: async () => {
            const yes = await confirmDialog({ title: 'Undo everything from this build?', body: 'Your folder goes back to exactly how it was before the build started. New files are removed. This cannot be undone.', ok: 'Undo everything', danger: true });
            if (yes) window.duet.task.action(t.id, 'undo');
          } } }, icon('undo'), 'Undo everything')));
        const more = h('input.input', { placeholder: `Ask for more changes, for example "add a --verbose flag"` });
        const sendMore = () => { if (more.value.trim()) window.duet.task.action(t.id, 'more', { text: more.value.trim() }); };
        more.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendMore(); });
        bar.appendChild(h('div.row', more, h('button.btn', { on: { click: sendMore } }, 'Send to ', NAME[t.builder])));
      } else if (t.status === 'failed' || t.status === 'stopped') {
        bar.appendChild(h('div.status-line', icon('alert'), h('span', { style: { color: t.status === 'failed' ? 'var(--danger)' : 'var(--muted)' } }, t.error || 'Stopped before anything was built.')));
        bar.appendChild(h('div.row',
          h('button.btn.primary', { on: { click: () => window.duet.task.action(t.id, 'retryPlan') } }, icon('refresh'), 'Start again'),
          h('button.btn', { on: { click: () => window.App.go('settings') } }, icon('settings'), 'Open Settings')));
      } else if (t.status === 'done' || t.status === 'undone') {
        bar.appendChild(h('div.status-line', icon(t.status === 'done' ? 'check' : 'undo'),
          t.status === 'undone' ? 'All changes from this build were undone.' : t.committed ? `Kept and committed (${t.committed.slice(0, 8)}).` : 'Changes kept in your folder.'));
      } else {
        return;
      }
      final.appendChild(bar);
    }

    function renderAll(entriesToo) {
      renderHead();
      renderTabs();
      renderTabBody();
      renderFinal();
      renderUsage();
      if (entriesToo) renderFeed(t.log || []);
    }

    ctrl.onTaskState = (s) => {
      if (s.id !== t.id) return;
      const prevStatus = t.status;
      const log = t.log;
      t = { ...s, log };
      if (prevStatus !== t.status) {
        if (t.status === 'awaiting-plan') tab = 'plan';
        else if (t.status === 'awaiting-final') tab = 'changes';
        else if (t.status === 'building' && tab === 'plan') tab = 'rounds';
        if (t.status !== 'awaiting-plan') editing = false;
      }
      if (editing) { renderHead(); renderUsage(); return; } // keep the user's unsaved edits
      renderAll(false);
    };
    ctrl.onTaskLog = ({ id: tid, entry }) => {
      if (tid !== t.id) return;
      t.log = t.log || [];
      t.log.push(entry);
      if (feed.firstChild && !feed.firstChild.classList.contains('ev')) feed.innerHTML = '';
      addEntry(entry, false);
    };

    renderAll(true);
  }

  async function mount(root, id) {
    const ctrl = { unmount() {} };
    if (id) await renderTask(root, ctrl, id);
    else renderNew(root, ctrl);
    return ctrl;
  }

  window.BuildView = { mount };
})();
