// The solver page: one hand, decision by decision, from the first player before the flop to the river.
// Before the flop the answers come from data/table6.bin (engine/table.js), so nothing is solved. Once two players see
// a flop, it is solved to the river in the background, and every step on it only looks up the result. The turn and the
// river are then solved again when their card is dealt: that is quick, and leaves room for more bet sizes.
import { CATEGORY, CLASS_NAMES, CLASS_SIZE, COMBOS, categoryOf, classWeights, evalHand, parseCard, parseRange } from '../engine/poker.js';
import { SEATS, buildTable, chance, decodeTable, flopSpot, rangesAt } from '../engine/table.js';
import { SolverClient } from '../solver/client.js';
import { estimate } from '../solver/coordinator.js';
import { $, $$, actionColors, actionStyle, cardHTML, combosOf, drawGrid, esc, num, pct } from './common.js';
import { BET_SIZES, LATER, fill, flopSizes, gb, initSetup, memoryFor, onSettings, openForm, setMemory, solveSeconds, solverSettings, spotJob, submit } from './setup.js';
import { local } from '../storage.js';

const RARE = 0.005;                                      // an action taken less often than this is called rare
const STREETS = ['flop', 'turn', 'river'], SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' }, cap = s => s[0].toUpperCase() + s.slice(1);

// One solver for the flop (or a spot set up by hand), one for the turn and one for the river, so that going back a street finds its
// result again. solved: { key, expl, stopped, run }. held: bytes in use.
const levels = [{ client: new SolverClient(), solved: null, held: 0 }, { solved: null, held: 0 }, { solved: null, held: 0 }];
let table = null, loading = null, runs = 0;
// The hand so far. Each step is one of:
//   { k: 'start', spot }              a spot that was set up by hand; only ever first, and it replaces everything before the flop
//   { k: 'pre', n, a }                before the flop: action a at table node n
//   { k: 'flop', cards, sizes }       sizes: the bets allowed on the flop, in % of the pot
//   { k: 'act', a, p, label, ... }    after the flop: action a by player p (0 acts first, 1 acts last)
//   { k: 'card', c, card, spot }      the turn or river. spot: what is solved again from here on, or null
let steps = [], pinned = null, hover = null, view = 'strategy', picked = [], lastFlop = null;
let rep = null, seq = 0;                                 // the solver's report on the current step. Only the newest request is drawn.
let running = null, failed = null;                       // each belongs to one solve: { key, ... }

export const solverUse = () => ({ busy: !!running, bytes: levels.reduce((s, l) => s + l.held, 0) });
// Shows a spot from another page (home, hand review)
export function openSpot(s) { fill(s); location.hash = '#solver'; if (!submit()) $('#svOwn').open = true; }
// Plays a two-player pot from its flop: { pot, stack, oop, ip, names }
export function playPot(spot) { go([{ k: 'start', spot: { ...spot, board: [] } }]); scrollTo(0, 0); }

export function initSolver(restore) {
  $('#hdNew').onclick = () => go([]);
  $('#hdBack').onclick = () => go(steps.slice(0, -1));
  $$('#hdView button').forEach(b => b.onclick = () => { view = b.dataset.view; draw(); });
  const adv = $('#pfAdvanced'); adv.open = local.get('preflopAdvanced', false); adv.ontoggle = () => local.set('preflopAdvanced', adv.open);
  initSetup({ solver: levels[0].client, restore, onPlay: spot => { if (levels[0].solved?.expl > solverSettings().target) levels[0].solved = null; failed = null; go([{ k: 'start', spot }]); scrollTo(0, 0); } });
  onSettings(() => { if ($('#hdSizes')) sizeButtons(potNow()); });                 // the memory limit decides which sizes fit
  const open = () => { if (['#solver', '#preflop'].includes(location.hash)) load(); };
  addEventListener('hashchange', open); open();
}
async function load() {
  if (table) return;
  try { await (loading ??= fetchTable()); if (!steps.length) render(); }
  catch (e) { loading = null; if (!steps.length) $('#hdWho').textContent = `The preflop ranges could not be loaded. ${e.message}`; }
}
async function fetchTable() {
  const r = await fetch('data/table6.bin'); if (!r.ok) throw new Error('Check your connection and reload the page.');
  let bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  table = decodeTable(buildTable(), bytes);
}

