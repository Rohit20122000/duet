'use strict';
// Usage log: one line per model call (no content, just numbers), plus the
// summaries the Usage page shows.

const fs = require('fs');
const path = require('path');
const store = require('./store');

function file() { return path.join(store.dataDir(), 'usage.jsonl'); }

/**
 * @param {{side:'claude'|'gpt', kind:'chat'|'build', via:'api'|'plan'|'apikey', model:string,
 *          input:number, output:number, cost?:number, itemId?:string}} r
 */
function record(r) {
  if (!r || !(r.input || r.output)) return;
  const line = JSON.stringify({
    t: Date.now(),
    side: r.side,
    kind: r.kind || 'chat',
    via: r.via || 'api',
    model: String(r.model || 'default').slice(0, 80),
    in: Math.round(r.input || 0),
    out: Math.round(r.output || 0),
    cost: Number(r.cost) || 0,
    item: r.itemId || '',
  });
  try { fs.appendFileSync(file(), `${line}\n`); } catch { /* usage is best effort */ }
}

function readAll() {
  let raw = '';
  try { raw = fs.readFileSync(file(), 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n')) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch { /* skip */ }
  }
  return out;
}

function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function priceOf(prices, side) {
  const p = (prices && prices[side]) || {};
  const pin = parseFloat(p.in);
  const pout = parseFloat(p.out);
  return { in: Number.isFinite(pin) ? pin : null, out: Number.isFinite(pout) ? pout : null };
}

/** Estimated dollars for calls billed per token (API keys). Plan usage is covered by the plan. */
function estCost(rec, prices) {
  if (rec.via === 'plan') return 0;
  const p = priceOf(prices, rec.side);
  if (p.in === null && p.out === null) return null;
  return ((rec.in * (p.in || 0)) + (rec.out * (p.out || 0))) / 1e6;
}

function summary(days = 30) {
  const settings = store.getSettings();
  const prices = settings.prices;
  const since = days ? Date.now() - days * 86400000 : 0;
  const recs = readAll().filter((r) => r.t >= since);
  const blank = () => ({ input: 0, output: 0, calls: 0, cost: 0, costKnown: true, planTokens: 0 });
  const totals = { claude: blank(), gpt: blank(), all: blank() };
  const byDay = new Map();
  const byModel = new Map();
  const byItem = new Map();
  const byKind = { chat: blank(), build: blank() };

  const add = (acc, r, c) => {
    acc.input += r.in; acc.output += r.out; acc.calls += 1;
    if (r.via === 'plan') acc.planTokens += r.in + r.out;
    else if (c === null) acc.costKnown = false;
    else acc.cost += c;
  };

  for (const r of recs) {
    const c = estCost(r, prices);
    add(totals[r.side] || totals.claude, r, c);
    add(totals.all, r, c);
    add(byKind[r.kind] || byKind.chat, r, c);
    const dk = dayKey(r.t);
    if (!byDay.has(dk)) byDay.set(dk, { day: dk, claude: 0, gpt: 0 });
    byDay.get(dk)[r.side] += r.in + r.out;
    const mk = `${r.side}|${r.model}|${r.via}`;
    if (!byModel.has(mk)) byModel.set(mk, { side: r.side, model: r.model, via: r.via, ...blank() });
    add(byModel.get(mk), r, c);
    if (r.item) {
      if (!byItem.has(r.item)) byItem.set(r.item, { id: r.item, kind: r.kind, ...blank(), last: 0 });
      const it = byItem.get(r.item);
      add(it, r, c);
      it.last = Math.max(it.last, r.t);
    }
  }

  // Fill in empty days so the chart has a continuous axis.
  const span = days || Math.max(1, Math.ceil((Date.now() - (recs[0] ? recs[0].t : Date.now())) / 86400000) + 1);
  const daysOut = [];
  for (let i = Math.min(span, 90) - 1; i >= 0; i--) {
    const dk = dayKey(Date.now() - i * 86400000);
    daysOut.push(byDay.get(dk) || { day: dk, claude: 0, gpt: 0 });
  }

  const titles = new Map(store.listItems().map((i) => [i.id, i.title]));
  const items = [...byItem.values()]
    .map((it) => ({ ...it, title: titles.get(it.id) || '(deleted)' }))
    .sort((a, b) => (b.input + b.output) - (a.input + a.output))
    .slice(0, 12);

  return {
    days,
    totals,
    byKind,
    byDay: daysOut,
    byModel: [...byModel.values()].sort((a, b) => (b.input + b.output) - (a.input + a.output)),
    items,
    prices,
    count: recs.length,
  };
}

function clear() { try { fs.unlinkSync(file()); } catch { /* none */ } }

module.exports = { record, summary, clear, estCost };
