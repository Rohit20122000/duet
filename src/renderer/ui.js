/* Shared UI helpers: element builder, icons, markdown, toasts, dialogs. */
(function () {
  'use strict';

  const ICONS = {
    chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z"/>',
    code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    commit: '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
    chev: '<path d="m9 6 6 6-6 6"/>',
    alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 2.2 18a2 2 0 0 0 1.7 3h16.2a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    play: '<path d="M7 5v14l11-7z" fill="currentColor" stroke="none"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  };

  function icon(name) {
    const span = document.createElement('span');
    span.className = 'ico';
    span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
    return span;
  }

  /** h('div.cls#id', {attrs, on: {click}}, ...children) */
  function h(sel, props, ...kids) {
    const [tagPart, ...classes] = sel.split('.');
    const [tag, id] = tagPart.split('#');
    const el = document.createElement(tag || 'div');
    if (id) el.id = id;
    if (classes.length) el.className = classes.join(' ');
    if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
        else if (k === 'class') el.className += ` ${v}`;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'html') el.innerHTML = v;
        else if (k in el && k !== 'list' && k !== 'form') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    append(el, kids);
    return el;
  }
  function append(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k === null || k === undefined || k === false) continue;
      el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
    }
  }

  // ---------- markdown
  window.marked.setOptions({ gfm: true, breaks: false });
  function mdHtml(text) {
    const raw = window.marked.parse(String(text || ''));
    return window.DOMPurify.sanitize(raw, { ADD_ATTR: ['target'] });
  }
  function enhance(el) {
    el.querySelectorAll('pre code').forEach((code) => {
      if (code.dataset.hl) return;
      code.dataset.hl = '1';
      try { window.hljs.highlightElement(code); } catch { /* unknown language */ }
      const pre = code.parentElement;
      const b = h('button.btn.sm.icon.copy-code', { title: 'Copy code', on: { click: () => copy(code.innerText, b) } }, icon('copy'));
      pre.appendChild(b);
    });
    el.querySelectorAll('a[href]').forEach((a) => { a.target = '_blank'; a.rel = 'noreferrer'; });
  }
  function md(text, cls = '') {
    const el = h(`div.md${cls ? `.${cls}` : ''}`);
    el.innerHTML = mdHtml(text);
    enhance(el);
    return el;
  }
  function setMd(el, text, streaming) {
    el.innerHTML = mdHtml(text);
    if (streaming) {
      const last = el.lastElementChild || el;
      last.classList.add('cursor');
    } else {
      enhance(el);
    }
  }

  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) {
        const old = btn.innerHTML;
        btn.innerHTML = '';
        btn.appendChild(icon('check'));
        setTimeout(() => { btn.innerHTML = old; }, 1200);
      } else toast('Copied');
    } catch { toast('Could not copy', true); }
  }

  // ---------- toast & dialogs
  function toast(msg, isErr = false) {
    const t = h('div.toast', { class: isErr ? 'err' : '' }, icon(isErr ? 'alert' : 'check'), h('div', msg));
    document.getElementById('toasts').appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, isErr ? 6000 : 2600);
  }

  function confirmDialog({ title, body, ok = 'Confirm', danger = false }) {
    return new Promise((resolve) => {
      const close = (v) => { scrim.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(false); };
      const okBtn = h(`button.btn${danger ? '.danger' : '.primary'}`, { on: { click: () => close(true) } }, ok);
      const scrim = h('div.modal-scrim', { on: { click: (e) => { if (e.target === scrim) close(false); } } },
        h('div.modal', { role: 'dialog', 'aria-modal': 'true' },
          h('h2', title),
          body ? h('p', body) : null,
          h('div.actions', h('button.btn.ghost', { on: { click: () => close(false) } }, 'Cancel'), okBtn)));
      document.body.appendChild(scrim);
      document.addEventListener('keydown', onKey);
      okBtn.focus();
    });
  }

  // ---------- formatting
  function fmtTokens(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
    return String(Math.round(n));
  }
  function timeGroup(ts) {
    const d = new Date(ts);
    const now = new Date();
    const day = 86400000;
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ts >= startToday) return 'Today';
    if (ts >= startToday - day) return 'Yesterday';
    if (ts >= startToday - 6 * day) return 'This week';
    return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }
  function autosize(ta, max = 240) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
  }
  function dots() { return h('span.dots', h('i'), h('i'), h('i')); }

  /** Batch frequent updates (streaming tokens) into one per animation frame. */
  function rafBatch(fn) {
    let pending = false;
    return () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; fn(); });
    };
  }

  /** The Duet mark: amber and teal circles, and the place they overlap. */
  let markN = 0;
  function mark() {
    const id = `mk${++markN}`;
    const span = document.createElement('span');
    span.innerHTML = `<svg viewBox="0 0 70 50"><defs><clipPath id="${id}"><circle cx="25" cy="25" r="24"/></clipPath></defs>`
      + '<circle cx="25" cy="25" r="24" fill="var(--claude)"/><circle cx="45" cy="25" r="24" fill="var(--gpt)"/>'
      + `<circle cx="45" cy="25" r="24" fill="var(--text)" clip-path="url(#${id})"/></svg>`;
    return span.firstChild;
  }
  /** Review text without the machine-readable verdict line (a pill shows it instead). */
  function stripVerdict(text) { return String(text || '').replace(/^\s*\**VERDICT:[^\n]*\n?/im, '').trim(); }

  const NAME = { claude: 'Claude', gpt: 'GPT' };
  const other = (s) => (s === 'claude' ? 'gpt' : 'claude');

  window.UI = { mark, stripVerdict, h, icon, md, setMd, copy, toast, confirmDialog, fmtTokens, timeGroup, autosize, dots, rafBatch, NAME, other };
})();