// ---------------- where the hand is ----------------
const own = () => steps[0]?.k === 'start';
const spotAtTable = () => { const s = steps.findLast(x => x.k === 'pre'); return s ? s.n.children[s.a] : table.root; };
// The pot two players are playing after the flop, or null. seats: their seats at the table.
function potNow() {
  if (own()) return steps[0].spot;
  const e = table && spotAtTable();
  if (e?.type !== 'flop' || e.alive.length !== 2) return null;
  if (e.spot === undefined) { const s = flopSpot(e); e.spot = s.oop && s.ip ? s : null; }
  return e.spot;
}
const given = () => (own() ? steps[0].spot.board.filter(Boolean) : []);           // cards a spot was set up with
const board = () => [...given(), ...steps.flatMap(s => (s.k === 'flop' ? s.cards : s.k === 'card' ? [s.card] : []))];
const nameOf = (pot, p) => pot.names?.[p] ?? ['OOP', 'IP'][p];
// The spot that is solved first: the pot, the cards it starts from and the bet sizes
function solverSpot() {
  const pot = potNow(), flop = steps.find(s => s.k === 'flop'), cards = given().length >= 3 ? given() : flop?.cards;
  return pot && cards ? { ...pot, ...(flop && flopSizes(pot, flop.sizes)), board: cards } : null;
}
const keyOf = s => JSON.stringify([s.board, s.pot, s.stack, s.oop, s.ip, s.ob, s.ib, s.rs, s.mr, s.ai]);
// The solve that the current step belongs to: { spot, key, level, from }. from: the first step after it starts.
function stageNow() {
  const i = steps.findLastIndex(s => s.k === 'card' && s.spot);
  if (i >= 0) return { spot: steps[i].spot, key: steps[i].spot.key, level: steps[i].spot.board.length - 3, from: i + 1 };
  const spot = solverSpot(); return spot && { spot, key: keyOf(spot), level: 0, from: steps.findIndex(s => s.k === 'flop') + 1 || 1 };
}
// The turn or river as a spot of its own: the hands both players still have, the pot and the money behind. null if it should not be
// solved again: the sizes were set by hand, or a player never gets here.
function nextSpot(card) {
  if (potNow().ob != null) return null;
  const { spot, key, level, from } = stageNow(), c = parseCard(card), { run, expl } = levels[level].solved;
  const weights = rep.combos.map(w => { const top = Math.max(...w); return w.map((x, i) => (x < 0.005 * top || COMBOS[i].includes(c) ? 0 : x)); }); // hands that almost never get here only cost time
  if (weights.some(w => !(w.reduce((a, b) => a + b, 0) > 1e-6))) return null;
  return { board: [...board(), card], pot: rep.pot, stack: spot.stack - rep.contrib[0], paid: (spot.paid || 0) + rep.contrib[0], weights, ...LATER[STREETS[rep.street]],
    rough: spot.rough || expl > solverSettings().target, key: JSON.stringify([level ? key : '', run, steps.slice(from).map(s => s.a ?? s.card), card]) };
}

function go(next) { steps = next; pinned = hover = null; picked = []; render(); }
// Draws the current step. After the flop it first needs the spot solved, and then the solver's report on this step.
async function render() {
  const mine = ++seq, stage = stageNow(), key = stage?.key, at = stage && levels[stage.level];
  if (running && running.key !== key) { levels[running.level].client.stop(); running = null; } // the player went somewhere else
  rep = null;
  if (!stage) { draw(); return; }
  if (at.solved?.key !== key) {
    if (!running && failed?.key !== key) solve(stage);
    if (!running || !stage.level) { draw(); return; }
    $('#hdMain').inert = true; drawTop(); setTimeout(() => { if (mine === seq && running?.key === key) draw(); }, 400); return; // most turns and rivers are ready before this
  }
  $('#hdMain').inert = true;                                                       // no clicks on the old step while the new one loads
  try { rep = await at.client.report(steps.slice(stage.from).map(s => (s.k === 'act' ? { a: s.a } : { c: s.c }))); }
  catch (e) { if (mine === seq) { at.solved = null; failed = { key, message: e.message }; draw(); } return; }
  if (mine === seq) draw();
}

