/* Chat view: ask once, watch Claude and GPT answer, review each other, and agree. */
(function () {
  'use strict';
  const { h, icon, md, setMd, copy, toast, fmtTokens, autosize, dots, rafBatch, NAME, other } = window.UI;

  const MODES = [
    { id: 'smart', label: 'Smart', hint: 'Both answer; they only debate the points they disagree on' },
    { id: 'quick', label: 'Quick compare', hint: 'Both answer side by side' },
    { id: 'debate', label: 'Deep debate', hint: 'Full review of each other\'s answers, then one verdict' },
    { id: 'critic', label: 'Writer + critic', hint: 'One writes, the other critiques, the writer revises' },
  ];
  const EXAMPLES = [
    { q: 'Is it worth learning Rust if I already know Python well? Give me an honest yes or no.', m: 'smart' },
    { q: 'Write a SQL query that finds customers who placed at least one order in every month of this year. Explain edge cases.', m: 'smart' },
    { q: 'Explain how HTTPS keeps my password safe when I log in, step by step.', m: 'quick' },
    { q: 'Write a short, friendly welcome message for new members of a coding club.', m: 'critic' },
  ];
  const liveChats = new Set();

  function phaseText(turn) {
    const judge = NAME[turn.judge] || 'The judge';
    switch (turn.phase) {
      case 'answer': return 'Both are answering on their own';
      case 'review': {
        const r = Math.max(1, ...turn.steps.filter((s) => s.kind === 'review').map((s) => s.round));
        return `Reviewing each other's answers, round ${r}`;
      }
      case 'verdict': return `${judge} is weighing both answers`;
      case 'check': return `${judge} is checking where they agree`;
      case 'settle': return 'Both are defending the points they disagree on';
      case 'draft': return `${judge} is writing the draft`;
      case 'critique': return `${NAME[other(turn.judge)]} is critiquing the draft`;
      case 'revise': return `${judge} is revising`;
      default: return 'Working';
    }
  }

  async function mount(root, chatId) {
    const S = window.App.state;
    const ctrl = {
      chatId: chatId || null,
      chat: null,
      stepEls: new Map(), // step id -> { el, text, schedule }
      turnEls: new Map(), // turn id -> element
      processOpen: new Map(),
    };

    if (chatId) {
      ctrl.chat = await window.duet.history.load(chatId);
      if (!ctrl.chat) { toast('That chat could not be found.', true); ctrl.chatId = null; }
    }
    const view = h('div.view');
    const head = h('div.chat-head');
    const scroll = h('div.scroll');
    const thread = h('div.thread');
    const inner = h('div.thread-inner');
    thread.appendChild(inner);
    scroll.appendChild(thread);

    // ---------- composer
    const d = S.settings.debate;
    let mode = d.mode;
    let rounds = d.rounds;
    let judge = d.judge;
    const ta = h('textarea', { rows: 1, placeholder: 'Ask anything. Claude and GPT will work it out together…', 'aria-label': 'Your question' });
    const sendBtn = h('button.send', { title: 'Send (Enter)', disabled: true }, icon('send'));
    const modeSeg = h('div.seg', { role: 'radiogroup', 'aria-label': 'Mode' });
    const roundsSel = h('select', { 'aria-label': 'Review rounds' }, [1, 2, 3].map((n) => h('option', { value: n, selected: n === rounds }, `${n} round${n > 1 ? 's' : ''}`)));
    const judgeSel = h('select', { 'aria-label': 'Judge' }, ['claude', 'gpt'].map((s) => h('option', { value: s, selected: s === judge }, NAME[s])));
    const roundsOpt = h('label.opt', 'Review', roundsSel);
    const judgeLbl = h('span');
    const judgeOpt = h('label.opt', judgeLbl, judgeSel);
    const hint = h('div.composer-hint');

    function renderModes() {
      modeSeg.innerHTML = '';
      for (const m of MODES) {
        modeSeg.appendChild(h('button', { class: m.id === mode ? 'on' : '', title: m.hint, role: 'radio', 'aria-checked': String(m.id === mode), on: { click: () => { mode = m.id; persist(); renderModes(); } } }, m.label));
      }
      roundsOpt.style.display = mode === 'debate' ? '' : 'none';
      judgeOpt.style.display = mode === 'quick' ? 'none' : '';
      judgeLbl.textContent = mode === 'critic' ? 'Writer' : 'Judge';
      const calls = mode === 'quick' ? '2' : mode === 'critic' ? '3' : mode === 'smart' ? '3 to 6 short' : String(3 + 2 * rounds);
      hint.textContent = `${MODES.find((x) => x.id === mode).hint}. ${calls} model calls. Enter to send, Shift+Enter for a new line.`;
    }
    function persist() { window.duet.settings.save({ debate: { mode, rounds, judge } }).then((s) => { S.settings = s; }); }
    roundsSel.addEventListener('change', () => { rounds = Number(roundsSel.value); persist(); renderModes(); });
    judgeSel.addEventListener('change', () => { judge = judgeSel.value; persist(); });

    const composer = h('div.composer', ta, h('div.composer-bar', modeSeg, roundsOpt, judgeOpt, h('span.grow'), sendBtn));
    const composerWrap = h('div.composer-wrap', composer, hint);

    ta.addEventListener('input', () => { autosize(ta); sendBtn.disabled = !ta.value.trim() && !isRunning(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!isRunning()) send(); }
    });
    sendBtn.addEventListener('click', () => { if (isRunning()) stop(); else send(); });

    function isRunning() {
      return !!(ctrl.chat && ctrl.chat.turns.some((t) => t.status === 'running' && liveChats.has(ctrl.chat.id)));
    }
    function updateSend() {
      const run = isRunning();
      sendBtn.classList.toggle('stop', run);
      sendBtn.innerHTML = '';
      sendBtn.appendChild(icon(run ? 'stop' : 'send'));
      sendBtn.title = run ? 'Stop' : 'Send (Enter)';
      sendBtn.disabled = !run && !ta.value.trim();
    }

    async function send(text) {
      const q = (text || ta.value).trim();
      if (!q) return;
      ta.value = '';
      autosize(ta);
      if (S.settings.guard && S.settings.guard.redact) {
        try {
          const scan = await window.duet.secrets.scan(q);
          if (scan.found.length) toast(`Secret guard: hid ${scan.found.map((f) => `${f.count} ${f.type}`).join(', ')} before sending. It stays only on this PC.`);
        } catch { /* scanning is best effort; sending still redacts */ }
      }
      try {
        const r = await window.duet.debate.run({ chatId: ctrl.chatId, question: q, mode, rounds, judge });
        liveChats.add(r.chatId);
        if (!ctrl.chat) {
          ctrl.chat = { id: r.chatId, title: r.title, turns: [] };
          ctrl.chatId = r.chatId;
          window.App.setCurrent(r.chatId);
          window.App.refreshHistory();
        }
        ctrl.chat.turns.push(r.turn);
        renderAll();
        scrollToBottom(true);
      } catch (e) {
        toast(e.message, true);
      }
      updateSend();
    }

    function stop() { if (ctrl.chatId) window.duet.debate.stop(ctrl.chatId); }

    // ---------- rendering
    function renderHead() {
      head.innerHTML = '';
      if (!ctrl.chat) { head.style.display = 'none'; return; }
      head.style.display = '';
      head.appendChild(h('h1', ctrl.chat.title));
    }

    function renderEmpty() {
      const ready = { claude: window.App.isReady('claude'), gpt: window.App.isReady('gpt') };
      const wrap = h('div.empty');
      wrap.appendChild(h('div.duo', window.UI.mark()));
      wrap.appendChild(h('h1', 'Ask once. Claude and GPT work it out together.'));
      wrap.appendChild(h('p', 'Both answer on their own, check each other\'s work, and a judge writes the final answer. You see where they agreed and where they didn\'t.'));
      if (S.settings && S.cli && (!ready.claude || !ready.gpt)) {
        const missing = ['claude', 'gpt'].filter((s) => !ready[s]).map((s) => NAME[s]).join(' and ');
        wrap.appendChild(h('div.callout', icon('info'),
          h('div.grow', h('b', `${missing} ${missing.includes('and') ? 'are' : 'is'} not connected yet. `), 'Add an API key, or sign in to Claude Code and Codex on this PC.'),
          h('button.btn.sm', { on: { click: () => window.App.go('settings') } }, 'Open Settings')));
      }
      const ex = h('div.examples');
      for (const e of EXAMPLES) {
        ex.appendChild(h('button.example', { on: { click: () => { mode = e.m; renderModes(); persist(); ta.value = e.q; autosize(ta); updateSend(); ta.focus(); } } },
          h('span', e.q), h('span.m', MODES.find((m) => m.id === e.m).label)));
      }
      wrap.appendChild(ex);
      return wrap;
    }

    function renderAll() {
      renderHead();
      inner.innerHTML = '';
      ctrl.stepEls.clear();
      ctrl.turnEls.clear();
      if (!ctrl.chat || !ctrl.chat.turns.length) {
        thread.style.display = 'none';
        const old = scroll.querySelector('.empty');
        if (old) old.remove();
        scroll.appendChild(renderEmpty());
      } else {
        thread.style.display = '';
        const e = scroll.querySelector('.empty');
        if (e) e.remove();
        for (const t of ctrl.chat.turns) {
          const el = renderTurn(t);
          ctrl.turnEls.set(t.id, el);
          inner.appendChild(el);
        }
      }
      updateSend();
    }

    function rerenderTurn(turn) {
      const old = ctrl.turnEls.get(turn.id);
      const el = renderTurn(turn);
      ctrl.turnEls.set(turn.id, el);
      if (old) old.replaceWith(el); else inner.appendChild(el);
    }

    function stepCard(step, opts = {}) {
      const side = step.side;
      const card = h(`div.ans.${side}`);
      const headBits = [h('span.nm', NAME[side]), h('span', opts.label || '')];
      if (step.verdict && step.verdict !== 'UNKNOWN') headBits.push(h(`span.pill.${step.verdict.toLowerCase()}`, step.verdict === 'AGREE' ? 'Agrees' : 'Disagrees'));
      headBits.push(h('span.grow'));
      if (step.status === 'done' && step.text) headBits.push(h('button.btn.sm.icon.ghost', { title: 'Copy', on: { click: (e) => copy(opts.copyText || step.text, e.currentTarget) } }, icon('copy')));
      card.appendChild(h('div.ans-head', headBits));

      if (step.status === 'error' || step.status === 'stopped') {
        if (step.text) card.appendChild(md(step.text));
        card.appendChild(h('div.err', step.status === 'stopped' ? 'Stopped.' : step.error || 'Something went wrong.'));
        return card;
      }
      if (step.status === 'running' && !step.text) {
        card.appendChild(h('div.waiting', dots(), opts.waiting || 'Thinking'));
      }
      if (opts.parsed && step.status === 'done') {
        if (step.critique) card.appendChild(h('div.crit', md(step.critique, 'small')));
        const imp = md(step.improved || step.text);
        imp.style.display = 'none';
        const tog = h('button.sub-toggle', { on: { click: () => { const show = imp.style.display === 'none'; imp.style.display = show ? '' : 'none'; tog.textContent = show ? 'Hide improved answer' : 'Show improved answer'; } } }, 'Show improved answer');
        card.appendChild(tog);
        card.appendChild(imp);
        return card;
      }
      const body = h('div.md');
      card.appendChild(body);
      const rec = { el: body, step };
      rec.schedule = rafBatch(() => setMd(body, rec.step.text, rec.step.status === 'running'));
      ctrl.stepEls.set(step.id, rec);
      if (step.text) setMd(body, step.text, step.status === 'running');
      if (step.truncated) card.appendChild(h('div.hint', { style: { fontSize: '12px', color: 'var(--faint)' } }, 'This answer hit the length limit. Raise "Answer length" in Settings for longer answers.'));
      return card;
    }

    function renderTrack(turn) {
      const live = turn.status === 'running' && liveChats.has(ctrl.chat.id);
      const cols = [];
      if (turn.mode === 'critic') {
        cols.push({ label: 'Draft', kind: 'answer', who: turn.judge });
        cols.push({ label: 'Critique', kind: 'critique', who: other(turn.judge) });
        cols.push({ label: 'Revise', kind: 'revise', who: turn.judge });
      } else if (turn.mode === 'smart') {
        cols.push({ label: 'Answer', kind: 'answer' });
        cols.push({ label: 'Agreement check', kind: 'check', who: turn.judge });
        cols.push({ label: 'Settle disagreements', kind: 'settle' });
        cols.push({ label: 'Verdict', kind: 'verdict', who: turn.judge });
      } else {
        cols.push({ label: 'Answer', kind: 'answer' });
        if (turn.mode === 'debate') {
          for (let r = 1; r <= turn.rounds; r++) cols.push({ label: turn.rounds > 1 ? `Review ${r}` : 'Review', kind: 'review', round: r });
          cols.push({ label: 'Verdict', kind: 'verdict', who: turn.judge });
        }
      }
      const track = h('div.track', { 'aria-hidden': 'true' });
      for (const side of ['claude', 'gpt']) {
        track.appendChild(h(`span.lane-name.${side}`, NAME[side]));
        const lane = h(`div.lane.${side}`);
        for (const c of cols) {
          const bar = h('span.seg-bar', h('i'));
          if (c.who && c.who !== side) { bar.style.opacity = '.25'; lane.appendChild(bar); continue; }
          let st = turn.steps.find((s) => s.side === side && s.kind === c.kind && (c.round === undefined || s.round === c.round));
          const agreedEarly = turn.steps.some((s) => s.kind === 'check' && s.agreed);
          if (!st && c.kind === 'verdict' && agreedEarly) st = turn.steps.find((s) => s.kind === 'check');
          if (!st && c.kind === 'settle' && agreedEarly) { bar.style.opacity = '.25'; lane.appendChild(bar); continue; }
          if (st) {
            if (st.status === 'done') bar.classList.add('done');
            else if (st.status === 'running' && live) bar.classList.add('run');
            else if (st.status === 'error') bar.classList.add('err');
          } else if (c.kind === 'review' && turn.notes && turn.notes.length && !live) {
            bar.style.opacity = '.25';
          }
          lane.appendChild(bar);
        }
        track.appendChild(lane);
      }
      track.appendChild(h('div.labels', cols.map((c) => h('span', c.label))));
      return track;
    }

    function renderVerdict(turn) {
      const live = turn.status === 'running' && liveChats.has(ctrl.chat.id);
      const card = h('div.verdict');
      const headRow = h('div.verdict-head');
      const isCritic = turn.mode === 'critic';
      headRow.appendChild(h('h2', 'Final answer'));
      if (turn.final) {
        headRow.appendChild(h('span.by', isCritic ? `Written by ${NAME[turn.judge]}, critiqued by ${NAME[other(turn.judge)]}` : `Judged by ${NAME[turn.judge]}`));
      }
      headRow.appendChild(h('span.grow'));
      if (turn.meta) {
        const m = turn.meta;
        headRow.appendChild(h('span.agree-meter', { title: 'How much the two answers agreed on substance' },
          'Agreement', h('span.bar', h('i', { style: { width: `${m.agreement}%` } })), h('b', `${m.agreement}%`)));
        headRow.appendChild(h(`span.pill.${m.confidence === 'high' ? 'ok' : m.confidence === 'low' ? 'fail' : 'neutral'}`, `${m.confidence[0].toUpperCase()}${m.confidence.slice(1)} confidence`));
      }
      if (turn.final) headRow.appendChild(h('button.btn.sm', { on: { click: (e) => copy(turn.final, e.currentTarget) } }, icon('copy'), 'Copy'));
      card.appendChild(headRow);

      if (turn.note) card.appendChild(h('div.verdict-note', turn.note));
      if (turn.final) {
        card.appendChild(md(turn.final));
      } else if (live) {
        card.appendChild(h('div.waiting', { style: { display: 'flex', gap: '10px', alignItems: 'center', color: 'var(--muted)' } }, dots(), phaseText(turn)));
      } else if (!turn.note) {
        card.appendChild(h('div.verdict-note', turn.status === 'stopped' ? 'Stopped before a final answer.' : 'No final answer for this question. See the individual answers below.'));
      }

      if (turn.meta && (turn.meta.disagreements.length || turn.meta.agreed.length)) {
        const box = h('div.diffs');
        if (turn.meta.disagreements.length) {
          box.appendChild(h('h3', `Where they differed (${turn.meta.disagreements.length})`));
          for (const dd of turn.meta.disagreements) {
            box.appendChild(h('div.diff-pt',
              h('div.pt', dd.point),
              h('div.side.claude', h('b', { style: { color: 'var(--claude)' } }, 'Claude: '), dd.claude),
              h('div.side.gpt', h('b', { style: { color: 'var(--gpt)' } }, 'GPT: '), dd.gpt),
              dd.resolution ? h('div.res', h('b', 'Went with: '), dd.resolution) : null));
          }
        }
        if (turn.meta.agreed.length) {
          box.appendChild(h('h3', { style: { marginTop: turn.meta.disagreements.length ? '14px' : '0' } }, 'Both agreed on'));
          box.appendChild(h('div.agreed-list', turn.meta.agreed.map((a) => h('span', a))));
        }
        card.appendChild(box);
      }
      return card;
    }

    function renderProcess(turn) {
      const live = turn.status === 'running' && liveChats.has(ctrl.chat.id);
      const det = h('details.process');
      const wasOpen = ctrl.processOpen.get(turn.id);
      det.open = wasOpen !== undefined ? wasOpen : (live && !turn.final);
      det.addEventListener('toggle', () => ctrl.processOpen.set(turn.id, det.open));
      const n = turn.steps.length;
      det.appendChild(h('summary', icon('chev'), turn.mode === 'critic' ? 'Draft and critique' : turn.mode === 'smart' ? 'How they reached it' : 'How they got there', h('span', { style: { color: 'var(--faint)', fontWeight: 500 } }, `${n} step${n === 1 ? '' : 's'}`)));
      const body = h('div.process-body');
      if (turn.mode === 'critic') {
        const draft = turn.steps.find((s) => s.kind === 'answer');
        const crit = turn.steps.find((s) => s.kind === 'critique');
        const grid = h('div.answers');
        if (draft) grid.appendChild(stepCard(draft, { label: 'First draft' }));
        if (crit) grid.appendChild(stepCard(crit, { label: 'Critique', waiting: 'Reading the draft' }));
        body.appendChild(grid);
      } else {
        const firsts = ['claude', 'gpt'].map((s) => turn.steps.find((x) => x.side === s && x.kind === 'answer')).filter(Boolean);
        body.appendChild(h('div.round-title', 'First answers, written independently'));
        body.appendChild(h('div.answers', firsts.map((s) => stepCard(s, { label: 'First answer' }))));
        const maxR = Math.max(0, ...turn.steps.filter((s) => s.kind === 'review').map((s) => s.round));
        const chk = turn.steps.find((x) => x.kind === 'check');
        if (chk && chk.status === 'done') {
          if (chk.agreed) {
            body.appendChild(h('div.round-title', `${NAME[turn.judge]} checked the two answers: they agree, so no debate was needed`));
          } else if (chk.disputes && chk.disputes.length) {
            body.appendChild(h('div.round-title', `${NAME[turn.judge]} found ${chk.disputes.length} point${chk.disputes.length > 1 ? 's' : ''} they disagree on`));
            body.appendChild(h('div.ans', { style: { background: 'var(--panel)' } }, chk.disputes.map((dd) => h('div.diff-pt',
              h('div.pt', dd.point),
              h('div.side.claude', h('b', { style: { color: 'var(--claude)' } }, 'Claude: '), dd.claude || ''),
              h('div.side.gpt', h('b', { style: { color: 'var(--gpt)' } }, 'GPT: '), dd.gpt || '')))));
          }
        } else if (chk && chk.status === 'running') {
          body.appendChild(h('div.round-title', h('span', { style: { display: 'inline-flex', gap: '8px', alignItems: 'center' } }, dots(), `${NAME[turn.judge]} is checking where they agree`)));
        }
        const settles = ['claude', 'gpt'].map((s) => turn.steps.find((x) => x.side === s && x.kind === 'settle')).filter(Boolean);
        if (settles.length) {
          body.appendChild(h('div.round-title', 'Each one defends or concedes the contested points'));
          body.appendChild(h('div.answers', settles.map((s) => stepCard(s, { label: 'Keep or concede', waiting: 'Weighing the points' }))));
        }
        for (let r = 1; r <= maxR; r++) {
          const revs = ['claude', 'gpt'].map((s) => turn.steps.find((x) => x.side === s && x.kind === 'review' && x.round === r)).filter(Boolean);
          body.appendChild(h('div.round-title', maxR > 1 ? `Review round ${r}: what each found wrong in the other's answer` : 'Review: what each found wrong in the other\'s answer'));
          body.appendChild(h('div.answers', revs.map((s) => stepCard(s, { label: 'Review', parsed: s.status === 'done', waiting: 'Reading the other answer', copyText: s.improved || s.text }))));
        }
        for (const note of turn.notes || []) body.appendChild(h('div.round-title', note));
      }
      det.appendChild(body);
      return det;
    }

    function renderTurn(turn) {
      const el = h('section.turn', { 'data-turn': turn.id });
      el.appendChild(h('div.q', h('div.who', 'You'), h('div.qt', turn.question)));
      el.appendChild(renderTrack(turn));
      if (turn.mode === 'quick') {
        el.appendChild(h('div.answers', ['claude', 'gpt'].map((s) => {
          const st = turn.steps.find((x) => x.side === s);
          return st ? stepCard(st, { label: turn.labels ? String(turn.labels[s].model).replace(/^claude-/, '') : '' }) : null;
        })));
      } else {
        el.appendChild(renderVerdict(turn));
        if (turn.steps.length) el.appendChild(renderProcess(turn));
      }
      const u = turn.usage;
      const foot = h('div.turn-foot');
      if (u) {
        for (const s of ['claude', 'gpt']) {
          if (!u[s] || !(u[s].input || u[s].output)) continue;
          foot.appendChild(h('span', { title: 'Tokens in / out' }, h('span', { style: { color: `var(--${s})` } }, '● '), `${NAME[s]} ${fmtTokens(u[s].input)} in · ${fmtTokens(u[s].output)} out`));
        }
      }
      if (turn.status === 'running' && !liveChats.has(ctrl.chat.id)) foot.appendChild(h('span', 'This question was interrupted when Duet closed.'));
      if (foot.childNodes.length) el.appendChild(foot);
      return el;
    }

    function nearBottom() { return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 160; }
    function scrollToBottom(force) { if (force || nearBottom()) scroll.scrollTop = scroll.scrollHeight; }

    // ---------- live events
    ctrl.onDebate = ({ chatId: cid, turnId, evt }) => {
      if (!ctrl.chat || cid !== ctrl.chat.id) return;
      const turn = ctrl.chat.turns.find((t) => t.id === turnId);
      if (!turn) return;
      const stick = nearBottom();
      switch (evt.type) {
        case 'delta': {
          const rec = ctrl.stepEls.get(evt.id);
          const st = turn.steps.find((s) => s.id === evt.id);
          if (st) st.text = (st.text || '') + evt.text;
          if (rec) {
            const hadWaiting = rec.el.parentElement && rec.el.parentElement.querySelector('.waiting');
            if (hadWaiting) hadWaiting.remove();
            rec.step = st;
            rec.schedule();
          }
          if (stick) requestAnimationFrame(() => scrollToBottom(true));
          return;
        }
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
        case 'note': turn.notes = [...(turn.notes || []), evt.text]; break;
        case 'final':
          Object.assign(turn, { final: evt.final, meta: evt.meta, note: evt.note, judge: evt.judge || turn.judge, usage: evt.usage });
          if (evt.final && turn.mode !== 'quick') ctrl.processOpen.set(turn.id, false);
          break;
        case 'end':
          turn.status = evt.status;
          if (evt.note && !turn.note) turn.note = evt.note;
          liveChats.delete(ctrl.chat.id);
          updateSend();
          break;
        default:
      }
      rerenderTurn(turn);
      if (stick) scrollToBottom(true);
    };

    ctrl.onCli = () => { if (!ctrl.chat || !ctrl.chat.turns.length) renderAll(); };
    ctrl.unmount = () => {};

    view.appendChild(head);
    view.appendChild(scroll);
    view.appendChild(composerWrap);
    root.appendChild(view);
    renderModes();
    renderAll();
    scrollToBottom(true);
    setTimeout(() => ta.focus(), 50);
    return ctrl;
  }

  window.ChatView = { mount };
})();
