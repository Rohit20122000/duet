/* Usage: tokens per day, per model, per chat or build, and optional cost. */
(function () {
  'use strict';
  const { h, icon, toast, confirmDialog, fmtTokens, NAME } = window.UI;
  const SIDES = ['claude', 'gpt'];
  const VIA = { api: 'API key', apikey: 'API key (CLI)', plan: 'Your plan (sign-in)' };

  function money(n) {
    if (n === null || n === undefined) return '—';
    if (n > 0 && n < 0.01) return '< $0.01';
    return `$${n.toFixed(2)}`;
  }
  function shortDay(dk) {
    const [y, m, d] = dk.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function niceMax(v) {
    if (v <= 0) return 1000;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }

  /** Stacked daily bars: Claude at the base, GPT on top, with a 2px gap between segments. */
  function dailyChart(days) {
    const wrap = h('div.chart');
    const W = 1000;
    const H = 220;
    const padL = 46;
    const padB = 26;
    const plotH = H - padB - 8;
    const plotW = W - padL;
    const max = niceMax(Math.max(...days.map((d) => d.claude + d.gpt), 0));
    const n = days.length;
    const slot = plotW / n;
    const bw = Math.max(3, Math.min(28, slot * 0.62));
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Tokens per day for Claude and GPT');
    const el = (tag, attrs, text) => {
      const e = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      if (text !== undefined) e.textContent = text;
      svg.appendChild(e);
      return e;
    };
    for (let i = 0; i <= 4; i++) {
      const y = 8 + plotH - (plotH * i) / 4;
      el('line', { x1: padL, x2: W, y1: y, y2: y, class: 'gridl' });
      el('text', { x: padL - 8, y: y + 4, 'text-anchor': 'end', class: 'axis-t' }, fmtTokens((max * i) / 4));
    }
    const step = n <= 10 ? 1 : n <= 31 ? 5 : 15;
    const tip = h('div.tip', { style: { display: 'none' } });
    days.forEach((d, i) => {
      const x = padL + i * slot + (slot - bw) / 2;
      const base = 8 + plotH;
      const hc = (d.claude / max) * plotH;
      const hg = (d.gpt / max) * plotH;
      const gap = hc > 0 && hg > 0 ? 2 : 0;
      if (hc > 0) el('rect', { x, y: base - hc, width: bw, height: Math.max(1, hc), rx: Math.min(4, bw / 3), class: 'bar-c' });
      if (hg > 0) el('rect', { x, y: base - hc - gap - hg, width: bw, height: Math.max(1, hg), rx: Math.min(4, bw / 3), class: 'bar-g' });
      if (i % step === 0 || i === n - 1) el('text', { x: x + bw / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis-t' }, shortDay(d.day));
      const hit = el('rect', { x: padL + i * slot, y: 8, width: slot, height: plotH, class: 'hit' });
      hit.addEventListener('mouseenter', () => {
        tip.innerHTML = '';
        tip.appendChild(h('b', shortDay(d.day)));
        for (const s of SIDES) tip.appendChild(h('div.row', h(`span.sw.${s}-c`), `${NAME[s]} ${fmtTokens(d[s])}`));
        const r = svg.getBoundingClientRect();
        tip.style.left = `${((padL + i * slot + slot / 2) / W) * r.width}px`;
        tip.style.top = `${((base - hc - hg) / H) * r.height}px`;
        tip.style.display = '';
      });
      hit.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    });
    wrap.appendChild(svg);
    wrap.appendChild(tip);
    return wrap;
  }

  async function mount(root) {
    const App = window.App;
    const ctrl = { unmount() {} };
    let days = 30;
    const view = h('div.view');
    const scroll = h('div.scroll');
    const page = h('div.usage');
    scroll.appendChild(page);
    view.appendChild(scroll);
    root.appendChild(view);

    async function render() {
      const u = await window.duet.usage.summary(days);
      page.innerHTML = '';
      const range = h('div.seg', [[7, '7 days'], [30, '30 days'], [90, '90 days']].map(([d, l]) =>
        h('button', { class: d === days ? 'on' : '', on: { click: () => { days = d; render(); } } }, l)));
      page.appendChild(h('div.usage-head', h('h1', 'Usage'), range, h('button.btn.sm', { on: { click: render } }, icon('refresh'), 'Refresh')));

      if (!u.count) {
        page.appendChild(h('div.callout.info', icon('info'), h('div.grow', 'No usage in this period yet. Every chat and build is counted here: tokens in, tokens out, and the cost when you pay by API key.')));
      }

      // ---- tiles
      const t = u.totals;
      const sideTile = (s) => {
        const x = t[s];
        const cost = x.cost > 0 ? `≈ ${money(x.cost)} billed by API` : (!x.costKnown ? 'Add API prices below to see the cost' : null);
        return h('div.tile',
          h('div.k', h(`span.sw.${s}-c`), NAME[s]),
          h('div.v', fmtTokens(x.input + x.output)),
          h('div.s', `${fmtTokens(x.input)} in · ${fmtTokens(x.output)} out · ${x.calls} calls`),
          x.planTokens ? h('div.s', `${fmtTokens(x.planTokens)} on your plan (no per-token bill)`) : null,
          cost ? h('div.s', cost) : null);
      };
      page.appendChild(h('div.tiles',
        h('div.tile', h('div.k', 'Total tokens'), h('div.v', fmtTokens(t.all.input + t.all.output)),
          h('div.s', `${t.all.calls} model calls in the last ${days} days`),
          t.all.cost > 0 ? h('div.s', `≈ ${money(t.all.cost)} estimated API cost`) : h('div.s', 'Chat ', fmtTokens(u.byKind.chat.input + u.byKind.chat.output), ' · Build ', fmtTokens(u.byKind.build.input + u.byKind.build.output))),
        sideTile('claude'), sideTile('gpt')));

      // ---- daily chart
      const tableDet = h('details.more',
        h('summary', icon('chev'), 'Show as a table'),
        h('div.inner', h('table.tbl',
          h('thead', h('tr', h('th', 'Day'), h('th.num', 'Claude'), h('th.num', 'GPT'), h('th.num', 'Total'))),
          h('tbody', [...u.byDay].reverse().filter((d) => d.claude || d.gpt).map((d) => h('tr', h('td', shortDay(d.day)), h('td.num', fmtTokens(d.claude)), h('td.num', fmtTokens(d.gpt)), h('td.num', fmtTokens(d.claude + d.gpt))))))));
      page.appendChild(h('section.panel',
        h('h2', 'Tokens per day'),
        h('p.sub', 'Input and output tokens together. Hover a day for the split.'),
        h('div.legend', SIDES.map((s) => h('span', h(`span.sw.${s}-c`), NAME[s]))),
        dailyChart(u.byDay),
        tableDet));

      // ---- by model + chat vs build
      const modelRows = u.byModel.map((m) => h('tr',
        h('td', h('span.nm', h(`span.sw.${m.side}-c`), m.model)),
        h('td', VIA[m.via] || m.via),
        h('td.num', fmtTokens(m.input + m.output)),
        h('td.num', m.calls),
        h('td.num', m.via === 'plan' ? 'plan' : m.costKnown ? money(m.cost) : '—')));
      const kindRow = (k, label) => {
        const x = u.byKind[k];
        return h('tr', h('td', label), h('td.num', fmtTokens(x.input)), h('td.num', fmtTokens(x.output)), h('td.num', x.calls));
      };
      page.appendChild(h('div.grid-2',
        h('section.panel', h('h2', 'By model'), h('p.sub', 'Which models did the work, and how they were paid for.'),
          modelRows.length ? h('table.tbl', h('thead', h('tr', h('th', 'Model'), h('th', 'Paid by'), h('th.num', 'Tokens'), h('th.num', 'Calls'), h('th.num', 'Cost'))), h('tbody', modelRows)) : h('p.sub', 'Nothing yet.')),
        h('section.panel', h('h2', 'Chat and build'), h('p.sub', 'Building usually uses far more tokens than chat, because the agents read your files.'),
          h('table.tbl', h('thead', h('tr', h('th', ''), h('th.num', 'In'), h('th.num', 'Out'), h('th.num', 'Calls'))), h('tbody', kindRow('chat', 'Chat'), kindRow('build', 'Build'))))));

      // ---- biggest items
      if (u.items.length) {
        page.appendChild(h('section.panel', h('h2', 'Biggest chats and builds'), h('p.sub', 'Open one to see what used the tokens.'),
          h('table.tbl',
            h('thead', h('tr', h('th', 'Name'), h('th', 'Type'), h('th.num', 'Tokens'), h('th.num', 'Calls'), h('th.num', 'Last used'))),
            h('tbody', u.items.map((it) => h('tr',
              h('td', it.title === '(deleted)' ? h('span', { style: { color: 'var(--faint)' } }, 'Deleted') : h('button.link', { title: it.title, on: { click: () => App.go(it.kind === 'build' ? 'build' : 'chat', it.id) } }, it.title)),
              h('td', it.kind === 'build' ? 'Build' : 'Chat'),
              h('td.num', fmtTokens(it.input + it.output)),
              h('td.num', it.calls),
              h('td.num', new Date(it.last).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))))))));
      }

      // ---- prices
      const priceInputs = SIDES.map((s) => {
        const p = (u.prices && u.prices[s]) || {};
        const pin = h('input.input', { value: p.in || '', placeholder: '0.00', inputmode: 'decimal', 'aria-label': `${NAME[s]} input price` });
        const pout = h('input.input', { value: p.out || '', placeholder: '0.00', inputmode: 'decimal', 'aria-label': `${NAME[s]} output price` });
        const saveP = async () => {
          await window.duet.settings.save({ prices: { [s]: { in: pin.value.trim(), out: pout.value.trim() } } });
          render();
        };
        pin.addEventListener('change', saveP);
        pout.addEventListener('change', saveP);
        return h('div.price-row', h('span.nm', { style: { width: '70px', display: 'inline-flex', gap: '7px', alignItems: 'center', color: 'var(--text)', fontWeight: 600 } }, h(`span.sw.${s}-c`, { style: { width: '9px', height: '9px', borderRadius: '3px', display: 'inline-block' } }), NAME[s]),
          '$', pin, 'per million in', h('span', { style: { width: '10px' } }), '$', pout, 'per million out');
      });
      page.appendChild(h('section.panel',
        h('h2', 'API prices'),
        h('p.sub', 'Optional. Prices change, so copy them from the Anthropic and OpenAI pricing pages for the models you use. Only calls paid by API key are costed; sign-in calls are covered by your plan.'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, priceInputs),
        h('div.actions', { style: { marginTop: '16px' } }, h('span.grow'),
          h('button.btn.sm.danger', { on: { click: async () => {
            if (await confirmDialog({ title: 'Clear the usage history?', body: 'The token counts shown here are deleted. Your chats and builds are not touched.', ok: 'Clear usage', danger: true })) {
              await window.duet.usage.clear();
              toast('Usage history cleared');
              render();
            }
          } } }, icon('trash'), 'Clear usage history'))));
    }

    await render();
    return ctrl;
  }

  window.UsageView = { mount };
})();
