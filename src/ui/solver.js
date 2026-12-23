// Postflop solver page: set up a spot, solve it in the background, and browse the strategy tree.
import { parseRange, parseCards, parseCard, cardStr, CLASS_NAMES, CLASS_SIZE, removeDead, classWeights, CATEGORY, categoryOf, evalHand } from '../engine/poker.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, esc, pct, num, drawGrid, miniGrid, actionColors, cardHTML, editRange, pickCard, combosOf } from './common.js';
import { local, listSpots, addSpot, deleteSpot } from '../storage.js';

const BB_DEFEND = '22-99, A2s-AJs, K2s-KJs, Q5s-QJs, J7s+, T7s+, 97s+, 86s+, 75s+, 64s+, 54s, A2o-AJo, K9o-KJo, QTo+, JTo, T9o';
const BTN_OPEN = '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o';
export const EXAMPLES = [
  { name: 'Flop · BTN vs BB single-raised pot', board: ['Kh', '7d', '2c'], pot: 5.5, stack: 97.5, ob: '33', ib: '33', rs: '', mr: 0, ai: false, oop: BB_DEFEND, ip: BTN_OPEN },
  { name: 'Turn · BTN vs BB after a flop bet and call', board: ['Kh', '7d', '2c', '5s'], pot: 11, stack: 89, ob: '50', ib: '50, 100', rs: '60', mr: 1, ai: true,
    oop: 'K2s-K9s, K2o-K9o, 99:0.5, 77:0.5, 55:0.5, 22:0.5, 88, 66, 44, 33, A9s, A7s, A5s, A4s, A3s, Q9s, Q7s, J9s, J7s, T9s, T7s, 98s, 97s, 87s, 86s, 76s, 75s, 65s, 64s, 54s, 43s, A9o, A7o, 98o, 97o, 87o, 76o',
    ip: 'KTs-KQs:0.4, K9s, KTo-KQo:0.5, 99:0.3, 88, 66, 44, 33, A9s, A7s, A5s, A4s, A3s, QJs, QTs, Q9s, JTs, J9s, T9s, T8s, 98s, 87s, 86s, 76s, 64s, A9o, A7o, 98o, 87o, 76o' },
  { name: 'River · BTN vs BB single-raised pot', board: ['Kh', '7d', '2c', '5s', '9h'], pot: 11, stack: 89, ob: '33, 75', ib: '33, 75, 150', rs: '60', mr: 1, ai: true,
    oop: 'K2s-K9s, K2o-K9o, 99:0.5, 77:0.5, 55:0.5, 22:0.5, 88, 66, 44, 33, A9s, A7s, A5s, A4s, A3s, A2s:0.5, Q9s, Q7s, J9s, J7s, T9s, T7s, 98s, 97s, 87s, 86s, 76s, 75s, 65s, 64s, 54s, 43s, A9o, A7o, Q9o, J9o, T9o, 98o, 97o, 87o, 76o, 65o',
    ip: 'KTs-KQs:0.4, K9s, KTo-KQo:0.5, 99:0.3, 88, 66, 44, 33, A9s, A7s, A5s, A4s, A3s, QJs, QTs, Q9s, JTs, J9s, T9s, T8s, 98s, 87s, 86s, 76s, 64s, A9o, A7o, 98o, 87o, 76o' },
  { name: 'River · 3-bet pot, SB vs BTN', board: ['Ad', 'Tc', '6s', '3h', '3c'], pot: 36, stack: 82, ob: '33, 75, 125', ib: '50, 100', rs: '50', mr: 1, ai: false,
    oop: 'AA:0.5, KK, QQ, JJ, AKs, AKo, AQs, AJs, ATs, A5s, A4s, KQs, KJs, QJs, JTs, T9s, 98s:0.5, 66:0.3', ip: 'TT, 99, 88, 77, 66, AQs, AQo, AJs, AJo:0.5, ATs, KQs, KJs, QJs, JTs, T9s, 98s, 87s' },
  { name: 'Toy · nuts-or-air vs bluff-catcher', board: ['Ts', '8d', '4c', '3h', '2s'], pot: 10, stack: 10, ob: '100', ib: '', rs: '', mr: 0, ai: false, oop: '65, AQ', ip: 'KK' },
];
const CORES = Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 4) - 1));
const DEFAULT_SET = { target: 0.5, maxSeconds: 120, memLimit: 2000, threads: CORES };
const client = new SolverClient();