// ---------------- solving ----------------
async function solve({ spot, key, level }) {
  const mine = running = { key, level }, set = solverSettings(), at = levels[level]; let first = null;
  at.solved = failed = null;
  try {
    const { cfg, weights } = spotJob(spot); at.client ??= new SolverClient();
    const done = await at.client.solve(cfg, weights, { ...set, maxIters: 5000 }, p => {
      if (p.phase === 'build') at.held = p.bytes;
      if (running !== mine) return;
      if (Number.isFinite(p.expl)) {
        first ??= Math.max(p.expl, set.target * 2);
        mine.part = Math.max(Math.min(1, Math.max(0, Math.log(first / p.expl) / Math.log(first / set.target))), Math.min(1, p.elapsed / set.maxSeconds));
      }
      mine.text = p.phase === 'build' ? `Getting ready (${gb(p.bytes)} of memory, ${p.threads} thread${p.threads > 1 ? 's' : ''})…` : `${Number.isFinite(p.expl) ? `${p.expl.toFixed(2)}% from perfect` : 'Working…'} · ${fmtTime(p.elapsed)}`;
      drawProgress();
    });
    if (running !== mine) return;                                                  // stopped, because the player went somewhere else
    at.solved = { key, expl: done.expl, stopped: done.stopped, run: ++runs };
    if (done.converged && spot.board.length === 3 && at.held > 4e8) local.set('solveSpeed', done.elapsed / solveSeconds(at.held, set.target, 1, steps.find(s => s.k === 'flop')?.sizes.length));
  } catch (e) {
    if (running !== mine) return;
    at.held = 0; failed = { key, message: e.message };                             // a failed solve gives its memory back
  }
  running = null; render();
}
const fmtTime = s => (s < 60 ? `${s.toFixed(0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);
const speed = () => { const s = local.get('solveSpeed', 1); return s > 0.05 && s < 50 ? s : 1; };
function drawProgress() {
  if (!$('#hdProg')) return;
  $('#hdProg').style.width = (running?.part || 0) * 100 + '%'; $('#hdStatus').textContent = running?.text || 'Getting ready…';
}

// ---------------- the top: seats, cards and the hand so far ----------------
function drawTop() {
  const pot = potNow(), node = own() || !table ? null : spotAtTable(), stage = stageNow(), solved = stage && levels[stage.level].solved;
  drawSeats(pot, node, rep?.type === 'player' ? rep.player : null); drawBoard(pot); drawCrumbs(pot);
  const before = own() ? [] : steps.filter(s => s.k === 'pre');
  $('#hdRare').hidden = !(before.some(s => mix(s.n, rangesAt(s.n)[s.n.player])[s.a] < RARE) || steps.some(s => s.k === 'act' && s.often < RARE));
  const rough = solved && rep && solved.expl > solverSettings().target;
  $('#hdRough').hidden = !rough && !(rep && stage.spot.rough);
  if (!rough) $('#hdRough').textContent = 'An earlier street of this hand was not solved to the end, so these ranges are a rough guess.';
  else { $('#hdRough').innerHTML = `${solved.stopped ? 'You stopped early, so' : 'The time limit was reached, so'} these answers are ${solved.expl.toFixed(1)}% of the pot away from perfect play.${solved.stopped ? '' : ' For better ones, allow more time in Solver settings below.'} <button type="button" class="ghost sm">Solve again</button>`; $('#hdRough button').onclick = () => { levels[stage.level].solved = null; render(); }; }
}
function draw() {
  $('#hdMain').inert = false; drawTop();
  const pot = potNow(), node = own() || !table ? null : spotAtTable(), stage = stageNow();
  if (!pot && !node) return;                                                       // the preflop ranges are still loading
  if (node?.type === 'node') return drawDecision(tableDecision(node));
  if (!pot) return drawTableEnd(node);
  if (!stage) return dealFlop(pot);
  if (failed?.key === stage.key) return drawFailed();
  if (!rep) return drawSolving(pot, stage);
  if (rep.type === 'player') return drawDecision(solvedDecision(pot));
  if (rep.type === 'chance' && !rep.allin) return dealNext(pot);
  drawEnd(pot);
}
function drawSeats(pot, node, now) {
  const seats = own() ? [0, 1] : SEATS.map((_, i) => i), at = p => (own() ? p : pot.seats[p]), end = !(now != null || node?.type === 'node');
  const turn = now != null ? at(now) : node?.type === 'node' ? node.player : null, chips = own() ? [0, 0] : node ? [...node.c] : seats.map(() => 0);
  const spot = stageNow()?.spot; if (spot) [0, 1].forEach(p => { chips[at(p)] += (spot.paid || 0) + (rep?.contrib[p] || 0); });
  const next = node?.type === 'node' ? ahead(node) : {}, deal = steps.findLastIndex(s => s.k === 'flop' || s.k === 'card'); // actions of earlier streets are over
  const lastOf = p => steps.findLastIndex(s => (s.k === 'pre' ? s.n.player : s.k === 'act' ? at(s.p) : -1) === p);
  $('#hdSeats').className = `seats${own() ? ' two-seats' : ''}`;
  $('#hdSeats').innerHTML = seats.map(p => {
    const i = lastOf(p), s = steps[i], act = s && (s.k === 'pre' ? s.n.actions[s.a] : s), out = act?.kind === 'fold', shown = act && (out || i > deal);
    const name = own() ? nameOf(pot, p) : SEATS[p], col = shown && p !== turn ? (s.k === 'pre' ? actionColors(s.n.actions)[s.a] : s.col) : 'transparent';
    const say = p === turn ? 'Your choice' : shown ? act.label : own() ? ['Acts first', 'Acts last'][p] : !steps.length && p === 4 ? 'Small blind' : !steps.length && p === 5 ? 'Big blind' : 'Waiting';
    const does = p === turn ? `${name} to act` : next[p] ? `Fold round to ${name}` : act ? `Go back to ${name}'s decision` : name;
    return `<button type="button" class="seat${p === turn ? ' turn' : ''}${out ? ' out' : ''}" data-p="${p}" title="${esc(does)}" aria-label="${esc(does)}" ${p === turn ? 'aria-current="step"' : ''} ${p === turn || next[p] || act ? '' : 'disabled'}><b>${esc(name)}</b><span><i style="background:${col}"></i>${esc(say)}</span><small>${chips[p] ? num(chips[p], 1) + ' bb in' : '&nbsp;'}</small></button>`;
  }).join('');
  $$('.seat', $('#hdSeats')).forEach(b => b.onclick = () => {
    const p = +b.dataset.p; if (next[p]) return go(next[p]);
    const i = lastOf(p); if (i >= 0 && (end || p !== turn)) go(steps.slice(0, i));
  });
}
// Seats that act next if everyone folds until then: seat -> steps
function ahead(x) {
  const out = {}; let s = steps;
  for (let n = x; n.type === 'node'; n = n.children[0]) { if (n !== x) out[n.player] ??= s; s = [...s, { k: 'pre', n, a: 0 }]; }
  return out;
}
function drawBoard(pot) {
  const el = $('#hdBoard'), cards = board(); el.hidden = !pot; if (!pot) return;
  const spot = stageNow()?.spot || pot, total = rep ? rep.pot : spot.pot, left = spot.stack - (rep ? Math.max(...rep.contrib) : 0);
  el.innerHTML = `<span class="felt">${[0, 1, 2, 3, 4].map(i => (cards[i] ? cardHTML(cards[i]) : '<span class="card none"></span>')).join('')}</span>
    <span><b>Pot ${num(total, 1)} bb</b><span class="mute small" style="display:block">${left > 0.005 ? `${num(left, 1)} bb behind` : 'All-in'}</span></span>
    ${rep ? '<button type="button" class="ghost sm" style="margin-left:auto">Edit or save this spot</button>' : ''}`;
  const b = $('button', el); if (b) b.onclick = () => openForm({ ...solverSpot(), names: pot.names });
}
const chip = c => `<span class="cc s-${c[1]}">${c[0] === 'T' ? '10' : c[0]}${SUIT[c[1]]}</span>`;
function drawCrumbs(pot) {
  const el = $('#hdCrumb'), out = []; let n = 0;                                    // n: cards dealt so far
  steps.forEach((s, i) => {
    const button = (html, title = 'Go back to this decision', to = i) => `<button type="button" data-i="${to}" title="${title}">${html}</button>`;
    if (s.k === 'pre') out.push(i ? '' : '<b>Preflop</b>', button(`${SEATS[s.n.player]} ${esc(s.n.actions[s.a].label)}`));
    if (s.k === 'act') out.push(button(`${esc(nameOf(pot, s.p))} ${esc(s.label)}`));
    const cards = s.k === 'start' ? given() : s.k === 'flop' ? s.cards : s.k === 'card' ? [s.card] : [];
    if (s.k === 'start' && !cards.length) out.push(`<span class="mute">${esc([0, 1].map(p => nameOf(pot, p)).join(' vs '))}</span>`);
    if (cards.length) { n += cards.length; out.push(`<b>${cap(STREETS[n - 3])}</b>`, s.k === 'start' ? button(cards.map(chip).join(''), 'Go to the first decision', 1) : button(cards.map(chip).join(''), 'Pick other cards')); }
  });
  el.innerHTML = out.join('') || '<span class="mute">Nobody has acted yet. Pick an action for UTG, or click a seat to fold round to it.</span>';
  $$('button', el).forEach(b => b.onclick = () => go(steps.slice(0, +b.dataset.i)));
  $('#hdBack').disabled = steps.length <= (own() ? 1 : 0); $('#hdNew').disabled = !steps.length;
}

