// Equity calculator: one hand or a range against another, before the flop (table lookup) or on any board (exact).
// Every change is worked out at once, so the numbers on the page always belong to the cards on the page.
import { parseRange, parseCards, classWeights, CLASS_NAMES, removeDead } from '../engine/poker.js';
import { average, preflopEquity } from '../engine/equity.js';
import { tables } from '../engine/pushfold.js';
import { SolverClient } from '../solver/client.js';
import { $, $$, pct, drawGrid, miniGrid, cardHTML, editRange, pickCard, combosOf } from './common.js';
import { local } from '../storage.js';

const BTN = '22+, A2s+, K2s+, Q4s+, J6s+, T6s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T9o';
// one: that player has one hand (hand) instead of a range (p)
const START = { board: [null, null, null, null, null], one: [true, false], hand: [['Ah', 'Kh'], [null, null]], p: [BTN, BTN] };
let E = null, client = null, job = 0, res = null, side = 0, hover = null;
// The grid shows a range: the player who has one, or the player you choose when both do
const shown = () => (E.one[0] === E.one[1] ? side : E.one[0] ? 1 : 0);

export function initEquity() {
  E = restore(local.get('equity', {}));
  $$('#eqSide button').forEach(b => b.onclick = () => { side = +b.dataset.p; draw(); });
  $$('#v-equity [data-one]').forEach(b => b.onclick = () => {
    const p = +b.closest('.eq-p').dataset.p; E.one[p] = b.dataset.one === '1';
    if (E.one[p]) { const used = taken(p); E.hand[p] = E.hand[p].map(c => (used.includes(c) ? null : c)); }
    update(); $(`#eqP${p + 1} .slot:not(:has(.card))`)?.click();
  });
  render(); draw();
  if (!$('#v-equity').hidden) calc();
}
// The first result is worked out when the page is opened
export function openEquity() { if (E && !res) calc(); }

// Up to version 3.11 one hand was typed like a range
function restore(saved) {
  const e = { ...structuredClone(START), ...saved };
  if (saved.p && !saved.one) saved.p.forEach((text, i) => {
    const m = /^\s*([2-9TJQKA])([cdhs])([2-9TJQKA])([cdhs])\s*$/i.exec(text); e.one[i] = !!m;
    if (m) { e.hand[i] = [m[1].toUpperCase() + m[2].toLowerCase(), m[3].toUpperCase() + m[4].toLowerCase()]; e.p[i] = BTN; }
  });
  e.p = e.p.map(text => { try { parseRange(text); return text; } catch { return BTN; } });
  return e;
}
const boardCards = () => { const b = []; for (const c of E.board) { if (!c) break; b.push(c); } return b; };
// Cards that are on the board or in a hand, without the hand of player `but`
const taken = but => [...E.board, ...[0, 1].flatMap(p => (E.one[p] && p !== but ? E.hand[p] : []))].filter(Boolean);
const rangeText = p => (E.one[p] ? E.hand[p].join('') : E.p[p]);

function update() { local.set('equity', E); render(); calc(); }
function render() {
  const slot = (i, card, opt, label) => `<button type="button" class="slot${opt ? ' opt' : ''}" data-i="${i}" aria-label="${label}">${card ? cardHTML(card) : '+'}</button>`;
  // Click a slot, pick a card, and the next empty slot opens by itself
  const pick = (sel, cards, need, cut) => $$(`${sel} .slot`).forEach(b => b.onclick = () => {
    const i = +b.dataset.i;
    pickCard(b, taken().filter(c => c !== cards[i]), c => {
      cards[i] = c || null; if (!c && cut) cards.fill(null, i); update();
      const next = cards.findIndex(x => !x);
      if (c && next >= 0 && next < need) $(`${sel} .slot[data-i="${next}"]`).click();
    });
  });
  $('#eqBoard').innerHTML = E.board.map((c, i) => slot(i, c, i > 2, `Board card ${i + 1}`)).join('');
  pick('#eqBoard', E.board, 3, true);
  const dead = parseCards(boardCards().join(''));
  for (const p of [0, 1]) {
    const el = $('#eqP' + (p + 1));
    $$('[data-one]', el.closest('.eq-p')).forEach(b => b.setAttribute('aria-pressed', (b.dataset.one === '1') === E.one[p]));
    if (E.one[p]) { el.innerHTML = `<div class="slots">${E.hand[p].map((c, i) => slot(i, c, false, `Player ${p + 1}, card ${i + 1}`)).join('')}</div>`; pick('#eqP' + (p + 1), E.hand[p], 2); continue; }
    const w = parseRange(E.p[p]), cw = classWeights(w), n = removeDead(w, dead).reduce((a, b) => a + b, 0);
    el.innerHTML = `<button type="button" class="rchip"><div class="mg"></div><div><b>${n.toFixed(0)} combo${n.toFixed(0) === '1' ? '' : 's'}</b><span>${(combosOf(cw) / 13.26).toFixed(0)}% of hands</span></div><span class="mute small">Edit</span></button>`;
    miniGrid($('.mg', el), cw);
    $('.rchip', el).onclick = () => editRange(`Player ${p + 1}'s range`, E.p[p], t => { E.p[p] = t; update(); });
  }
}

