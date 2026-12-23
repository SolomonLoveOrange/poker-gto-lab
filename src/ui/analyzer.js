// Hand review: import hand histories, find leaks, browse and replay hands, and send a spot to the solver.
import { splitHands, parseHand, heroFacts, aggregate, STAT_DEFS, anonymise } from '../engine/hand-history.js';
import { solvePushFold, ready } from '../engine/pushfold.js';
import { chartFor, chartWeights, chartText, onChartsChange } from '../open-charts.js';
import { openSpot } from './solver.js';
import { RAISES, SIZES } from './setup.js';
import { CLASS_NAMES } from '../engine/poker.js';
import { $, $$, esc, pct, cardHTML } from './common.js';
import { mountReplayer } from './replayer.js';

let parsed = [], last = null, samplePromise = null, filter = 'losses', page = 0, selected = null;
const PAGE = 40;

export function initAnalyzer() {
  const view = $('#v-review'), drop = $('#anDrop');
  $('#anFile').onchange = async e => { await loadFiles([...e.target.files]); e.target.value = ''; };
  view.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('on'); });
  view.addEventListener('dragleave', e => { if (!view.contains(e.relatedTarget)) drop.classList.remove('on'); });
  view.addEventListener('drop', async e => { e.preventDefault(); drop.classList.remove('on'); await loadFiles([...e.dataTransfer.files]); });
  $('#anSample').onclick = async () => {
    $('#anInfo').textContent = 'Loading sample…';
    samplePromise ??= fetch('data/sample-hands.txt').then(r => { if (!r.ok) throw new Error('missing'); return r.text(); });
    try { prepare(await samplePromise, true); } catch { $('#anInfo').textContent = 'Could not load the sample hands.'; }
  };
  $('#anGo').onclick = () => prepare($('#anPaste').value, false);
  $('#anHero').onchange = analyze;
  $$('#v-review .tabs button').forEach(b => b.onclick = () => tab(b.dataset.tab));
  onChartsChange(() => { if (last) analyze(); });
  getSampler().then(s => {
    coachOK = !!s;
    $('[data-tab="coach"]').hidden = !s;
    if (s) $('#anPrivacy').textContent = 'Read in your browser. Nothing is sent unless you ask the AI coach.';
    if (s && selected && $('#rpBox')) replay();
  });
  addEventListener('keydown', e => { if (location.hash === '#review' && !$('[data-pane="hands"]').hidden) $('#rpBox')?._key?.(e); });
}