// ---------------- a decision ----------------
// Both kinds of decision are drawn from the same shape: { name, actions, often: [how often each is taken], info,
// classes: 169 x { w: part of the hand in the range, p: [chance of each action], ev, eq, hands }, side, act(a) }
const mix = (n, range) => { const w = combosOf(range); return n.actions.map((_, a) => (w ? range.reduce((s, x, h) => s + x * CLASS_SIZE[h] * chance(n, a, h), 0) / w : 0)); };
function tableDecision(n) {
  const name = SEATS[n.player], range = rangesAt(n)[n.player], total = combosOf(range), lost = total < 0.5;   // lost: nobody gets here, so show what every hand would do
  const w = lost ? new Float64Array(169).fill(1) : range;
  return { name, actions: n.actions, often: mix(n, w), classes: Array.from(w, (x, h) => ({ w: x, p: n.actions.map((_, a) => chance(n, a, h)) })), act: a => go([...steps, { k: 'pre', n, a }]),
    info: `pot ${num(n.pot, 1)} bb${lost ? ' · showing every hand' : total < 1325 ? ` · ${name} has ${pct(total / 1326, total < 66 ? 1 : 0)} of hands here` : ''}${n.full ? ' · three players are already in, so calling is not possible' : ''}` };
}
function solvedDecision(pot) {
  const { player } = rep, name = nameOf(pot, player), other = nameOf(pot, 1 - player), cols = actionColors(rep.actions);
  const actions = rep.actions.map(a => (a.kind === 'bet' ? { ...a, label: `${a.label} (${pct(a.amt / rep.pot, 0)})` } : a));
  const classes = Array.from({ length: 169 }, () => ({ w: 0, p: actions.map(() => 0), ev: 0, eq: 0, n: 0, hands: [] })), often = actions.map(() => 0);
  let W = 0, ev = 0, eq = 0, n = 0;
  for (const h of rep.hands) {
    if (h.weight <= 1e-9) continue;
    const c = classes[h.cls]; c.hands.push(h); c.w += h.weight; W += h.weight;
    h.strat.forEach((x, a) => { c.p[a] += x * h.weight; often[a] += x * h.weight; });
    if (Number.isFinite(h.ev)) { c.ev += h.ev * h.weight; c.eq += h.equity * h.weight; c.n += h.weight; ev += h.ev * h.weight; eq += h.equity * h.weight; n += h.weight; }
  }
  classes.forEach((c, h) => { if (c.w) c.p = c.p.map(x => x / c.w); c.ev /= c.n; c.eq /= c.n; c.w /= CLASS_SIZE[h]; });
  const act = a => go([...steps, { k: 'act', a, p: player, label: rep.actions[a].label, kind: actions[a].kind, col: cols[a], often: W ? often[a] / W : 0 }]);
  return { name, actions, often: often.map(x => (W ? x / W : 0)), classes, act, solved: true, info: W > 1e-6 ? `${W < 10 ? W.toFixed(1) : W.toFixed(0)} combos` : `${name} never gets here when playing well, so there is nothing to show`,
    kpis: `<div>${esc(name)}'s equity<b>${pct(eq / n)}</b></div><div>${esc(name)}'s EV<b>${num(ev / n)} bb</b></div><div>Pot now<b>${num(rep.pot, 1)} bb</b></div><div>Accuracy<b>${levels[stageNow().level].solved.expl.toFixed(2)}%</b></div>`, other, others: rep.ranges[1 - player].map((x, h) => x / CLASS_SIZE[h]) };
}

