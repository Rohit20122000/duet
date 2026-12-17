'use strict';
// The chat debate: both models answer on their own, review each other's answer
// anonymously (critique + improved answer in ONE call to save tokens), and a
// judge merges everything into one final answer with an agreement score.
//
// Modes
//   quick   – both answer side by side (2 calls)
//   debate  – answer → review/revise × rounds → verdict (2 + 2·rounds + 1 calls)
//   critic  – lead drafts → other critiques → lead revises (3 calls)
//   smart   – answer → judge checks agreement → (only if they disagree) each defends
//             the contested points briefly → verdict. 3 calls when they agree, 6 short ones if not

const providers = require('../providers');

const NAME = { claude: 'Claude', gpt: 'GPT' };
const other = (s) => (s === 'claude' ? 'gpt' : 'claude');

const SYS_ANSWER = [
  'You are one of two expert assistants answering the same question independently.',
  'Another expert will check your answer, so be accurate and specific, show the key reasoning, and say plainly when you are unsure.',
  'Use Markdown. Be as complete as the question needs and no longer.',
].join(' ');

const SYS_REVIEW = [
  'You are an expert reviewing another expert\'s answer and improving your own.',
  'Be direct and concrete. Never praise. Point out real errors and omissions only.',
].join(' ');

const SYS_JUDGE = [
  'You are the final judge. Two experts answered a question and reviewed each other.',
  'Your job is to write the single best answer for the user and report honestly where they disagreed.',
].join(' ');

function contextBlock(history) {
  if (!history || !history.length) return '';
  const recent = history.slice(-4);
  const parts = recent.map((h, i) => `Q${i + 1}: ${h.q}\nFinal answer ${i + 1}: ${String(h.a || '').slice(0, 1800)}`);
  return `Earlier in this conversation (for context):\n${parts.join('\n\n')}\n\n---\n\n`;
}

function reviewPrompt(ctx, question, own, theirs) {
  return `${ctx}Question:\n${question}\n\nYour earlier answer:\n<<<\n${own}\n>>>\n\nAnother expert's answer:\n<<<\n${theirs}\n>>>\n\n`
    + 'Reply in exactly this format:\n'
    + 'VERDICT: AGREE   (or VERDICT: DISAGREE — use AGREE only if both answers agree on every point that matters)\n\n'
    + '## Critique\nA short list of concrete problems in the other answer (factual errors, flawed reasoning, important missing points). '
    + 'If the other answer shows that something in YOUR answer was wrong, say so here too.\n\n'
    + '## Improved answer\nYour best complete answer to the question. Keep what was right in either answer and fix what was wrong. '
    + 'It must stand alone: do not mention the other expert or this review.';
}

