// Preflop page: big-blind defence against an open, solved with the preflop model (engine/preflop.js).
import { CLASS_NAMES, CLASS_SIZE, parseRange, classWeights } from '../engine/poker.js';
import { PreflopSolver } from '../engine/preflop.js';
import { chartText } from '../open-charts.js';
import { $, $$, esc, pct, num, drawGrid, miniGrid, actionColors, editRange, combosOf } from './common.js';
import { local } from '../storage.js';

const OPENERS = ['UTG', 'HJ', 'CO', 'BTN', 'SB'];
let solver = null, path = [], crumbs = [], view = 'strategy', pinned = null, hover = null, rep = null, openText = null;

export function initPreflop() {
  $('#pfOpener').innerHTML = OPENERS.map(p => `<option>${p}</option>`).join('');
  const saved = local.get('preflop', null);
  if (saved) for (const [k, v] of Object.entries(saved)) { const el = $('#' + k); if (el) el.value = v; }
  openText = saved?.openText || null;
  $('#pfOpener').onchange = () => { openText = null; defaults(); renderRange(); };
  $('#pfStackP').onchange = defaults;
  $('#pfRange').onclick = () => editRange(`${$('#pfOpener').value} opening range`, currentOpen(), t => { openText = t; renderRange(); });
  $('#pfGo').onclick = solve;
  $$('#v-preflop .seg button').forEach(b => b.onclick = () => { view = b.dataset.view; $$('#v-preflop .seg button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); });
  if (!saved) defaults();
  renderRange();
}
const currentOpen = () => openText || chartText($('#pfOpener').value);
function defaults() {
  const o = $('#pfOpener').value, S = +$('#pfStackP').value || 100;
  const open = o === 'SB' ? 3 : 2.5;
  $('#pfOpen').value = open;
  $('#pfTB').value = o === 'SB' ? Math.round(open * 3) : Math.round(open * 4.5 * 2) / 2;
  $('#pfFB').value = Math.min(S, Math.round(+$('#pfTB').value * 2.2 * 2) / 2);
}
function renderRange() {
  const el = $('#pfRange');
  let cw; try { cw = classWeights(parseRange(currentOpen())); } catch { cw = new Float64Array(169); }
  el.innerHTML = `<div class="mg"></div><div><b>${esc($('#pfOpener').value)} opening range</b><span>${(combosOf(cw) / 13.26).toFixed(0)}% of hands${openText ? ' · edited' : ' · from My charts'}</span></div><span class="mute small">Edit</span>`;
  miniGrid($('.mg', el), cw);
}

async function solve() {
  const err = $('#pfErr'); err.textContent = '';
  const spot = { opener: $('#pfOpener').value, defender: 'BB', stack: +$('#pfStackP').value, open: +$('#pfOpen').value, threeBet: +$('#pfTB').value, fourBet: +$('#pfFB').value, antes: +$('#pfAnte').value, edge: +$('#pfEdge').value };
  if (!(spot.stack > spot.fourBet && spot.fourBet > spot.threeBet && spot.threeBet > spot.open && spot.open >= 1)) { err.textContent = 'Sizes must grow: open < 3-bet < 4-bet < stack.'; return; }
  let cw; try { cw = classWeights(parseRange(currentOpen())); } catch (e) { err.textContent = e.message; return; }
  if (!cw.some(x => x > 0)) { err.textContent = 'The opening range is empty.'; return; }
  local.set('preflop', { pfOpener: spot.opener, pfStackP: spot.stack, pfOpen: spot.open, pfTB: spot.threeBet, pfFB: spot.fourBet, pfAnte: spot.antes, pfEdge: spot.edge, openText });
  $('#pfGo').disabled = true; $('#pfStatus').textContent = 'Solving…';
  await new Promise(r => setTimeout(r, 20));
  solver = new PreflopSolver({ ...spot, openRange: cw });
  for (let i = 0; i < 6; i++) { solver.iterate(200); await new Promise(r => setTimeout(r, 0)); }
  const g = solver.exploitability();
  $('#pfStatus').textContent = `Solved · within ${g < 0.01 ? '0.01' : g.toFixed(2)} bb of perfect for this model`;
  $('#pfGo').disabled = false;
  path = []; crumbs = []; pinned = null;
  show();
}
function show() { rep = solver.report(path); draw(); }
function draw() {
  if (!rep) return;
  const names = [$('#pfOpener').value, 'BB'];
  $('#pfCrumb').innerHTML = ['<button type="button" data-d="0">BB faces the open</button>', ...crumbs.map((c, i) => `<span class="mute">›</span><button type="button" data-d="${i + 1}">${c}</button>`)].join('');
  $$('#pfCrumb button').forEach(b => b.onclick = () => { const d = +b.dataset.d; path = path.slice(0, d); crumbs = crumbs.slice(0, d); pinned = null; show(); });
  const acts = rep.actions, cols = actionColors(acts);
  const W = rep.classes.reduce((s, c, i) => s + c.weight * CLASS_SIZE[i], 0);
  const freq = acts.map((a, k) => rep.classes.reduce((s, c, i) => s + c.strat[k] * c.weight * CLASS_SIZE[i], 0) / (W || 1));
  $('#pfActs').innerHTML = acts.map((a, i) => `<button type="button" class="act" data-a="${i}" style="background:${cols[i]}" ${a.ends ? 'aria-disabled="true"' : ''}>${esc(a.label)}<small>${pct(freq[i])}${a.ends ? '' : ' ›'}</small></button>`).join('');
  $$('#pfActs .act').forEach(b => b.onclick = () => { const a = +b.dataset.a; if (acts[a].ends) return; path = [...path, a]; crumbs = [...crumbs, `${names[rep.player]} ${esc(acts[a].label)}`]; pinned = null; show(); });
  $('#pfBar').innerHTML = freq.map((f, i) => `<span style="width:${f * 100}%;background:${cols[i]}"></span>`).join('');
  $('#pfWho').textContent = `${names[rep.player]} to act · pot ${num(rep.pot, 1)} bb · ${pct(W / 1326, 0)} of hands`;
  drawGrid($('#pfGrid'), id => {
    const c = rep.classes[id];
    if (c.weight <= 1e-6) return { segs: [], fill: 0, dim: true, ring: id === (pinned ?? hover) };
    const fill = Math.min(1, c.weight) * 0.85 + 0.15;
    if (view === 'strategy') return { segs: c.strat.map((x, a) => [cols[a], x]), fill, ring: id === (pinned ?? hover) };
    const best = Math.max(...c.actEV.filter(Number.isFinite));
    return { segs: [[best >= 0 ? 'var(--call)' : 'var(--fold)', 1]], fill: Math.min(1, Math.abs(best) / 10) * 0.85 + 0.15, note: best.toFixed(1), ring: id === (pinned ?? hover) };
  }, { onHover: id => { hover = id; if (pinned == null) detail(cols); }, onClick: id => { pinned = pinned === id ? null : id; draw(); } });
  $('#pfLegend').innerHTML = view === 'strategy' ? acts.map((a, i) => `<span><i style="background:${cols[i]}"></i>${esc(a.label)}</span>`).join('') : '<span>Best action\'s EV in bb (from the start of the hand)</span>';
  detail(cols);
}
function detail(cols) {
  let id = pinned ?? hover;
  if (id == null || rep.classes[id].weight <= 1e-6) id = rep.classes.findIndex(c => c.weight > 0);
  if (id < 0) return;
  const c = rep.classes[id];
  $('#pfDetail').innerHTML = `<div class="row between"><h2>${CLASS_NAMES[id]}</h2><span class="mute small">equity ${pct(c.equity, 0)} vs their range</span></div>
    <table style="margin-top:8px"><thead><tr><th>Action</th><th>Plays it</th><th>EV (bb)</th></tr></thead><tbody>
    ${rep.actions.map((a, i) => `<tr><td><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${cols[i]};margin-right:6px"></i>${esc(a.label)}</td><td>${pct(c.strat[i], 0)}</td><td>${num(c.actEV[i])}</td></tr>`).join('')}</tbody></table>
    <p class="mute small" style="margin-top:10px">EVs count from the start of the hand, blinds included. Postflop results are estimated from equity and position.</p>`;
}