function drawDecision(d) {
  $('#hdPlay').hidden = false; $('#hdScene').hidden = true; $('#hdScene').innerHTML = '';
  const { actions, often, classes } = d, cols = actionColors(actions), show = d.solved ? view : 'strategy';
  $('#hdActs').innerHTML = actions.map((a, i) => `<button type="button" class="act" data-a="${i}" style="${actionStyle(cols[i])}">${esc(a.label)}<small>${pct(often[i])} ›</small></button>`).join('');
  $$('#hdActs .act').forEach(b => b.onclick = () => d.act(+b.dataset.a));
  $('#hdBar').innerHTML = often.map((f, i) => `<span style="width:${f * 100}%;background:${cols[i]}"></span>`).join('');
  $('#hdWho').innerHTML = `<b style="color:var(--ink)">${esc(d.name)} to act</b> · ${esc(d.info)}`;
  $('#hdView').hidden = !d.solved; $$('#hdView button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === show));
  const grid = () => drawGrid($('#hdGrid'), h => {
    const c = classes[h], ring = h === pinned, fill = Math.min(1, c.w) * 0.85 + 0.15;
    if (c.w < (d.solved ? 1e-6 : 0.005)) return { segs: [], fill: 0, dim: true, ring };
    if (show === 'strategy') return { segs: c.p.map((x, a) => [cols[a], x]), fill, ring };
    return show === 'ev' ? { segs: [[heat(c.ev / rep.pot, -0.5, 1), 1]], fill, note: Number.isFinite(c.ev) ? c.ev.toFixed(1) : '', ring } : { segs: [[heat(c.eq, 0, 1), 1]], fill, note: Number.isFinite(c.eq) ? Math.round(c.eq * 100) : '', ring };
  }, { onHover: h => { hover = h; if (pinned == null) side(); }, onClick: h => { pinned = pinned === h ? null : h; grid(); side(); } });
  const side = () => drawSide(d, cols, pinned ?? hover);
  $('#hdLegend').innerHTML = show === 'strategy' ? actions.map((a, i) => `<span><i style="background:${cols[i]}"></i>${esc(a.label)}</span>`).join('')
    : `<span><i style="background:${heat(0, 0, 1)}"></i>Low</span><span><i style="background:${heat(1, 0, 1)}"></i>High${show === 'ev' ? ' (bb, in each square)' : ' (%, in each square)'}</span>`;
  grid(); side();
}
// The panel on the right: one hand's numbers, or how to read the grid when no hand is chosen
function drawSide(d, cols, h) {
  const el = $('#hdSide'), c = h == null ? null : d.classes[h], who = esc(d.name), top = d.solved ? `<div class="kv">${d.kpis}</div><hr>` : '';
  if (!c) {
    el.innerHTML = `${top}<h2>How to read this</h2><p class="mute small">Each square is one starting hand. The colours show what ${who} should do with it: a square with two colours is played both ways.</p>
      <p class="mute small"><b>s</b> means both cards have the same suit, <b>o</b> means different suits. Dark squares are hands ${who} ${d.solved ? "doesn't have here" : 'no longer has'}.</p><p class="mute small">Point at a hand to see its numbers. Click it to keep it there.</p>
      ${d.solved ? `<h3 style="margin-top:16px">What ${esc(d.other)} can have</h3><p class="mute small" style="margin:4px 0 0">${pct(combosOf(d.others) / 1326, 1)} of all hands</p><div class="mg small-grid" style="margin-top:8px"></div>` : ''}`;
    if (d.solved) rangeGrid($('.mg', el), d.others);
    return;
  }
  const best = c.p.indexOf(Math.max(...c.p)), hands = (c.hands || []).sort((a, b) => b.ev - a.ev);
  const made = hands.length ? CATEGORY[categoryOf(evalHand([parseCard(hands[0].combo.slice(0, 2)), parseCard(hands[0].combo.slice(2)), ...rep.board]))] : '';
  const swatch = i => `<i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${cols[i]};margin-right:6px"></i>`;
  el.innerHTML = `${top}<div class="row between"><h2>${CLASS_NAMES[h]}</h2><span class="mute small">${esc(made)}${pinned != null ? `${made ? ' · ' : ''}kept` : ''}</span></div>` + (c.w < (d.solved ? 1e-6 : 0.005) ? `<p class="mute small">${who} doesn't have this hand here.</p>`
    : `<p style="margin:10px 0">${c.p[best] > 0.95 ? `${esc(d.actions[best].label)}.` : `Mostly ${esc(d.actions[best].label.toLowerCase())}, sometimes something else.`}</p>
      <table><thead><tr><th>Action</th><th>How often</th></tr></thead><tbody>${d.actions.map((a, i) => `<tr><td>${swatch(i)}${esc(a.label)}</td><td>${pct(c.p[i], 0)}</td></tr>`).join('')}</tbody></table>
      ${hands.length ? `<div class="scroll detail" style="margin-top:14px"><table><thead><tr><th>Cards</th><th>Plays</th><th>EV</th><th>Equity</th></tr></thead><tbody>${hands.map(x => `<tr><td>${cardHTML(x.combo.slice(0, 2), 'sm')}${cardHTML(x.combo.slice(2), 'sm')}</td>
        <td><div class="mini">${x.strat.map((q, a) => `<span style="width:${q * 100}%;background:${cols[a]}"></span>`).join('')}</div></td><td>${num(x.ev)}</td><td>${pct(x.equity, 0)}</td></tr>`).join('')}</tbody></table></div>
      <p class="mute small" style="margin-top:10px">EV is how much of the pot the hand wins on average, in bb. Equity is how often it wins if nobody bets again.</p>` : ''}`);
}
function heat(v, lo, hi) {
  const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))) || 0, a = [63, 122, 214], m = [70, 78, 92], b = [229, 72, 77];
  const blend = (x, y, k) => x.map((q, i) => Math.round(q + (y[i] - q) * k));
  return `rgb(${(t < 0.5 ? blend(a, m, t * 2) : blend(m, b, (t - 0.5) * 2)).join(',')})`;
}

