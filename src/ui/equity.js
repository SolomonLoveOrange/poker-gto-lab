// Equity calculator: hand or range vs hand or range, preflop (table lookup) or on any board (exact).
import { parseRange, parseCards, classWeights, CLASS_NAMES, CLASS_SIZE, removeDead } from '../engine/poker.js';
import { tables } from '../engine/pushfold.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, esc, pct, drawGrid, miniGrid, cardHTML, editRange, pickCard, combosOf } from './common.js';
import { local } from '../storage.js';

let client = null, E = { board: [null, null, null, null, null], p: ['AhKh', '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o'] };
let res = null, who = 0, hover = null;

export function initEquity() {
  Object.assign(E, local.get('equity', {}));
  $('#eqP1').onclick = () => editRange('Player 1: hand or range', E.p[0], t => { E.p[0] = t; renderChips(); });
  $('#eqP2').onclick = () => editRange('Player 2: hand or range', E.p[1], t => { E.p[1] = t; renderChips(); });
  $('#eqGo').onclick = calc;
  $$('#v-equity .seg button').forEach(b => b.onclick = () => { who = +b.dataset.p; $$('#v-equity .seg button').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); });
  renderBoard(); renderChips();
}
const boardCards = () => { const b = []; for (const c of E.board) { if (!c) break; b.push(c); } return b; };
function renderBoard() {
  const el = $('#eqBoard');
  el.innerHTML = [0, 1, 2, 3, 4].map(i => `<button type="button" class="slot${i > 2 ? ' opt' : ''}" data-i="${i}" aria-label="Board card ${i + 1}">${E.board[i] ? cardHTML(E.board[i]) : '+'}</button>`).join('');
  $$('.slot', el).forEach(b => b.onclick = () => {
    const i = +b.dataset.i;
    pickCard(b, E.board.filter((c, k) => c && k !== i), c => {
      E.board[i] = c || null; if (!c) for (let k = i + 1; k < 5; k++) E.board[k] = null; renderBoard(); renderChips();
      const next = E.board.findIndex(x => !x);
      if (c && next >= 0 && next < 3) $(`#eqBoard .slot[data-i="${next}"]`).click();
    });
  });
}
function renderChips() {
  local.set('equity', E);
  let dead = []; try { dead = parseCards(boardCards().join('')); } catch { /* ignore */ }
  [['#eqP1', 'Player 1', 0], ['#eqP2', 'Player 2', 1]].forEach(([sel, label, i]) => {
    const el = $(sel); let cw, n = 0;
    try { const w = parseRange(E.p[i]); cw = classWeights(w); n = removeDead(w, dead).reduce((a, b) => a + b, 0); } catch { cw = new Float64Array(169); }
    const single = /^[2-9TJQKA][cdhs][2-9TJQKA][cdhs]$/i.test(E.p[i].trim());
    el.innerHTML = `<div class="mg"></div><div><b>${label}</b><span>${single ? esc(E.p[i].trim()) : n.toFixed(0) + ' combos · ' + (combosOf(cw) / 13.26).toFixed(0) + '%'}</span></div><span class="mute small">Edit</span>`;
    miniGrid($('.mg', el), cw);
  });
}

async function calc() {
  const st = $('#eqStatus'); st.textContent = '';
  const b = boardCards();
  if (b.length === 1 || b.length === 2) { st.textContent = 'Use no board, or at least the three flop cards.'; return; }
  let w;
  try { w = E.p.map(t => parseRange(t)); } catch (e) { st.textContent = e.message; return; }
  const board = b.length ? parseCards(b.join('')) : [];
  const live = w.map(x => removeDead(x, board));
  if (!live[0].some(x => x > 0) || !live[1].some(x => x > 0)) { st.textContent = 'Each side needs at least one hand that fits the board.'; return; }
  $('#eqGo').disabled = true; st.textContent = 'Calculating…';
  try {
    if (!board.length) res = preflopEquity(w);
    else { client ??= new SolverClient(); res = await client.equity(board, w); }
    st.textContent = board.length ? 'Exact: every runout counted.' : 'Preflop: from the all-in equity table by hand class.';
    draw();
  } catch (e) { st.textContent = e.message; }
  finally { $('#eqGo').disabled = false; }
}
// preflop: class-level equities from the 169x169 table
function preflopEquity(w) {
  const { EQ, PAIRS } = tables(), cw = w.map(classWeights);
  return [0, 1].map(p => {
    const out = [];
    for (let i = 0; i < 169; i++) {
      if (!cw[p][i]) continue;
      let m = 0, e = 0;
      for (let j = 0; j < 169; j++) { const r = cw[1 - p][j]; if (!r) continue; m += r * PAIRS[i * 169 + j]; e += r * PAIRS[i * 169 + j] * EQ[i * 169 + j]; }
      if (m) out.push({ combo: CLASS_NAMES[i], cls: i, w: cw[p][i] * CLASS_SIZE[i], eq: e / m, mass: m });
    }
    return out;
  });
}
function draw() {
  if (!res) return;
  const tot = res.map(list => { let s = 0, ws = 0; for (const h of list) if (Number.isFinite(h.eq)) { const wt = h.mass ?? h.w; s += h.eq * wt; ws += wt; } return ws ? s / ws : NaN; });
  $('#eqBig').innerHTML = `<div>Player 1<b>${pct(tot[0])}</b></div><div>Player 2<b>${pct(tot[1])}</b></div>`;
  const cls = Array.from({ length: 169 }, () => ({ w: 0, e: 0, hands: [] }));
  for (const h of res[who]) { const c = cls[h.cls]; c.hands.push(h); if (Number.isFinite(h.eq)) { c.w += h.w; c.e += h.eq * h.w; } }
  $('#eqWho').textContent = `Player ${who + 1}'s hands by equity`;
  drawGrid($('#eqGrid'), id => {
    const c = cls[id];
    if (!c.w) return { segs: [], fill: 0, dim: true, ring: id === hover };
    const q = c.e / c.w;
    return { segs: [[heat(q), 1]], note: Math.round(q * 100), ring: id === hover };
  }, { onHover: id => { hover = id; detail(cls[id], id); } });
}
function detail(c, id) {
  if (!c || !c.hands.length) { $('#eqDetail').innerHTML = `<h2>${CLASS_NAMES[id]}</h2><p class="mute small">Not in this range.</p>`; return; }
  const rows = c.hands.filter(h => Number.isFinite(h.eq)).sort((a, b) => b.eq - a.eq);
  $('#eqDetail').innerHTML = `<h2>${CLASS_NAMES[id]} <span class="mute small">${pct(c.e / c.w, 1)}</span></h2>
    <table style="margin-top:8px"><tbody>${rows.map(h => `<tr><td>${h.combo.length === 4 ? cardHTML(h.combo.slice(0, 2), 'sm') + cardHTML(h.combo.slice(2), 'sm') : esc(h.combo)}</td><td>${pct(h.eq, 1)}</td></tr>`).join('')}</tbody></table>`;
}
function heat(v) {
  const t = Math.max(0, Math.min(1, v)), a = [63, 122, 214], m = [70, 78, 92], b = [229, 72, 77];
  const mix = (x, y, k) => x.map((q, i) => Math.round(q + (y[i] - q) * k));
  return `rgb(${(t < 0.5 ? mix(a, m, t * 2) : mix(m, b, (t - 0.5) * 2)).join(',')})`;
}