function parseReview(text) {
  const t = String(text || '');
  const verdictMatch = t.match(/VERDICT:\s*\**\s*(AGREE|DISAGREE)/i);
  const verdict = verdictMatch ? verdictMatch[1].toUpperCase() : 'UNKNOWN';
  const imp = t.search(/^#{1,4}\s*Improved answer\s*$/im);
  const crit = t.search(/^#{1,4}\s*Critique\s*$/im);
  let critique = '';
  let improved = t;
  if (imp >= 0) {
    improved = t.slice(imp).replace(/^#{1,4}\s*Improved answer\s*$/im, '').trim();
    critique = t.slice(crit >= 0 ? crit : 0, imp).replace(/^#{1,4}\s*Critique\s*$/im, '').replace(/VERDICT:.*$/im, '').trim();
  }
  return { verdict, critique, improved };
}

function judgePrompt(ctx, question, a, b, critA, critB) {
  let notes = '';
  if (critA || critB) {
    notes = `\n\nWhat A said was wrong with B:\n${critA || '(nothing)'}\n\nWhat B said was wrong with A:\n${critB || '(nothing)'}`;
  }
  return `${ctx}Question:\n${question}\n\nAnswer A:\n<<<\n${a}\n>>>\n\nAnswer B:\n<<<\n${b}\n>>>${notes}\n\n`
    + VERDICT_TAIL;
}

const VERDICT_TAIL = 'Write the single best final answer for the user in Markdown. Use what is correct in each answer; where they disagree, work out which is right and go with it. '
  + 'Do not mention "Answer A", "Answer B", experts or the review process in the answer itself.\n\n'
  + 'After the answer, end with ONE fenced code block in language json and nothing after it:\n'
  + '```json\n{"agreement": 0-100, "confidence": "high|medium|low", "agreed": ["max 4 short points both got right"], '
  + '"disagreements": [{"point": "short", "a": "A\'s position", "b": "B\'s position", "resolution": "what the final answer says and why"}]}\n```\n'
  + '"agreement" is how much A and B agreed on substance. List at most 4 disagreements; use [] if none.';

// ---- Smart mode prompts: only the points they disagree on get debated.
const SYS_SMART = `${SYS_ANSWER} Lead with the answer, then give only the reasoning that matters.`;

function checkPrompt(ctx, question, a, b) {
  return `${ctx}Question:\n${question}\n\nAnswer A:\n<<<\n${a}\n>>>\n\nAnswer B:\n<<<\n${b}\n>>>\n\n`
    + 'First decide whether A and B disagree on anything that matters to the user: facts, conclusions, numbers, code correctness or recommendations. Ignore wording, order and style.\n\n'
    + 'If they do NOT disagree on anything important: write the single best final answer in Markdown, combining the strongest parts of both. '
    + 'Do not mention A, B or experts. Then end with ONE fenced json block and nothing after it:\n'
    + '```json\n{"agreement": 0-100, "confidence": "high|medium|low", "agreed": ["max 4 short points"], "disputes": []}\n```\n\n'
    + 'If they DO disagree: do not write an answer. Reply with only ONE fenced json block:\n'
    + '```json\n{"agreement": 0-100, "disputes": [{"point": "short", "a": "A\'s position", "b": "B\'s position"}]}\n```\n'
    + 'List at most 4 real disagreements.';
}

function settlePrompt(ctx, question, letter, disputes) {
  const mine = letter.toLowerCase();
  const theirs = mine === 'a' ? 'b' : 'a';
  const pts = disputes.map((d, i) => `${i + 1}. ${d.point}\n   Your position: ${d[mine] || '?'}\n   Their position: ${d[theirs] || '?'}`).join('\n');
  return `${ctx}Question:\n${question}\n\nAnother expert disagreed with your answer on these points:\n${pts}\n\n`
    + 'For each point reply on its own line in this format:\n<number>. KEEP or CONCEDE: <at most 80 words of your strongest reasoning or evidence>\n'
    + 'Be honest: concede when their position is right. No other text.';
}

function finalSmartPrompt(ctx, question, a, b, disputes, defA, defB) {
  const pts = disputes.map((d, i) => `${i + 1}. ${d.point} (A: ${d.a || '?'} / B: ${d.b || '?'})`).join('\n');
  return `${ctx}Question:\n${question}\n\nAnswer A:\n<<<\n${a}\n>>>\n\nAnswer B:\n<<<\n${b}\n>>>\n\n`
    + `They disagreed on:\n${pts}\n\nA's response on each point:\n<<<\n${defA || '(none)'}\n>>>\n\nB's response on each point:\n<<<\n${defB || '(none)'}\n>>>\n\n`
    + VERDICT_TAIL;
}

function parseVerdict(text) {
  const t = String(text || '');
  const re = /```json\s*([\s\S]*?)```\s*$/i;
  const m = t.match(re) || t.match(/```json\s*([\s\S]*?)```/i);
  let meta = null;
  let answer = t;
  if (m) {
    try { meta = JSON.parse(m[1]); } catch { meta = null; }
    answer = t.replace(m[0], '').trim();
  }
  return { answer, meta };
}

function mapMeta(meta, aSide) {
  if (!meta) return null;
  const bSide = other(aSide);
  return {
    agreement: Math.max(0, Math.min(100, Number(meta.agreement) || 0)),
    confidence: ['high', 'medium', 'low'].includes(meta.confidence) ? meta.confidence : 'medium',
    agreed: Array.isArray(meta.agreed) ? meta.agreed.slice(0, 4).map(String) : [],
    disagreements: (Array.isArray(meta.disagreements) ? meta.disagreements : Array.isArray(meta.disputes) ? meta.disputes : []).slice(0, 4).map((d) => ({
      point: String(d.point || ''),
      [aSide]: String(d.a || ''),
      [bSide]: String(d.b || ''),
      resolution: String(d.resolution || ''),
    })),
  };
}

/**
 * @param {object} o
 * @param {string} o.question
 * @param {{q:string,a:string}[]} o.history
 * @param {'quick'|'debate'|'critic'} o.mode
 * @param {number} o.rounds
 * @param {'claude'|'gpt'} o.judge  – judge in debate mode, lead writer in critic mode
 * @param {number} o.maxTokens
 * @param {(e:object)=>void} o.emit
 * @param {AbortSignal} o.signal
 * @param {object} [o.chat]  – injectable chat function (tests)
 */
async function runDebate(o) {
  const { question, history = [], mode = 'debate', judge = 'claude', maxTokens = 4000, emit = () => {}, signal } = o;
  const rounds = Math.max(1, Math.min(3, Number(o.rounds) || 1));
  const chat = o.chat || providers.chat;
  const ctx = contextBlock(history);
  const usage = { claude: { input: 0, output: 0, cost: 0 }, gpt: { input: 0, output: 0, cost: 0 } };
  const steps = [];
  let seq = 0;

  async function step(side, kind, round, system, prompt) {
    const id = `s${++seq}`;
    const s = { id, side, kind, round, text: '', status: 'running' };
    steps.push(s);
    emit({ type: 'step', step: { ...s } });
    try {
      const out = await chat(side, {
        system,
        messages: [{ role: 'user', content: prompt }],
        maxTokens: kind === 'verdict' ? Math.round(maxTokens * 1.5) : maxTokens,
        signal,
        track: o.track,
        onDelta: (t) => { s.text += t; emit({ type: 'delta', id, text: t }); },
      });
      s.text = out.text || s.text;
      s.status = 'done';
      s.via = out.via;
      s.model = out.model;
      s.usage = out.usage;
      usage[side].input += out.usage.input || 0;
      usage[side].output += out.usage.output || 0;
      usage[side].cost += out.cost || 0;
      if (out.truncated) s.truncated = true;
    } catch (e) {
      s.status = signal && signal.aborted ? 'stopped' : 'error';
      s.error = e.message;
    }
    emit({ type: 'stepDone', step: { ...s } });
    return s;
  }

  const stopped = () => signal && signal.aborted;
  const result = { mode, steps, usage, final: null, meta: null, judge: null, note: '' };

  // ---- critic mode: lead drafts, other critiques, lead revises
  if (mode === 'critic') {
    const lead = judge;
    const critic = other(lead);
    emit({ type: 'phase', phase: 'draft' });
    const draft = await step(lead, 'answer', 0, SYS_ANSWER, `${ctx}${question}`);
    if (draft.status !== 'done' || stopped()) return finish(result, draft.status === 'done' ? draft.text : '', null, 'The first draft did not complete.');
    emit({ type: 'phase', phase: 'critique' });
    const crit = await step(critic, 'critique', 1, SYS_REVIEW,
      `${ctx}Question:\n${question}\n\nDraft answer:\n<<<\n${draft.text}\n>>>\n\nList the concrete problems in this draft: errors, weak reasoning, missing points, unclear parts. Number them, most important first. Do not rewrite the answer and do not praise it.`);
    if (crit.status !== 'done' || stopped()) return finish(result, draft.text, null, 'The critique did not complete, so this is the first draft.');
    emit({ type: 'phase', phase: 'revise' });
    const rev = await step(lead, 'revise', 2, SYS_ANSWER,
      `${ctx}Question:\n${question}\n\nYour draft:\n<<<\n${draft.text}\n>>>\n\nA reviewer found these problems:\n<<<\n${crit.text}\n>>>\n\nWrite the improved final answer. Fix every valid point; if a point is wrong, keep your version. Do not mention the reviewer.`);
    result.judge = lead;
    return finish(result, rev.status === 'done' ? rev.text : draft.text, null, rev.status === 'done' ? '' : 'The revision did not complete, so this is the first draft.');
  }

  // ---- round 0: independent answers (both modes)
  emit({ type: 'phase', phase: 'answer' });
  const first = await Promise.all(['claude', 'gpt'].map((s) => step(s, 'answer', 0, mode === 'smart' ? SYS_SMART : SYS_ANSWER, `${ctx}${question}`)));
  const latest = { claude: first[0], gpt: first[1] };
  const okSides = first.filter((s) => s.status === 'done').map((s) => s.side);

  if (mode === 'quick' || stopped()) return finish(result, null, null, '');
  if (okSides.length === 0) return finish(result, null, null, 'Neither model answered. Check the errors above and your Settings.');
  if (okSides.length === 1) {
    const s = okSides[0];
    return finish(result, latest[s].text, null, `Only ${NAME[s]} answered, so this is its answer without a second opinion.`);
  }

  // ---- smart: check agreement first, debate only the contested points
  if (mode === 'smart') {
    const aSide = Math.random() < 0.5 ? 'claude' : 'gpt';
    const bSide = other(aSide);
    const A = latest[aSide].text;
    const B = latest[bSide].text;
    emit({ type: 'phase', phase: 'check' });
    const chk = await step(judge, 'check', 1, SYS_JUDGE, checkPrompt(ctx, question, A, B));
    result.judge = judge;
    if (chk.status !== 'done') return finish(result, latest[judge].text, null, `The agreement check failed (${chk.error || 'stopped'}), so this is ${NAME[judge]}'s answer.`);
    const pc = parseVerdict(chk.text);
    const disputes = (pc.meta && Array.isArray(pc.meta.disputes) ? pc.meta.disputes : []).filter((d) => d && d.point).slice(0, 4);
    if (!disputes.length && pc.answer.trim().length > 20) {
      chk.agreed = true;
      emit({ type: 'stepParsed', id: chk.id, agreed: true });
      emit({ type: 'note', text: 'They agreed, so no debate was needed.' });
      return finish(result, pc.answer, mapMeta(pc.meta, aSide), '');
    }
    chk.disputes = disputes;
    emit({ type: 'stepParsed', id: chk.id, agreed: false, disputes: mapMeta({ disputes }, aSide).disagreements });
    if (stopped()) return finish(result, null, null, '');
    emit({ type: 'phase', phase: 'settle' });
    const letterOf = { [aSide]: 'A', [bSide]: 'B' };
    const defs = await Promise.all(['claude', 'gpt'].map((s) => step(s, 'settle', 2, SYS_REVIEW, settlePrompt(ctx, question, letterOf[s], disputes))));
    const def = { claude: defs[0].status === 'done' ? defs[0].text : '', gpt: defs[1].status === 'done' ? defs[1].text : '' };
    if (stopped()) return finish(result, null, null, '');
    emit({ type: 'phase', phase: 'verdict' });
    const v = await step(judge, 'verdict', 3, SYS_JUDGE, finalSmartPrompt(ctx, question, A, B, disputes, def[aSide], def[bSide]));
    if (v.status !== 'done') return finish(result, latest[judge].text, null, `The final step failed (${v.error || 'stopped'}), so this is ${NAME[judge]}'s answer.`);
    const pv = parseVerdict(v.text);
    return finish(result, pv.answer, mapMeta(pv.meta, aSide), '');
  }

  // ---- review rounds
  const answers = { claude: first[0].text, gpt: first[1].text };
  const critiques = { claude: '', gpt: '' };
  for (let r = 1; r <= rounds; r++) {
    emit({ type: 'phase', phase: 'review', round: r });
    const revs = await Promise.all(['claude', 'gpt'].map((s) => step(s, 'review', r, SYS_REVIEW, reviewPrompt(ctx, question, answers[s], answers[other(s)]))));
    if (stopped()) return finish(result, null, null, '');
    let agreeCount = 0;
    for (const rv of revs) {
      if (rv.status !== 'done') continue;
      const p = parseReview(rv.text);
      rv.verdict = p.verdict;
      rv.critique = p.critique;
      rv.improved = p.improved;
      emit({ type: 'stepParsed', id: rv.id, verdict: p.verdict, critique: p.critique, improved: p.improved });
      answers[rv.side] = p.improved || answers[rv.side];
      critiques[rv.side] = p.critique;
      if (p.verdict === 'AGREE') agreeCount++;
    }
    if (agreeCount === 2 && r < rounds) {
      emit({ type: 'note', text: 'Both agreed, so the remaining rounds were skipped.' });
      break;
    }
  }

  // ---- verdict (anonymous A/B, random order)
  emit({ type: 'phase', phase: 'verdict' });
  const aSide = Math.random() < 0.5 ? 'claude' : 'gpt';
  const bSide = other(aSide);
  const v = await step(judge, 'verdict', rounds + 1, SYS_JUDGE,
    judgePrompt(ctx, question, answers[aSide], answers[bSide], critiques[aSide], critiques[bSide]));
  result.judge = judge;
  if (v.status !== 'done') {
    return finish(result, answers[judge], null, `The judge step failed (${v.error || 'stopped'}), so this is ${NAME[judge]}'s improved answer.`);
  }
  const pv = parseVerdict(v.text);
  return finish(result, pv.answer, mapMeta(pv.meta, aSide), '');

  function finish(res, final, meta, note) {
    res.final = final;
    res.meta = meta;
    res.note = note;
    emit({ type: 'final', final, meta, note, judge: res.judge, usage });
    return res;
  }
}

module.exports = { runDebate, parseReview, parseVerdict, mapMeta };