// ---------------- everything that is not a decision: dealing, solving, the end of the hand ----------------
const rangeGrid = (el, w) => drawGrid(el, h => ({ segs: [['var(--call)', 1]], fill: w[h], dim: w[h] < 0.005 }));
function scene({ title, text, body = '', ranges = [] }) {
  $('#hdPlay').hidden = true; const el = $('#hdScene'); el.hidden = false;
  el.innerHTML = `<h2>${esc(title)}</h2><p class="mute" style="margin:8px 0 0">${esc(text)}</p>${body}${ranges.length ? `<div class="tb-ranges">${ranges.map(([name, w]) => `<div><b>${esc(name)}</b> <span class="mute small">${pct(combosOf(w) / 1326)} of hands</span><div class="mg"></div></div>`).join('')}</div>` : ''}`;
  $$('.mg', el).forEach((m, i) => rangeGrid(m, ranges[i][1]));
  $$('[data-go]', el).forEach(b => b.onclick = () => go(b.dataset.go === 'new' ? [] : steps.slice(0, -1)));
  return el;
}
const endButtons = back => `<div class="row" style="margin-top:16px"><button type="button" class="${back ? 'ghost' : 'primary'}" data-go="new">New hand</button><button type="button" class="${back ? 'primary' : 'ghost'}" data-go="back">Back one step</button></div>`;
const startRanges = (spot, pot) => [0, 1].map(p => [nameOf(pot, p), classWeights(spot.weights?.[p] || parseRange([spot.oop, spot.ip][p]))]);
const rangesNow = pot => [0, 1].map(p => [nameOf(pot, p), rep.ranges[p].map((x, h) => x / CLASS_SIZE[h])]);