async function calc() {
  const mine = ++job, b = boardCards(), page = $('#v-equity');
  const stop = text => { res = null; page.removeAttribute('aria-busy'); $('#eqStatus').textContent = text; draw(); };
  if (b.length === 1 || b.length === 2) return stop('Pick all three flop cards.');
  const half = [0, 1].find(p => E.one[p] && E.hand[p].includes(null));
  if (half !== undefined) return stop(`Pick two cards for Player ${half + 1}.`);
  const board = parseCards(b.join('')), w = [0, 1].map(p => removeDead(parseRange(rangeText(p)), board)), none = w.findIndex(x => !x.some(v => v > 0));
  if (none >= 0) return stop(E.p[none] || E.one[none] ? `Player ${none + 1} has no hand that is possible on this board.` : `Player ${none + 1} has no hands. Press Edit to choose them.`);
  if (!board.length && !tables().EQ) return stop('Loading…');              // called again when the table is there
  try {
    page.setAttribute('aria-busy', 'true');
    const r = board.length ? await (client ??= new SolverClient()).equity(board, w) : preflopEquity(w);
    if (mine !== job) return;                                              // something changed in the meantime
    if (Number.isNaN(average(r[0]))) return stop('This can’t happen: both players would need the same card. Change one of the hands.');
    res = r; page.removeAttribute('aria-busy');
    $('#eqStatus').textContent = !board.length ? 'Before the flop, all suits of a hand get the same number.' : board.length === 5 ? 'Exact.' : 'Exact: every card that can still come is counted.';
    draw();
  } catch (e) { if (mine === job) stop(e.message); }
}

function draw() {
  const who = shown(), two = E.one[0] && E.one[1];
  $('#eqHands').hidden = $('#eqDetail').hidden = two; $('#eqSide').hidden = E.one[0] || E.one[1];
  $('#eqBig').innerHTML = [0, 1].map(p => `<div>Player ${p + 1}<b>${pct(res ? average(res[p]) : NaN)}</b></div>`).join('');
  $$('#eqSide button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.p === who));
  $('#eqWho').textContent = `Player ${who + 1}'s hands against Player ${2 - who}'s ${E.one[1 - who] ? 'hand' : 'range'}`;
  const cls = Array.from({ length: 169 }, () => []);
  for (const h of res?.[who] || []) cls[h.cls].push(h);
  drawGrid($('#eqGrid'), id => { const q = average(cls[id]); return Number.isNaN(q) ? { segs: [], fill: 0, dim: true } : { segs: [[heat(q), 1]], note: Math.round(q * 100) }; },
    { onHover: id => { hover = id; detail(cls[id], id); } });
  if (hover === null || !res) $('#eqDetail').innerHTML = '<p class="mute small">Point at a hand to see each of its suits.</p>'; else detail(cls[hover], hover);
}
function detail(hands, id) {
  if (!res) return;
  const who = shown(), rows = hands.filter(h => h.share > 0).sort((a, b) => b.eq - a.eq), suits = rows.some(h => h.combo.length === 4), had = classWeights(parseRange(rangeText(who)))[id] > 0;
  $('#eqDetail').innerHTML = `<h2>${CLASS_NAMES[id]} ${rows.length ? `<span class="mute small">wins ${pct(average(rows))}</span>` : ''}</h2>`
    + (!rows.length ? `<p class="mute small">${had ? 'Not possible: it needs a card that is already taken.' : `Player ${who + 1} doesn't have this hand.`}</p>`
      : suits ? `<table style="margin-top:8px"><tbody>${rows.map(h => `<tr><td>${cardHTML(h.combo.slice(0, 2), 'sm')}${cardHTML(h.combo.slice(2), 'sm')}</td><td>${pct(h.eq)}</td></tr>`).join('')}</tbody></table>` : '');
}
function heat(v) {
  const t = Math.max(0, Math.min(1, v)), a = [63, 122, 214], m = [70, 78, 92], b = [229, 72, 77];
  const mix = (x, y, k) => x.map((q, i) => Math.round(q + (y[i] - q) * k));
  return `rgb(${(t < 0.5 ? mix(a, m, t * 2) : mix(m, b, (t - 0.5) * 2)).join(',')})`;
}