function tab(name) {
  $$('#v-review .tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
  $$('#v-review [data-pane]').forEach(p => { p.hidden = p.dataset.pane !== name; });
}

async function loadFiles(files) {
  if (!files.length) return;
  const texts = await Promise.all(files.map(f => f.text()));
  prepare(texts.join('\n\n'), false, files.length);
}

function prepare(text, isSample, nFiles = 0) {
  parsed = splitHands(text).map(parseHand);
  const ok = parsed.filter(h => !h.skip), skipped = parsed.length - ok.length;
  const heroes = {};
  ok.forEach(h => heroes[h.hero] = (heroes[h.hero] || 0) + 1);
  const names = Object.entries(heroes).sort((a, b) => b[1] - a[1]);
  const sel = $('#anHero');
  sel.innerHTML = names.map(([n, c]) => `<option value="${esc(n)}">${esc(n)} · ${c} hands</option>`).join('');
  sel.hidden = names.length < 2;
  $('#anInfo').textContent = ok.length
    ? `${ok.length} hands${nFiles ? ` from ${nFiles} file${nFiles > 1 ? 's' : ''}` : ''}${skipped ? ` · ${skipped} skipped (not No-Limit Hold'em)` : ''}${isSample ? ' · sample hands played by practice bots' : ''}`
    : (text.trim() ? 'No hands found. Use PokerStars or GGPoker text hand histories.' : '');
  if (!ok.length) return;
  $('#anEmpty').hidden = true;
  filter = 'losses'; page = 0; selected = null;
  analyze();
}

function analyze() {
  const hero = $('#anHero').value;
  const hands = parsed.filter(h => !h.skip && h.hero === hero);
  if (!hands.length) { $('#anOut').hidden = true; return; }
  const facts = hands.map(h => ({ ...heroFacts(h), hand: h }));
  const agg = aggregate(facts);
  const net = facts.reduce((s, f) => s + f.net, 0);
  const cash = facts.filter(f => !f.tourney).length, mtt = facts.length - cash;
  const chartSpots = [], pfSpots = [];
  for (const f of facts) {
    const ch = chartFor(f.pos);
    if (!f.tourney && f.firstIn && f.eff >= 40 && ch && f.nPlayers <= 6) {
      const w = chartWeights(ch)[f.cls];
      const did = f.firstAction === 'raise' ? 'raise' : f.firstAction === 'fold' ? 'fold' : f.firstAction === 'call' ? 'limp' : null;
      if (did && !(did === 'limp' && f.pos === 'SB')) {
        const ok = did === 'raise' ? w >= 0.5 : did === 'fold' ? w < 0.5 : false;
        chartSpots.push({ f, ch, w, did, ok, cost: ok ? 0 : did === 'limp' ? 1 : Math.abs(w - (did === 'raise' ? 0 : 1)) });
      }
    }
    if (!ready()) continue;
    const S = Math.round(f.eff * 2) / 2, D = Math.round(f.dead * 4) / 4;
    if (f.pos === 'SB' && f.firstIn && f.eff <= 25 && f.eff >= 1 && (f.firstAction === 'fold' || f.allinFirst)) {
      const r = solvePushFold(S, D), fr = r.push[f.cls], g = r.pushEV[f.cls], did = f.firstAction === 'fold' ? 'fold' : 'shove';
      const ok = did === 'shove' ? fr >= 0.5 || g > -0.05 : fr < 0.5 || g < 0.05;
      pfSpots.push({ f, S, did, nash: fr, ok, cost: ok ? 0 : Math.abs(g), kind: 'SB shove' });
    }
    if (f.facingSBShove && f.eff <= 25 && f.bbResponse) {
      const r = solvePushFold(S, D), fr = r.call[f.cls], g = r.callEV[f.cls], did = f.bbResponse === 'fold' ? 'fold' : 'call';
      const ok = did === 'call' ? fr >= 0.5 || g > -0.05 : fr < 0.5 || g < 0.05;
      pfSpots.push({ f, S, did, nash: fr, ok, cost: ok ? 0 : Math.abs(g), kind: 'BB call' });
    }
  }
  const byPos = {};
  for (const f of facts) { const p = byPos[f.pos] ??= { n: 0, vpip: 0, pfr: 0, net: 0 }; p.n++; p.vpip += f.vpip; p.pfr += f.pfr; p.net += f.net; }
  last = { facts, agg, net, cash, mtt, chartSpots, pfSpots, byPos };
  const chartOk = chartSpots.filter(s => s.ok).length, pfOk = pfSpots.filter(s => s.ok).length;
  $('#anOut').hidden = false;
  $('#anKpis').innerHTML = `
    <div class="panel"><span>Hands</span><b>${facts.length}</b><span>${cash} cash · ${mtt} tournament</span></div>
    <div class="panel"><span>Result</span><b class="${net >= 0 ? 'pos' : 'neg'}">${net >= 0 ? '+' : '−'}${Math.abs(net).toFixed(1)} bb</b><span>${(net / facts.length * 100).toFixed(1)} bb per 100 hands</span></div>
    <div class="panel"><span>Opens matching your charts</span><b>${chartSpots.length ? pct(chartOk / chartSpots.length, 0) : '–'}</b><span>${chartSpots.length} spots checked</span></div>
    <div class="panel"><span>Push/fold vs Nash</span><b>${pfSpots.length ? pct(pfOk / pfSpots.length, 0) : '–'}</b><span>${pfSpots.length ? pfSpots.length + ' spots' : 'no short-stack blind battles'}</span></div>`;
  renderLeaks();
  renderHands();
  renderCoach();
}

// ---------------- leaks ----------------
function renderLeaks() {
  const { agg, byPos, chartSpots, pfSpots } = last;
  const rows = STAT_DEFS.map(d => {
    const s = agg[d.key], v = s.pct, flag = !s.opp ? '' : v > d.hi ? 'hi' : v < d.lo ? 'lo' : 'okk';
    const scale = Math.max(100, d.hi * 1.6), xp = x => Math.min(100, (x / scale) * 100);
    return `<tr title="${esc(d.tip)}"><td><b>${d.label}</b></td><td>${s.opp ? v.toFixed(0) + '%' : '–'} <span class="mute small">(${s.opp})</span></td>
      <td><div class="band"><div class="ok" style="left:${xp(d.lo)}%;width:${xp(d.hi) - xp(d.lo)}%"></div>${s.opp ? `<div class="me" style="left:calc(${xp(v)}% - 1px)"></div>` : ''}</div></td>
      <td>${flag ? `<span class="flag ${flag}">${flag === 'hi' ? 'High' : flag === 'lo' ? 'Low' : 'OK'}</span>` : ''}${s.opp && s.opp < 30 ? ' <span class="mute small">few</span>' : ''}</td></tr>`;
  }).join('');
  const order = ['UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
  const pos = Object.entries(byPos).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  const maxAbs = Math.max(1, ...pos.map(([, p]) => Math.abs(p.net)));
  const mist = chartSpots.filter(s => !s.ok).sort((a, b) => b.cost - a.cost).slice(0, 10);
  const pfm = pfSpots.filter(s => !s.ok).sort((a, b) => b.cost - a.cost).slice(0, 8);
  const cards = f => cardHTML(f.cards[0], 'sm') + cardHTML(f.cards[1], 'sm');
  $('[data-pane="leaks"]').innerHTML = `<div class="two-col">
    <div class="panel"><div class="row between"><h2>Your stats</h2><span class="mute small">green band = typical winning 6-max cash</span></div>
      <div class="scroll" style="margin-top:8px"><table><tbody>${rows}</tbody></table></div></div>
    <div style="display:grid;gap:16px">
      <div class="panel"><h2>By position</h2><div class="scroll" style="margin-top:8px"><table><thead><tr><th>Pos</th><th>Hands</th><th>VPIP</th><th>PFR</th><th>Result</th><th style="width:34%"></th></tr></thead><tbody>
        ${pos.map(([p, s]) => `<tr><td><b>${p}</b></td><td>${s.n}</td><td>${pct(s.vpip / s.n, 0)}</td><td>${pct(s.pfr / s.n, 0)}</td><td class="${s.net >= 0 ? 'pos' : 'neg'}">${s.net >= 0 ? '+' : '−'}${Math.abs(s.net).toFixed(1)}</td>
        <td><div style="display:flex;height:8px"><div style="flex:1;display:flex;justify-content:flex-end">${s.net < 0 ? `<span style="width:${Math.abs(s.net) / maxAbs * 100}%;background:var(--accent);border-radius:4px 0 0 4px"></span>` : ''}</div><div style="flex:1">${s.net > 0 ? `<span style="display:block;height:8px;width:${s.net / maxAbs * 100}%;background:var(--call);border-radius:0 4px 4px 0"></span>` : ''}</div></div></td></tr>`).join('')}
      </tbody></table></div></div>
      <div class="panel"><h2>Off your charts</h2>
        ${mist.length ? `<div class="scroll" style="margin-top:8px"><table><thead><tr><th>Hand</th><th>Pos</th><th>You</th><th>Chart</th></tr></thead><tbody>${mist.map(s => `<tr><td>${cards(s.f)}</td><td>${s.f.pos}</td><td>${s.did === 'limp' ? 'Limped' : s.did === 'raise' ? 'Opened' : 'Folded'}</td><td>${s.w >= 0.99 ? 'Raise' : s.w <= 0.01 ? 'Fold' : 'Raise ' + Math.round(s.w * 100) + '%'}</td></tr>`).join('')}</tbody></table></div>` : `<p class="mute small">${chartSpots.length ? 'Every first-in open matched your charts.' : 'No 100bb first-in cash spots to check.'}</p>`}
        ${pfm.length ? `<h3 style="margin-top:14px">Push/fold mistakes</h3><div class="scroll"><table><thead><tr><th>Hand</th><th>Spot</th><th>You</th><th>Nash</th><th>Cost</th></tr></thead><tbody>${pfm.map(s => `<tr><td>${cards(s.f)}</td><td>${s.kind} ${s.S}bb</td><td>${s.did}</td><td>${s.nash >= 0.99 ? (s.kind === 'SB shove' ? 'shove' : 'call') : s.nash <= 0.01 ? 'fold' : Math.round(s.nash * 100) + '%'}</td><td>${s.cost.toFixed(2)} bb</td></tr>`).join('')}</tbody></table></div>` : ''}
      </div>
    </div></div>`;
}

// ---------------- hands + replayer ----------------
const FILTERS = { losses: 'Biggest losses', wins: 'Biggest wins', showdown: 'Went to showdown', all: 'All hands' };
function filtered() {
  let l = [...last.facts];
  if (filter === 'losses') l.sort((a, b) => a.net - b.net);
  else if (filter === 'wins') l.sort((a, b) => b.net - a.net);
  else if (filter === 'showdown') l = l.filter(f => f.wtsd).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  else if (filter.startsWith('pos:')) l = l.filter(f => f.pos === filter.slice(4));
  return l;
}
function renderHands() {
  const pane = $('[data-pane="hands"]');
  const positions = [...new Set(last.facts.map(f => f.pos))];
  const list = filtered(), pages = Math.max(1, Math.ceil(list.length / PAGE));
  page = Math.min(page, pages - 1);
  const shown = list.slice(page * PAGE, page * PAGE + PAGE);
  selected ??= list[0]?.hand.id;
  pane.innerHTML = `<div class="hands-wrap">
    <div class="panel"><div class="row between"><select id="hFilter" style="width:auto" aria-label="Which hands">${Object.entries(FILTERS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}${positions.map(p => `<option value="pos:${esc(p)}">${esc(p)} only</option>`).join('')}</select>
      <span class="row small mute"><button type="button" class="ghost sm" id="hPrev" ${page ? '' : 'disabled'} aria-label="Previous page">◀</button>${page + 1} / ${pages}<button type="button" class="ghost sm" id="hNext" ${page < pages - 1 ? '' : 'disabled'} aria-label="Next page">▶</button></span></div>
      <div class="scroll" style="margin-top:8px"><table class="hlist"><thead><tr><th>Hand</th><th>Pos</th><th>Board</th><th>Result</th></tr></thead><tbody>
      ${shown.map(f => `<tr data-h="${esc(f.hand.id)}" class="${f.hand.id === selected ? 'sel' : ''}"><td>${cardHTML(f.cards[0], 'sm')}${cardHTML(f.cards[1], 'sm')}</td><td>${f.pos}</td><td>${f.hand.board.map(c => cardHTML(c, 'sm')).join('') || '<span class="mute small">no flop</span>'}</td><td class="${f.net >= 0 ? 'pos' : 'neg'}">${f.net >= 0 ? '+' : '−'}${Math.abs(f.net).toFixed(1)}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">No hands here.</td></tr>'}
      </tbody></table></div></div>
    <div class="panel" id="rpBox"></div></div>`;
  $('#hFilter').value = filter;
  $('#hFilter').onchange = e => { filter = e.target.value; page = 0; selected = null; renderHands(); };
  $('#hPrev').onclick = () => { page--; renderHands(); };
  $('#hNext').onclick = () => { page++; renderHands(); };
  $$('.hlist tr[data-h]').forEach(tr => tr.onclick = () => { selected = tr.dataset.h; $$('.hlist tr').forEach(x => x.classList.toggle('sel', x === tr)); replay(); });
  replay();
}
function replay() {
  const f = last.facts.find(x => x.hand.id === selected);
  const box = $('#rpBox');
  if (!f) { box.innerHTML = '<p class="mute">Pick a hand.</p>'; return; }
  mountReplayer(box, f.hand, { onSolve: (h, ss) => openSpot(spotFromHand(h, ss)), onAsk: coachOK && (h => {
    tab('coach');
    $('#coachQ').value = `What should I have done in this hand?\n\n${anonymise(h)}`;
    $('#coachQ').focus();
  }) });
}

// ---------------- AI coach ----------------
let samplerP = null, ctrl = null, coachOK = false;
function getSampler() {
  samplerP ??= (async () => { try { return window.claude?.use ? await window.claude.use('sample') : null; } catch { return null; } })();
  return samplerP;
}
function renderCoach() {
  $('[data-pane="coach"]').innerHTML = `<div class="two-col">
    <div class="panel"><h2>Review my results</h2><p class="mute small" style="margin:6px 0 12px">Sends a summary and your three biggest losing hands, opponents renamed, to Claude.</p>
      <button type="button" class="primary" id="coachGo">Review my results</button>
      <div class="coach" id="coachOut" style="margin-top:14px"></div></div>
    <div class="panel"><h2>Ask about a hand or spot</h2>
      <textarea id="coachQ" rows="8" style="margin-top:10px" placeholder="Paste a hand, or ask e.g. how to play AQo facing a 3-bet from the blinds"></textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="ghost" id="coachAsk">Ask</button></div>
      <div class="coach" id="coachOut2" style="margin-top:14px"></div>
      <p class="mute small" id="coachNote"></p></div></div>`;
  getSampler().then(s => { if (!s) { $('#coachGo').disabled = $('#coachAsk').disabled = true; $('#coachNote').textContent = 'The AI coach works when this page is opened in Claude.'; } });
  $('#coachGo').onclick = () => ask(summaryPrompt(), '#coachOut');
  $('#coachAsk').onclick = () => {
    const q = $('#coachQ').value.trim(); if (!q) return;
    ask(`${CONTEXT}\n\nThe player's results for context:\n${summaryText()}\n\nThe player asks:\n"""${q}"""\n\nAnswer as their coach. Be concrete (ranges, sizes, frequencies). Under 300 words. Plain text, short paragraphs or "-" bullets, no markdown symbols.`, '#coachOut2');
  };
}
const CONTEXT = 'You are an experienced No-Limit Hold\'em coach helping a player study away from the table. Base advice on game-theory-optimal principles, then say where exploiting typical player pools changes it. Be honest about small samples.';
function summaryText() {
  const L = last, A = L.agg;
  const lines = [`Hands: ${L.facts.length} (${L.cash} cash, ${L.mtt} tournament). Net ${L.net.toFixed(1)} bb (${(L.net / L.facts.length * 100).toFixed(1)} bb/100).`];
  lines.push('Stats (value, sample, typical 6-max cash range): ' + STAT_DEFS.map(d => `${d.label} ${Number.isFinite(A[d.key].pct) ? A[d.key].pct.toFixed(1) + '%' : 'n/a'} (n=${A[d.key].opp}, typical ${d.lo}-${d.hi}%)`).join('; '));
  lines.push('By position: ' + Object.entries(L.byPos).map(([p, s]) => `${p}: ${s.n} hands, VPIP ${(s.vpip / s.n * 100).toFixed(0)}%, PFR ${(s.pfr / s.n * 100).toFixed(0)}%, net ${s.net.toFixed(1)} bb`).join('; '));
  const cm = L.chartSpots.filter(s => !s.ok);
  lines.push(`First-in opens checked against charts: ${L.chartSpots.length}, off-chart: ${cm.length}. Examples: ` + cm.slice(0, 15).map(s => `${CLASS_NAMES[s.f.cls]} ${s.f.pos} ${s.did === 'raise' ? 'opened (chart folds)' : s.did === 'fold' ? 'folded (chart opens)' : 'limped'}`).join(', '));
  if (L.pfSpots.length) lines.push(`Push/fold spots vs heads-up Nash: ${L.pfSpots.length}, mistakes ${L.pfSpots.filter(s => !s.ok).length}.`);
  return lines.join('\n');
}
function summaryPrompt() {
  const worst = [...last.facts].sort((a, b) => a.net - b.net).slice(0, 3);
  const hh = worst.map((f, i) => `--- Losing hand ${i + 1} (${f.net.toFixed(1)} bb) ---\n${anonymise(f.hand).split('\n').filter(l => !/^Seat \d+: .*(folded|collected|showed)/.test(l)).join('\n')}`).join('\n\n');
  return `${CONTEXT}\n\n${summaryText()}\n\nThe three biggest losing hands, with opponents renamed:\n${hh}\n\nWrite a review with three parts:\n1. The three leaks that cost the most, in priority order: what the numbers show, why it loses, and a concrete fix.\n2. A short review of losing hand 1: the key decision and what a solver-minded player would do.\n3. A one-week study plan using a river solver, a push/fold calculator with ICM, and a preflop chart trainer.\nUnder 450 words. Plain text with short paragraphs and "-" bullets, no markdown symbols like ** or #.`;
}
async function ask(prompt, outSel) {
  const s = await getSampler(); if (!s) return;
  const out = $(outSel), note = $('#coachNote');
  ctrl?.abort(); ctrl = new AbortController();
  out.textContent = 'Thinking…'; note.textContent = '';
  $('#coachGo').disabled = $('#coachAsk').disabled = true;
  try {
    const r = await s(prompt, { modelTier: 'default', signal: ctrl.signal, onText: ({ text }) => { out.textContent = text; } });
    out.textContent = r.text;
    if (r.truncated) note.textContent = 'The answer was cut short.';
  } catch (e) {
    if (e?.code === 'not_granted') { out.textContent = ''; note.textContent = 'AI coaching was not allowed for this page.'; }
    else if (e?.code === 'rate_limited') note.textContent = 'Too many requests right now. Try again in a minute.';
    else if (e?.name !== 'AbortError') note.textContent = 'The coach could not answer: ' + (e?.message || 'unknown error');
    if (e?.text) out.textContent = e.text;
  } finally { $('#coachGo').disabled = $('#coachAsk').disabled = false; }
}

// ---------------- hand -> solver ----------------
const POSTORDER = ['SB', 'BB', 'UTG', 'UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO', 'BTN'];
const R = {
  threeBet: 'TT+, AQs+, AKo, A5s-A4s, KQs:0.5',
  callThreeBet: '22-JJ, ATs-AQs, KJs+, QJs, JTs, T9s, 98s, AQo',
  flat: '22-TT, A9s-AQs, KTs+, QTs+, JTs, T9s, 98s, 87s, AJo-AQo, KQo',
  bbDefend: '22-99, A2s-AJs, K2s-KJs, Q5s-QJs, J7s+, T7s+, 97s+, 86s+, 75s+, 64s+, 54s, A2o-AJo, K9o-KJo, QTo+, JTo, T9o',
  any: '22+, A2s+, K2s+, Q2s+, J2s+, T2s+, 92s+, 82s+, 72s+, 62s+, 52s+, 42s+, 32s, A2o+, K2o+, Q2o+, J2o+, T2o+, 92o+, 82o+, 72o+, 62o+, 52o+, 42o+, 32o',
};
const STREET_SIZES = {
  flop: { ...SIZES, ...RAISES.flop[1] },
  turn: { ob: '50', ib: '50, 100', rs: '60', mr: 1, ai: false },
  river: { ob: '33, 75', ib: '33, 75', rs: '60', mr: 1, ai: true },
};
function spotFromHand(h, ss) {
  const [a, b] = ss.active;
  const oop = POSTORDER.indexOf(h.pos[a]) < POSTORDER.indexOf(h.pos[b]) ? a : b, ip = oop === a ? b : a;
  const raises = h.actions.filter(x => x.street === 'pre' && x.act === 'raise');
  const aggr = raises.length ? raises[raises.length - 1].name : null;
  const rangeFor = name => {
    let r;
    if (!aggr) r = R.any;
    else if (raises.length >= 2) r = name === aggr ? R.threeBet : R.callThreeBet;
    else if (name === aggr) r = chartText(chartFor(h.pos[name]) || 'BTN');
    else r = h.pos[name] === 'BB' ? R.bbDefend : R.flat;
    return name === h.hero ? `${r}, ${h.heroCards.join('')}` : r;
  };
  const stack = Math.max(0, Math.min(ss.stack[a], ss.stack[b])), wide = !aggr && ss.street === 'flop'; // nobody raised: both can have anything, and raises would need too much memory
  return { name: `Hand ${h.id} · ${ss.street}`, board: ss.board, pot: Math.round(ss.pot * 10) / 10, stack: Math.round(stack * 10) / 10,
    oop: rangeFor(oop), ip: rangeFor(ip), names: [h.pos[oop], h.pos[ip]], ...STREET_SIZES[ss.street], ...(wide && RAISES.none[1]) };
}