const deck = used => `<div class="deck">${[...'shdc'].map(s => `<div class="prow">${[...'AKQJT98765432'].map(r => `<button type="button" class="pc s-${s}" data-c="${r + s}" aria-pressed="false" ${used.includes(r + s) ? 'disabled' : ''}>${r === 'T' ? '10' : r}<i>${SUIT[s]}</i></button>`).join('')}</div>`).join('')}</div>`;
const randomCards = (used, n) => { const left = [...'shdc'].flatMap(s => [...'AKQJT98765432'].map(r => r + s)).filter(c => !used.includes(c)); return Array.from({ length: n }, () => left.splice(Math.floor(Math.random() * left.length), 1)[0]); };

function dealFlop(pot) {
  const deal = cards => { lastFlop = cards; go([...steps, { k: 'flop', cards, sizes: sizesFor(pot) }]); };
  const el = scene({ title: 'Deal the flop', text: `${nameOf(pot, 0)} and ${nameOf(pot, 1)} see the flop. Pick three cards.`, ranges: startRanges(pot, pot),
    body: `<div class="deal">${deck([])}<div><div class="row"><button type="button" class="ghost" id="hdRandom">Random flop</button>${lastFlop ? `<button type="button" class="ghost" id="hdSame">Same flop as before ${lastFlop.map(chip).join('')}</button>` : ''}</div>
      <h3 style="margin-top:18px">Bet sizes on the flop, in % of the pot</h3><div class="row" id="hdSizes" role="group" aria-label="Bet sizes on the flop" style="margin-top:8px"></div><p class="small" id="hdNeed" role="status" style="margin:8px 0 0"></p>
      <p class="mute small" style="margin:8px 0 0">The turn and river always have all five sizes. A bet of more than two thirds of the stack becomes all-in.${pot.raiser === 1 ? ` ${esc(nameOf(pot, 0))} only called before the flop, so ${esc(nameOf(pot, 0))} gets one size for betting first.` : ''} The flop is solved as soon as you pick the third card.</p></div></div>` });
  $$('.pc', el).forEach(b => b.onclick = () => {
    const c = b.dataset.c; picked = picked.includes(c) ? picked.filter(x => x !== c) : [...picked, c];
    b.setAttribute('aria-pressed', picked.includes(c)); if (picked.length === 3) deal(picked);
  });
  $('#hdRandom').onclick = () => deal(randomCards([], 3)); if (lastFlop) $('#hdSame').onclick = () => deal(lastFlop);
  sizeButtons(pot);
}
// Bet sizes on the flop: the ones chosen last for this kind of pot, or else as many as this computer solves in a good time
const fits = bytes => bytes == null || bytes <= solverSettings().memLimit * 1e6;
const seconds = (bytes, sizes) => solveSeconds(bytes, solverSettings().target, speed(), sizes.length);
function need(pot, sizes) {                                                        // bytes, measured on one flop: they hardly differ
  const seen = pot.need ??= {};
  if (!(sizes in seen)) try { const { cfg, weights } = spotJob({ ...pot, ...flopSizes(pot, sizes), board: ['Kh', '7d', '2c'] }); seen[sizes] = estimate(cfg, weights).bytes; } catch { seen[sizes] = null; }
  return seen[sizes];
}
function sizesFor(pot) {
  const saved = local.get('flopSizes', {})[pot.level]?.filter(x => BET_SIZES.includes(x)); if (saved?.length) return saved;
  return [BET_SIZES, [33, 75, 125], [33, 75]].find(l => fits(need(pot, l)) && seconds(need(pot, l), l) <= 120) || [33];
}
function sizeButtons(pot) {
  const sizes = sizesFor(pot), bytes = need(pot, sizes), ok = fits(bytes), more = !ok && memoryFor(bytes), t = bytes && seconds(bytes, sizes), { maxSeconds, memLimit } = solverSettings();
  $('#hdSizes').innerHTML = BET_SIZES.map(x => `<button type="button" class="ghost sm" data-x="${x}" aria-pressed="${sizes.includes(x)}">${x}</button>`).join('');
  $$('#hdSizes button').forEach(b => b.onclick = () => {
    const x = +b.dataset.x, next = sizes.includes(x) ? sizes.filter(y => y !== x) : BET_SIZES.filter(y => y === x || sizes.includes(y));
    if (next.length) { local.set('flopSizes', { ...local.get('flopSizes', {}), [pot.level]: next }); sizeButtons(pot); }
  });
  $('#hdNeed').innerHTML = bytes == null ? '' : ok ? `Solving the flop takes about <b>${fmtTime(Math.min(t, maxSeconds))}</b> and ${gb(bytes)} of memory.${t > maxSeconds ? ' It stops at your time limit, so it will be less exact.' : ''}`
    : `<span class="neg">This needs ${gb(bytes)} of memory, more than your ${memLimit / 1000} GB limit.</span> Turn off a size${more ? ` or <button type="button" class="ghost sm" id="hdMore">allow ${more / 1000} GB</button>` : '.'}`;
  if (more) $('#hdMore').onclick = () => setMemory(more);
  $('#hdScene .deck').inert = !ok; $('#hdRandom').disabled = !ok; if ($('#hdSame')) $('#hdSame').disabled = !ok;
}
function dealNext(pot) {
  const street = STREETS[rep.street], used = board(), deal = card => go([...steps, { k: 'card', c: parseCard(card), card, spot: nextSpot(card) }]);
  const el = scene({ title: `Deal the ${street}`, text: `The betting on the ${STREETS[rep.street - 1]} is over. Pick the ${street} card.`, ranges: rangesNow(pot),
    body: `<div class="deal">${deck(used)}<div><button type="button" class="ghost" id="hdRandom">Random card</button></div></div>` });
  $$('.pc', el).forEach(b => b.onclick = () => deal(b.dataset.c));
  $('#hdRandom').onclick = () => deal(randomCards(used, 1)[0]);
}
function drawSolving(pot, { spot, level }) {
  scene({ title: `Solving this ${STREETS[board().length - 3]}`, text: level ? 'All five bet sizes, with the hands both players still have here.' : 'This works out every decision from here to the river. It takes the longest on the flop.', ranges: startRanges(spot, pot),
    body: '<div class="prog" style="margin-top:14px"><span id="hdProg"></span></div><div class="row" style="margin-top:10px"><button type="button" class="ghost sm" id="hdStop">Stop and use what is there</button><span class="mute small" id="hdStatus" role="status"></span></div>' });
  $('#hdStop').onclick = e => { e.target.disabled = true; levels[level].client.stop(); };
  drawProgress();
}
function drawFailed() {
  const back = steps.length > 1;
  const el = scene({ title: 'This spot could not be solved', text: failed.message, body: `<div class="row" style="margin-top:16px"><button type="button" class="primary" id="hdRetry">Try again</button>${back ? '<button type="button" class="ghost" data-go="back">Back one step</button>' : ''}</div>` });
  $('[data-go]', el)?.addEventListener('click', () => { failed = null; });
  $('#hdRetry').onclick = () => { failed = null; render(); };
}
const list = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
// The hand ends before the flop, or three players see it
function drawTableEnd(e) {
  const names = e.alive.map(p => SEATS[p]), ranges = rangesAt(e), show = e.alive.map(p => [SEATS[p], ranges[p]]), pot = num(e.pot, 1);
  if (e.type === 'win') scene({ title: `${names[0]} wins the pot`, text: `Everyone else folded. The pot was ${pot} bb.`, body: endButtons() });
  else if (e.type === 'allin') scene({ title: `${list(names)} are all-in`, text: `The pot is ${pot} bb, and the cards decide. These are the hands they get here with:`, body: endButtons(), ranges: show });
  else scene({ title: `${list(names)} see the flop`, text: names.length > 2 ? `The pot is ${pot} bb. After the flop the solver can only play two players, so this hand stops here. Go back and let one of them fold to play on.` : 'Too few hands get here to play this pot after the flop. Go back and pick something more common.', body: endButtons(true), ranges: show });
}
// The hand ends after the flop: a fold, an all-in or a showdown
function drawEnd(pot) {
  const [a, b] = [nameOf(pot, 0), nameOf(pot, 1)], total = num(rep.pot, 1), shares = rep.share ? ` On average ${a} wins ${pct(rep.share[0])} of it and ${b} ${pct(rep.share[1])}.` : '';
  if (rep.type === 'fold') { const loser = steps.at(-1).p; return scene({ title: `${nameOf(pot, 1 - loser)} wins the pot`, text: `${nameOf(pot, loser)} folded. The pot was ${num(stageNow().spot.pot + 2 * Math.min(...rep.contrib), 1)} bb.`, body: endButtons() }); }
  scene({ title: rep.type === 'show' ? 'Showdown' : `${a} and ${b} are all-in`, text: `The pot is ${total} bb${rep.type === 'show' ? '' : ', and the cards decide'}.${shares} These are the hands they get here with:`, body: endButtons(), ranges: rangesNow(pot) });
}