let S = null, settings = { ...DEFAULT_SET, ...local.get('solverSettings', {}) };
let path = [], crumbs = [], view = 'strategy', pinned = null, hoverCls = null, running = false, rep = null, solved = null, estTimer = null, held = 0;

// For other pages that solve: the memory limit (MB) and threads chosen here, and what this page is using
export const solverSettings = () => ({ memLimit: settings.memLimit, threads: Math.max(1, Math.min(settings.threads || 1, CORES)) });
export const solverUse = () => ({ busy: running, bytes: held });
export const solverInputs = () => (S ? { ...S, ...formValues() } : null);

export function initSolver(restore) {
  $('#svExample').innerHTML = '<option value="">Load an example…</option>' + EXAMPLES.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
  $('#svExample').onchange = e => { const p = EXAMPLES[+e.target.value]; e.target.value = ''; if (p) { fill(p); solve(); } };
  $('#svOOP').onclick = () => editRange('Out-of-position range', S.oop, t => { S.oop = t; renderRanges(); });
  $('#svIP').onclick = () => editRange('In-position range', S.ip, t => { S.ip = t; renderRanges(); });
  $('#svForm').addEventListener('submit', e => { e.preventDefault(); solve(); });
  $('#svForm').addEventListener('input', () => queueEstimate());
  $('#svStop').onclick = () => client.stop();
  $$('#v-solver .seg button').forEach(b => b.onclick = () => { view = b.dataset.view; $$('#v-solver .seg button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); });
  $('#svSave').onclick = saveForm;
  $('#svThreads').innerHTML = Array.from({ length: Math.max(CORES, 1) }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
  $('#svAcc').value = settings.target; $('#svTime').value = settings.maxSeconds; $('#svMem').value = settings.memLimit;
  $('#svThreads').value = Math.min(settings.threads, CORES);
  for (const id of ['svAcc', 'svTime', 'svMem', 'svThreads']) $('#' + id).onchange = () => { readSettings(); queueEstimate(); };
  fill(restore || local.get('solverInputs3', null) || EXAMPLES[2]);
  refreshSaved();
  if (S.board.filter(Boolean).length === 5) solve(); else queueEstimate();
}
function readSettings() {
  settings = { target: +$('#svAcc').value, maxSeconds: +$('#svTime').value, memLimit: +$('#svMem').value, threads: +$('#svThreads').value };
  local.set('solverSettings', settings);
}

export function fill(p) {
  S = { board: [...p.board, null, null, null, null, null].slice(0, 5), oop: p.oop, ip: p.ip };
  $('#svPot').value = p.pot; $('#svStack').value = p.stack; $('#svOB').value = p.ob; $('#svIB').value = p.ib;
  $('#svRS').value = p.rs; $('#svMR').value = p.mr; $('#svAI').checked = !!p.ai;
  renderBoard(); renderRanges(); queueEstimate();
}
function formValues() {
  return { pot: +$('#svPot').value, stack: +$('#svStack').value, ob: $('#svOB').value, ib: $('#svIB').value, rs: $('#svRS').value, mr: +$('#svMR').value, ai: $('#svAI').checked };
}
const sizes = s => s.split(/[,\s]+/).filter(Boolean).map(Number).filter(x => x > 0 && x <= 1000);
const boardCards = () => { const b = []; for (const c of S.board) { if (!c) break; b.push(c); } return b; };

function renderBoard() {
  const el = $('#svBoard');
  el.innerHTML = [0, 1, 2, 3, 4].map(i => `<button type="button" class="slot${i > 2 ? ' opt' : ''}" data-i="${i}" aria-label="${['Flop card 1', 'Flop card 2', 'Flop card 3', 'Turn', 'River'][i]}">${S.board[i] ? cardHTML(S.board[i]) : i > 2 ? '<small>' + (i === 3 ? 'Turn' : 'River') + '</small>' : '+'}</button>`).join('');
  $$('.slot', el).forEach(b => b.onclick = () => {
    const i = +b.dataset.i;
    pickCard(b, S.board.filter((c, k) => c && k !== i), c => {
      S.board[i] = c || null;
      if (!c) for (let k = i + 1; k < 5; k++) S.board[k] = null;
      renderBoard(); renderRanges(); queueEstimate();
      const next = S.board.findIndex(x => !x);
      if (c && next >= 0 && next < 3) $(`.slot[data-i="${next}"]`, el).click();
    });
  });
  const n = boardCards().length;
  $('#svStreet').textContent = n >= 3 ? ['Flop spot', 'Turn spot', 'River spot'][n - 3] : 'Pick at least the flop';
}
function renderRanges() {
  let dead = [];
  try { dead = parseCards(boardCards().join('')); } catch { /* shown on solve */ }
  for (const [id, label, txt] of [['svOOP', 'OOP range', S.oop], ['svIP', 'IP range', S.ip]]) {
    const el = $('#' + id);
    let cw, n = 0;
    try { const w = parseRange(txt); cw = classWeights(w); n = removeDead(w, dead).reduce((a, b) => a + b, 0); } catch { cw = new Float64Array(169); }
    el.innerHTML = `<div class="mg"></div><div><b>${label}</b><span>${n.toFixed(0)} combos · ${(combosOf(cw) / 13.26).toFixed(0)}%</span></div><span class="mute small">Edit</span>`;
    miniGrid($('.mg', el), cw);
  }
}
function spotConfig() {
  const F = formValues(), b = boardCards();
  if (b.length < 3) throw new Error('Pick at least the three flop cards.');
  if (!(F.pot > 0)) throw new Error('Pot must be more than 0.');
  if (!(F.stack >= 0)) throw new Error('Stack must be 0 or more.');
  const board = parseCards(b.join(''));
  const cfg = { board, pot: F.pot, stack: F.stack, oopBets: F.stack > 0 ? sizes(F.ob) : [], ipBets: F.stack > 0 ? sizes(F.ib) : [], raises: sizes(F.rs), maxRaises: F.mr, addAllIn: F.ai && F.stack > 0, allInAt: 0.67 };
  const weights = [parseRange(S.oop), parseRange(S.ip)];
  if (!removeDead(weights[0], board).some(x => x > 0) || !removeDead(weights[1], board).some(x => x > 0)) throw new Error('Each range needs at least one hand that fits this board.');
  return { cfg, weights, F };
}
function queueEstimate() {
  clearTimeout(estTimer);
  estTimer = setTimeout(async () => {
    const el = $('#svEst');
    try {
      const { cfg, weights } = spotConfig();
      const e = await client.estimate(cfg, weights);
      const mb = e.bytes / 1e6, over = mb > settings.memLimit;
      el.innerHTML = `${['Flop', 'Turn', 'River'][e.street]} spot · needs about <b class="${over ? 'neg' : ''}">${mb >= 1000 ? (mb / 1000).toFixed(1) + ' GB' : Math.max(1, Math.round(mb)) + ' MB'}</b>${e.stubs ? ` · ${settings.threads} thread${settings.threads > 1 ? 's' : ''}` : ''}${over ? ' · over your limit' : ''}`;
    } catch (err) { el.textContent = err.message; }
  }, 250);
}

// ---------------- saved spots ----------------
async function refreshSaved() {
  const { where, spots } = await listSpots();
  const ul = $('#svSaved');
  ul.innerHTML = spots.length ? spots.map(s => `<li><button type="button" class="load" data-id="${esc(s.id)}">${esc(s.name || 'Spot')}<small>${esc((s.board || []).filter(Boolean).join(' '))} · pot ${esc(s.pot)}bb</small></button><button type="button" class="del" data-del="${esc(s.id)}" aria-label="Delete ${esc(s.name || 'spot')}">✕</button></li>`).join('')
    : `<li class="mute small">No saved spots yet${where === 'browser' ? ' (kept in this browser)' : ''}.</li>`;
  $$('[data-id]', ul).forEach(b => b.onclick = () => { const s = spots.find(x => x.id === b.dataset.id); if (s) { fill(s); solve(); } });
  $$('[data-del]', ul).forEach(b => b.onclick = async () => { b.disabled = true; await deleteSpot(b.dataset.del); refreshSaved(); });
}
function saveForm() {
  if ($('#svName')) return;
  const def = `${boardCards().join('')} · ${$('#svPot').value}bb`;
  $('#svSave').parentElement.insertAdjacentHTML('afterend', `<div class="row" id="svNameRow" style="margin-top:8px"><input id="svName" maxlength="60" value="${esc(def)}" aria-label="Spot name" style="flex:1"><button type="button" class="primary sm" id="svNameOk">Save</button><button type="button" class="ghost sm" id="svNameNo">Cancel</button></div>`);
  const inp = $('#svName'); inp.select();
  const done = () => $('#svNameRow')?.remove();
  $('#svNameNo').onclick = done;
  const ok = async () => {
    $('#svNameOk').disabled = true;
    try { await addSpot({ name: inp.value.trim() || def, board: boardCards(), oop: S.oop, ip: S.ip, ...formValues() }); done(); refreshSaved(); }
    catch (e) { $('#svErr').textContent = e.message; done(); }
  };
  $('#svNameOk').onclick = ok;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } if (e.key === 'Escape') done(); };
}

// ---------------- solving ----------------
export async function solve() {
  if (running) return;
  const err = $('#svErr'); err.textContent = '';
  let spot;
  try { spot = spotConfig(); } catch (e) { err.textContent = e.message; return; }
  readSettings();
  local.set('solverInputs3', { ...S, board: boardCards(), ...spot.F });
  running = true;
  $('#svGo').disabled = true; $('#svStop').hidden = false;
  const status = $('#svStatus'), prog = $('#svProg');
  prog.style.width = '0%'; status.textContent = 'Building the game tree…';
  let start = null;
  try {
    const done = await client.solve(spot.cfg, spot.weights, { ...settings, maxIters: 5000 }, p => {
      if (p.phase === 'build') { held = p.bytes; status.textContent = `Building the tree (${(p.bytes / 1e6).toFixed(0)} MB, ${p.threads} thread${p.threads > 1 ? 's' : ''})…`; return; }
      if (Number.isFinite(p.expl)) {
        start ??= Math.max(p.expl, settings.target * 2);
        const k = Math.min(1, Math.max(0, Math.log(start / p.expl) / Math.log(start / settings.target)));
        const tk = Math.min(1, p.elapsed / settings.maxSeconds);
        prog.style.width = Math.max(k, tk) * 100 + '%';
      }
      status.textContent = `Iteration ${p.t} · ${Number.isFinite(p.expl) ? p.expl.toFixed(2) + '% from perfect' : 'checking accuracy…'} · ${fmtTime(p.elapsed)}`;
    });
    prog.style.width = '100%';
    status.textContent = `${done.stopped ? 'Stopped' : done.expl <= settings.target ? 'Solved' : 'Time limit reached'} · ${done.expl.toFixed(2)}% from perfect · ${done.t} iterations in ${fmtTime(done.elapsed)}`;
    solved = { expl: done.expl, pot: spot.cfg.pot };
    path = []; crumbs = []; pinned = null;
    await show();
  } catch (e) { held = 0; err.textContent = e.message; status.textContent = ''; } // a failed solve gives its memory back
  finally { running = false; $('#svGo').disabled = false; $('#svStop').hidden = true; }
}
const fmtTime = s => (s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

// ---------------- results ----------------
// Each click asks the solver for a new node; only the newest answer is drawn, so fast clicks never
// pair one node's strategy with another node's breadcrumbs.
let showSeq = 0;
async function show() {
  const seq = ++showSeq;
  $('#svWho').textContent = 'Loading…';
  $('#svActs').inert = $('#svDeal').inert = true; // no clicks on the old node while the new one loads
  let got;
  try { got = await client.report(path); } catch (e) { if (seq === showSeq) $('#svErr').textContent = e.message; return; }
  if (seq !== showSeq) return;
  rep = got;
  draw();
}
function draw() {
  if (!rep) return;
  $('#svActs').inert = $('#svDeal').inert = false;
  const names = ['OOP', 'IP'];
  $('#svCrumb').innerHTML = ['<button type="button" data-depth="0">Start</button>', ...crumbs.map((c, i) => `<span class="mute">›</span><button type="button" data-depth="${i + 1}">${c}</button>`)].join('');
  $$('#svCrumb button').forEach(b => b.onclick = () => { const d = +b.dataset.depth; path = path.slice(0, d); crumbs = crumbs.slice(0, d); pinned = null; show(); });
  $('#svBoardNow').innerHTML = rep.board.map(c => cardHTML(cardStr(c), 'sm')).join('');
  if (rep.type === 'chance') return drawChance();
  $('#svDeal').hidden = true; $('#svGridWrap').hidden = false;
  const acts = rep.actions, cols = actionColors(acts);
  const tot = acts.map(() => 0); let W = 0, evs = 0, eqs = 0, ew = 0;
  for (const h of rep.hands) {
    h.strat.forEach((x, a) => tot[a] += x * h.weight); W += h.weight;
    if (Number.isFinite(h.ev)) { evs += h.ev * h.weight; eqs += h.equity * h.weight; ew += h.weight; }
  }
  const freq = tot.map(x => (W ? x / W : 0));
  $('#svActs').innerHTML = acts.map((a, i) => `<button type="button" class="act" data-a="${i}" style="background:${cols[i]}" ${a.ends ? 'aria-disabled="true" title="Ends the hand"' : ''}>${esc(a.label)}<small>${pct(freq[i])}${a.ends ? '' : ' ›'}</small></button>`).join('');
  $$('#svActs .act').forEach(b => b.onclick = () => {
    const a = +b.dataset.a; if (acts[a].ends) return;
    path = [...path, { a }]; crumbs = [...crumbs, `${names[rep.player]} ${esc(acts[a].label)}`]; pinned = null; show();
  });
  $('#svBar').innerHTML = freq.map((f, i) => `<span style="width:${f * 100}%;background:${cols[i]}"></span>`).join('');
  $('#svWho').textContent = `${names[rep.player]} to act · ${W.toFixed(0)} combos`;
  $('#svKpis').innerHTML = `<div>Range EV<b>${ew ? num(evs / ew) : '–'} bb</b></div><div>Range equity<b>${ew ? pct(eqs / ew) : '–'}</b></div><div>Pot now<b>${num(rep.pot, 1)} bb</b></div><div>Accuracy<b>${solved ? solved.expl.toFixed(2) + '%' : '–'}</b></div>`;
  const cls = Array.from({ length: 169 }, () => ({ w: 0, s: acts.map(() => 0), ev: 0, eq: 0, n: 0, hands: [] }));
  for (const h of rep.hands) {
    const c = cls[h.cls]; c.hands.push(h);
    if (h.weight <= 1e-9) continue;
    c.w += h.weight; h.strat.forEach((x, a) => c.s[a] += x * h.weight);
    if (Number.isFinite(h.ev)) { c.ev += h.ev * h.weight; c.eq += h.equity * h.weight; c.n += h.weight; }
  }
  drawGrid($('#svGrid'), id => {
    const c = cls[id];
    if (c.w <= 1e-6) return { segs: [], fill: 0, dim: true, ring: id === sel() };
    const fill = Math.min(1, c.w / CLASS_SIZE[id]) * 0.85 + 0.15;
    if (view === 'strategy') return { segs: c.s.map((x, a) => [cols[a], x / c.w]), fill, ring: id === sel() };
    if (view === 'ev') { const v = c.ev / c.n; return { segs: [[heat(v / rep.pot, -0.5, 1), 1]], fill, note: v.toFixed(1), ring: id === sel() }; }
    const q = c.eq / c.n; return { segs: [[heat(q, 0, 1), 1]], fill, note: Math.round(q * 100), ring: id === sel() };
  }, { onHover: id => { hoverCls = id; if (pinned == null) detail(cls, cols, acts); }, onClick: id => { pinned = pinned === id ? null : id; draw(); } });
  $('#svLegend').innerHTML = view === 'strategy' ? acts.map((a, i) => `<span><i style="background:${cols[i]}"></i>${esc(a.label)}</span>`).join('')
    : `<span><i style="background:${heat(0, 0, 1)}"></i>Low</span><span><i style="background:${heat(1, 0, 1)}"></i>High${view === 'ev' ? ' (bb in cell)' : ' (% in cell)'}</span>`;
  detail(cls, cols, acts);
}
const sel = () => pinned ?? hoverCls;

function drawChance() {
  $('#svActs').innerHTML = ''; $('#svBar').innerHTML = '';
  $('#svGridWrap').hidden = true; $('#svDeal').hidden = false;
  const street = rep.street === 1 ? 'turn' : 'river';
  $('#svWho').textContent = `Deal the ${street}`;
  const avail = new Set(rep.cards.map(cardStr));
  $('#svDeal').innerHTML = `<h2 style="margin-bottom:10px">Pick the ${street} card</h2>` + [...'shdc'].map(s => `<div class="prow">${[...'AKQJT98765432'].map(r => {
    const cs = r + s; return `<button type="button" class="pc s-${s}" data-c="${cs}" ${avail.has(cs) ? '' : 'disabled'}>${r === 'T' ? '10' : r}<i>${{ s: '♠', h: '♥', d: '♦', c: '♣' }[s]}</i></button>`;
  }).join('')}</div>`).join('') + '<div class="row" style="margin-top:10px"><button type="button" class="ghost sm" id="svRandCard">Random card</button></div>';
  const pick = cs => { path = [...path, { c: parseCard(cs) }]; crumbs = [...crumbs, `${street[0].toUpperCase() + street.slice(1)} ${cs}`]; show(); };
  $$('#svDeal .pc').forEach(b => b.onclick = () => pick(b.dataset.c));
  $('#svRandCard').onclick = () => { const l = [...avail]; pick(l[Math.floor(Math.random() * l.length)]); };
  $('#svKpis').innerHTML = `<div>Pot now<b>${num(rep.pot, 1)} bb</b></div><div>Accuracy<b>${solved ? solved.expl.toFixed(2) + '%' : '–'}</b></div>`;
  $('#svDetail').innerHTML = '<p class="mute small">Pick a card to see how both players continue on that runout.</p>';
}

function detail(cls, cols, acts) {
  let id = sel();
  if (id == null || !cls[id].w) id = cls.reduce((b, c, i) => (c.w > cls[b].w ? i : b), 0);
  const c = cls[id];
  const hands = c.hands.filter(h => h.weight > 1e-9).sort((a, b) => b.ev - a.ev);
  const board = rep.board;
  const made = hands[0] && board.length >= 3 ? CATEGORY[categoryOf(evalHand([parseCard(hands[0].combo.slice(0, 2)), parseCard(hands[0].combo.slice(2)), ...board]))] : '';
  const row = h => `<tr><td>${cardHTML(h.combo.slice(0, 2), 'sm')}${cardHTML(h.combo.slice(2), 'sm')}</td>
    <td><div class="mini">${h.strat.map((x, a) => `<span style="width:${x * 100}%;background:${cols[a]}"></span>`).join('')}</div></td>
    <td>${num(h.ev)}</td><td>${pct(h.equity, 0)}</td></tr>`;
  $('#svDetail').innerHTML = `<div class="row between"><h2>${CLASS_NAMES[id]}</h2><span class="mute small">${esc(made)}${pinned != null ? ' · pinned' : ''}</span></div>
    ${hands.length ? `<div class="scroll"><table><thead><tr><th>Combo</th><th>Strategy</th><th>EV</th><th>Eq</th></tr></thead><tbody>${hands.map(row).join('')}</tbody></table></div>` : '<p class="mute small">Not in range here.</p>'}
    <p class="mute small" style="margin-top:10px">Click a cell to pin it. EV is the hand's average share of the pot in bb.</p>`;
}
function heat(v, lo, hi) {
  const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  const a = [63, 122, 214], m = [70, 78, 92], b = [229, 72, 77];
  const mix = (x, y, k) => x.map((q, i) => Math.round(q + (y[i] - q) * k));
  return `rgb(${(t < 0.5 ? mix(a, m, t * 2) : mix(m, b, (t - 0.5) * 2)).join(',')})`;
}

// Open a spot from elsewhere (home page, hand review)
export function openSpot(s, autoSolve = true) { fill(s); location.hash = '#solver'; if (autoSolve) solve(); }
// Open a pot from the preflop page: { pot, stack, oop, ip }, level 1 = single-raised, 2 = 3-bet, 3 = 4-bet pot. It keeps the
// flop on the board and waits for Solve, so the flop can be changed first. Returns what went wrong, or ''.
export function openFlop(s, level, note) {
  if (running) return 'The Postflop solver is still solving. Stop it first.';
  const bet = level === 2 ? '50' : '33';                                               // one size keeps a flop small; 50% gets most 3-bet stacks in by the river
  fill({ ...s, ob: bet, ib: bet, rs: '', mr: 0, ai: false, board: S.board.filter(Boolean).slice(0, 3) });
  showSeq++; rep = solved = null; path = []; crumbs = []; pinned = null;                // the old result is for another spot
  for (const id of ['svCrumb', 'svActs', 'svBar', 'svBoardNow', 'svKpis', 'svWho', 'svErr']) $('#' + id).innerHTML = '';
  $('#svGridWrap').hidden = $('#svDeal').hidden = true; $('#svProg').style.width = '0%';
  $('#svDetail').innerHTML = '<p class="mute small">Press Solve to see the strategy.</p>';
  $('#svStatus').textContent = note;
  location.hash = '#solver';
  return '';
}
export { listSpots };
